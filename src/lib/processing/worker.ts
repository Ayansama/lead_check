import { randomUUID } from "node:crypto";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { processTitleChunk } from "./title-fit";
import { processPostFitChunk } from "./post-fit";
import { finalizeChunk } from "./finalize";
import { db } from "../db/index";
import { campaigns, processingRuns as runs } from "../db/schema";
import { activeCampaign, leaseDuration, renewLease, type RunLease } from "./run-lease";
import { processCompanyChunk } from "./company-fit";
import { registerWorker } from "./worker-schedule";

const handlers: Record<string, (lease: RunLease) => Promise<boolean>> = {
  company_fit: processCompanyChunk,
  title_fit: processTitleChunk,
  post_fit: processPostFitChunk,
  final: finalizeChunk,
};

export async function claimRun(stages = Object.keys(handlers)): Promise<RunLease | null> {
  return db.transaction(async tx => {
    const [run] = await tx.select().from(runs).where(and(activeCampaign, sql`(${runs.retryAt} is null or ${runs.retryAt} <= clock_timestamp())`, inArray(runs.stage, stages), or(
      eq(runs.status, "queued"), and(eq(runs.status, "running"), sql`${runs.leaseExpiresAt} <= clock_timestamp()`),
    ))).orderBy(runs.createdAt, runs.id).limit(1).for("update", { skipLocked: true });
    if (!run) return null;
    const token = randomUUID();
    await tx.update(runs).set({ status: "running", leaseToken: token, leaseExpiresAt: leaseDuration, retryAt: null, waitingProvider: null }).where(eq(runs.id, run.id));
    await tx.update(campaigns).set({ status: "running" }).where(eq(campaigns.id, run.campaignId));
    return { id: run.id, campaignId: run.campaignId, token, stage: run.stage, companyPrompt: run.companyPrompt, titlePrompt: run.titlePrompt, model: run.model, fallbackModel: run.fallbackModel };
  });
}

async function workOnce() {
  const lease = await claimRun();
  if (!lease) return false;
  let owned = true;
  let renewing = false;
  const heartbeat = setInterval(async () => {
    if (renewing || !owned) return;
    renewing = true;
    try {
      owned = await renewLease(db, lease);
    } catch {
      owned = false;
    } finally {
      renewing = false;
    }
  }, 15000);
  try {
    const processChunk = handlers[lease.stage];
    while (owned && await processChunk(lease)) {
      // Each chunk commits independently. The next claim can resume after lease expiry.
    }
  } finally {
    clearInterval(heartbeat);
  }
  return true;
}

export async function nextWakeDelay() {
  // Use the same database clock as claimRun. A ready but locked row gets a short retry.
  const [next] = await db.select({
    delay: sql<number | null>`ceil(extract(epoch from (min(case
      when ${runs.status} = 'queued' then coalesce(${runs.retryAt}, clock_timestamp())
      else greatest(${runs.leaseExpiresAt}, ${runs.retryAt})
    end) - clock_timestamp())) * 1000)`,
  }).from(runs).where(and(activeCampaign, inArray(runs.status, ["queued", "running"]),
    inArray(runs.stage, Object.keys(handlers))));
  if (next.delay === null) return null;
  return Number(next.delay) <= 0 ? 2000 : Number(next.delay);
}

export function startQualificationWorker() {
  registerWorker(async () => await workOnce() ? 0 : nextWakeDelay());
}
