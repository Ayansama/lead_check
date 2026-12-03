import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../db/index";
import { campaigns, leads, processingRuns as runs } from "../db/schema";
import { renewLease, type RunLease } from "./run-lease";

export async function finalizeChunk(lease: RunLease) {
  return db.transaction(async tx => {
    if (!await renewLease(tx, lease)) return false;
    const pending = await tx.select({ id: leads.id }).from(leads)
      .where(and(eq(leads.campaignId, lease.campaignId), isNull(leads.qualified))).orderBy(leads.sourceRecord).limit(250);
    if (pending.length) {
      await tx.update(leads).set({ qualified: sql`(${leads.runId}=${lease.id} and ${leads.companyFit}='fit'
        and ${leads.titleFit}='fit' and ${leads.postCheck}='pass' and ${leads.dropReason} is null) is true` })
        .where(inArray(leads.id, pending.map(row => row.id)));
      return true;
    }
    const [error] = await tx.select({ id: leads.id }).from(leads)
      .where(and(eq(leads.runId, lease.id), or(eq(leads.companyFit, "error"), eq(leads.titleFit, "error")))).limit(1);
    const status = error ? "completed_with_errors" : "completed";
    await tx.update(runs).set({ stage: "final", status, leaseExpiresAt: null, leaseToken: null }).where(eq(runs.id, lease.id));
    await tx.update(campaigns).set({ status }).where(eq(campaigns.id, lease.campaignId));
    return false;
  });
}
