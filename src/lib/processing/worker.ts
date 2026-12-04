import { randomUUID } from "node:crypto";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { processTitleChunk } from "./title-fit";
import { processPostFitChunk } from "./post-fit";
import { finalizeChunk } from "./finalize";
import { db } from "../db/index";
import { campaigns, processingRuns as runs } from "../db/schema";
import { activeCampaign, leaseDuration, renewLease, type RunLease } from "./run-lease";
import { processCompanyChunk } from "./company-fit";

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

export function startQualificationWorker() {
  const runtime = globalThis as typeof globalThis & { roisterQualificationWorker?: boolean };
  if (runtime.roisterQualificationWorker) return;
  runtime.roisterQualificationWorker = true;
  async function poll() {
    let busy = false;
    try {
      busy = await workOnce();
    } catch {
      console.error("Qualification worker could not finish its current operation. Pending work will be retried.");
    }
    setTimeout(poll, busy ? 0 : 2000).unref();
  }
  void poll();
}
