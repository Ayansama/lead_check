import { and, count, eq, inArray, sql } from "drizzle-orm";
import { CampaignError, lockActiveCampaign } from "../db/campaign-lock";
import { campaigns, importErrors, leads } from "../db/schema";
import { checkEmail } from "../validation/email";

const earlyDrops = ["blank_email", "malformed_email", "duplicate_email"] as const;

export async function preprocessChunk(campaignId: string, size = 250) {
  const { db } = await import("../db/index");
  return db.transaction(async tx => {
    const campaign = await lockActiveCampaign(tx, campaignId);
    if (campaign.importStatus === "empty") throw new CampaignError("Import a CSV first.", 409);
    if (campaign.importStatus === "preprocessed") return false;
    const pending = await tx.select({ id: leads.id, email: sql<string>`${leads.raw}->>'Email'` })
      .from(leads).where(and(eq(leads.campaignId, campaignId), eq(leads.preprocessed, false)))
      .orderBy(leads.sourceRecord).limit(size);
    if (!pending.length) {
      await tx.update(campaigns).set({ importStatus: "preprocessed" }).where(eq(campaigns.id, campaignId));
      return false;
    }

    const checked = pending.map(row => ({ id: row.id, email: checkEmail(row.email) }));
    const keys = checked.flatMap(({ email }) => email.status === "valid" ? [email.normalized] : []);
    const existing = keys.length ? await tx.selectDistinct({ key: leads.emailNorm }).from(leads).where(and(
      eq(leads.campaignId, campaignId), eq(leads.preprocessed, true), inArray(leads.emailNorm, keys),
    )) : [];
    const seen = new Set(existing.map(row => row.key));
    const results = checked.map(({ id, email }) => {
      if (email.status !== "valid") return { id, normalized: null, reason: email.status };
      const reason = seen.has(email.normalized) ? "duplicate_email" : null;
      seen.add(email.normalized);
      return { id, normalized: email.normalized, reason };
    });

    await tx.execute(sql`UPDATE ${leads}
      SET email_norm = result.normalized, drop_reason = coalesce(${leads.dropReason}, result.reason), preprocessed = true
      FROM jsonb_to_recordset(${JSON.stringify(results)}::jsonb) AS result(id uuid, normalized text, reason text)
      WHERE ${leads.id} = result.id`);
    return true;
  });
}

export async function preprocess(campaignId: string) {
  while (await preprocessChunk(campaignId)) {
    // Each completed chunk is durable before selecting the next one.
  }
  const { db } = await import("../db/index");
  const groups = await db.select({ reason: leads.dropReason, total: count() }).from(leads)
    .where(eq(leads.campaignId, campaignId)).groupBy(leads.dropReason);
  const [errors] = await db.select({ total: count() }).from(importErrors).where(eq(importErrors.campaignId, campaignId));
  const importedLeads = groups.reduce((sum, row) => sum + row.total, 0);
  const drops = Object.fromEntries(earlyDrops.map(reason => [reason, groups.find(row => row.reason === reason)?.total ?? 0]));
  return {
    sourceRecords: importedLeads + errors.total, importErrors: errors.total, importedLeads, drops,
    survivors: importedLeads - drops.blank_email - drops.malformed_email - drops.duplicate_email,
  };
}
