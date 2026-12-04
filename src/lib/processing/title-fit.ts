import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { CampaignError } from "../db/campaign-lock";
import { db } from "../db/index";
import { leads, processingRuns as runs } from "../db/schema";
import { createChatClient, RetryableLlmError, scoringClient, withLlmRetries } from "../llm/client";
import { QuotaWait } from "../llm/quota";
import { deferRun, queueStage, renewLease, type RunLease } from "./run-lease";

const normalize = (value = "") => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
export function titleIdentity(raw: Record<string, string>) {
  const title = normalize(raw.Title);
  const segment = normalize(raw.Segment);
  const key = createHash("sha256").update(JSON.stringify([title, segment])).digest("hex");
  return { title, segment, key };
}

const response = z.strictObject({ decisions: z.array(z.strictObject({ id: z.number().int(), fit: z.enum(["fit", "no_fit"]) })) });
export const titleOutput = { name: "title_fit", schema: z.toJSONSchema(response, { target: "openapi-3.0" }) };

export function readDecisions(text: string, size: number) {
  try {
    const { decisions } = response.parse(JSON.parse(text));
    const sorted = decisions.sort((a, b) => a.id - b.id);
    if (sorted.length === size && sorted.every((d, i) => d.id === i)) return sorted.map(d => d.fit);
  } catch { /* Treat an unreadable or incomplete batch as a provider failure. */ }
  throw new RetryableLlmError("Invalid title batch. Expected one decision per requested ID.");
}

export async function processTitleChunk(lease: RunLease, makeClient = createChatClient) {
  const pending = and(eq(leads.campaignId, lease.campaignId), eq(leads.runId, lease.id),
    eq(leads.companyFit, "fit"), isNull(leads.titleFit), isNull(leads.dropReason));
  const work = await db.transaction(async tx => {
    if (!await renewLease(tx, lease)) return { kind: "stop" } as const;
    const unkeyed = await tx.select({ id: leads.id, raw: leads.raw }).from(leads)
      .where(and(pending, isNull(leads.titleKey))).orderBy(leads.sourceRecord).limit(250);
    if (unkeyed.length) {
      const keys = unkeyed.map(row => ({ id: row.id, ...titleIdentity(row.raw) }));
      await tx.execute(sql`update ${leads} set title_key=k.key,
        title_fit=case when k.title='' then 'error'::fit_result else null end,
        title_error=case when k.title='' then 'Missing job title' end,
        drop_reason=case when k.title='' then 'title_error' end
        from jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) as k(id uuid,key text,title text)
        where ${leads.id}=k.id`);
      return { kind: "prepared" } as const;
    }
    const rows = await tx.selectDistinctOn([leads.titleKey], { key: leads.titleKey, raw: leads.raw }).from(leads)
      .where(pending).orderBy(leads.titleKey).limit(40);
    if (rows.length) return { kind: "batch", rows } as const;
    await queueStage(tx, lease, "post_fit");
    return { kind: "stop" } as const;
  });
  if (work.kind !== "batch") return work.kind === "prepared";
  const batch = work.rows.map((row, id) => {
    const { title, segment } = titleIdentity(row.raw);
    return { id, title, segment };
  });
  const client = scoringClient(lease.model, lease.fallbackModel, makeClient);
  let wait: QuotaWait | undefined;
  let error: string | null = null;
  let fits: ("fit" | "no_fit")[] = [];
  try {
    fits = await withLlmRetries(async () => {
      const content = await client.complete(lease.titlePrompt, JSON.stringify({ titles: batch }), titleOutput);
      return readDecisions(content, batch.length);
    }, { background: true });
  } catch (cause) {
    if (!(cause instanceof CampaignError)) throw cause;
    if (cause instanceof QuotaWait) wait = cause;
    else error = cause.message;
  }
  return db.transaction(async tx => {
    if (!await renewLease(tx, lease)) return false;
    await tx.update(runs).set({ titleAttempts: sql`${runs.titleAttempts} + ${client.attempts}` }).where(eq(runs.id, lease.id));
    if (wait) { await deferRun(tx, lease, wait); return false; }
    const values = work.rows.map((r, i) => ({ key: r.key, fit: error ? "error" : fits[i] }));
    await tx.execute(sql`update ${leads} set title_fit=d.fit::fit_result, title_error=${error},
      title_decision_model=${error ? null : client.decisionModel}, drop_reason=case d.fit when 'error' then 'title_error' when 'no_fit' then 'title_no_fit' end
      from jsonb_to_recordset(${JSON.stringify(values)}::jsonb) as d(key text,fit text)
      where ${pending} and ${leads.titleKey}=d.key`);
    await tx.update(runs).set({ titleEvaluations: sql`${runs.titleEvaluations} + ${batch.length}` }).where(eq(runs.id, lease.id));
    return true;
  });
}
