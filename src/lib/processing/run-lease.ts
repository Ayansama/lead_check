import { and, eq, sql } from "drizzle-orm";
import type { CampaignTransaction } from "../db/campaign-lock";
import { campaigns, processingRuns } from "../db/schema";
import type { QuotaWait } from "../llm/quota";

export type RunLease = { id: string; campaignId: string; token: string; companyPrompt: string; titlePrompt: string; stage: string; model: string; fallbackModel?: string | null };
const runs = processingRuns;
export const leaseDuration = sql`clock_timestamp() + interval '60 seconds'`;
export const activeCampaign = sql`exists (select 1 from ${campaigns} where ${campaigns.id} = ${runs.campaignId} and ${campaigns.archivedAt} is null)`;

export async function renewLease(tx: Pick<CampaignTransaction, "update">, lease: RunLease) {
  const rows = await tx.update(runs).set({ leaseExpiresAt: leaseDuration }).where(and(
    eq(runs.id, lease.id), eq(runs.leaseToken, lease.token), eq(runs.stage, lease.stage),
    sql`${runs.leaseExpiresAt} > clock_timestamp()`, activeCampaign,
  )).returning({ id: runs.id });
  return rows.length === 1;
}

export async function queueStage(tx: CampaignTransaction, lease: RunLease, stage: string) {
  await tx.update(runs).set({ stage, status: "queued", leaseToken: null, leaseExpiresAt: null })
    .where(eq(runs.id, lease.id));
  await tx.update(campaigns).set({ status: "queued" }).where(eq(campaigns.id, lease.campaignId));
}

// Caller holds the fenced run lock.
export async function deferRun(tx: CampaignTransaction, lease: RunLease, wait: QuotaWait) {
  await queueStage(tx, lease, lease.stage);
  await tx.update(runs).set({ retryAt: wait.retryAt, waitingProvider: wait.provider }).where(eq(runs.id, lease.id));
}
