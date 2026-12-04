import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { CampaignError, type CampaignTransaction } from "../db/campaign-lock";
import { db } from "../db/index";
import { leads, processingRuns } from "../db/schema";
import { deferRun, queueStage, renewLease, type RunLease } from "./run-lease";
import { classifyCompanies, companyBatchFits, InvalidCompanyBatch, type CompanyInput } from "../llm/classify";
import { createChatClient, InvalidCompletion, scoringClient, withLlmRetries } from "../llm/client";
import { QuotaWait } from "../llm/quota";
import { companyIdentity, companyProfile } from "./company-profile";

const runs = processingRuns;
const pending = (id: string) => and(eq(leads.runId, id), isNull(leads.companyFit), isNull(leads.dropReason));

type Result = { key: string; fit: "fit" | "no_fit" | "error"; attempts: number; error: string | null; model: string | null };
async function saveResults(tx: CampaignTransaction, lease: RunLease, results: Result[]) {
  const counts = { fit: 0, no_fit: 0, error: 0 };
  for (const result of results) {
    // Count in SQL: one company can have more leads than fit in a worker chunk.
    const [changed] = await tx.select({ n: sql<number>`count(*)::int` }).from(leads)
      .where(and(pending(lease.id), eq(leads.companyKey, result.key)));
    await tx.update(leads).set({
      companyFit: result.fit, companyError: result.error, companyAttempts: result.attempts, companyDecisionModel: result.model,
      dropReason: result.fit === "fit" ? null : result.fit === "error" ? "company_error" : "company_no_fit",
    }).where(and(pending(lease.id), eq(leads.companyKey, result.key)));
    counts[result.fit] += changed.n;
  }
  await tx.update(runs).set({
    companyEvaluations: sql`${runs.companyEvaluations} + ${results.length}`,
    companyFitLeads: sql`${runs.companyFitLeads} + ${counts.fit}`,
    companyNoFitLeads: sql`${runs.companyNoFitLeads} + ${counts.no_fit}`,
    companyErrorLeads: sql`${runs.companyErrorLeads} + ${counts.error}`,
  }).where(eq(runs.id, lease.id));
}

// All eligible rows need keys before choosing the most complete profile for a company.
export async function processCompanyChunk(lease: RunLease, makeClient = createChatClient, chunkSize = 8) {
  const work = await db.transaction(async tx => {
    if (!await renewLease(tx, lease)) return { kind: "stop" } as const;
    const unkeyed = await tx.select({ id: leads.id, raw: leads.raw, record: leads.sourceRecord }).from(leads)
      .where(and(pending(lease.id), isNull(leads.companyKey))).orderBy(leads.sourceRecord).limit(250);
    if (unkeyed.length) {
      const keys = unkeyed.map(row => ({ id: row.id, ...companyIdentity(row.raw, row.record) }));
      await tx.execute(sql`update ${leads} set company_key = k.key, company_evidence_count = k."evidenceCount"
        from jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) as k(id uuid, key text, "evidenceCount" int)
        where ${leads.id} = k.id`);
      return { kind: "prepared" } as const;
    }
    const keys = await tx.selectDistinct({ key: leads.companyKey }).from(leads)
      .where(pending(lease.id)).orderBy(leads.companyKey).limit(chunkSize);
    if (!keys.length) {
      await queueStage(tx, lease, "title_fit");
      return { kind: "stop" } as const;
    }
    const rows = await tx.selectDistinctOn([leads.companyKey], { key: leads.companyKey, raw: leads.raw }).from(leads)
      .where(and(pending(lease.id), inArray(leads.companyKey, keys.map(k => k.key!))))
      .orderBy(asc(leads.companyKey), desc(leads.companyEvidenceCount), asc(leads.sourceRecord));
    return { kind: "score", rows } as const;
  });
  if (work.kind !== "score") return work.kind === "prepared";
  async function score(rows: CompanyInput[]): Promise<boolean> {
    const client = scoringClient(lease.model, lease.fallbackModel, makeClient);
    let results: Result[] = [];
    let split = false;
    let wait: QuotaWait | undefined;
    try {
      if (!companyBatchFits(lease.companyPrompt, rows)) throw new InvalidCompanyBatch("Company input exceeds the configured token budget.");
      const fits = await withLlmRetries(() => classifyCompanies(client, lease.companyPrompt, rows), { background: true });
      results = rows.map(({ key }) => ({ key, fit: fits.get(key)!, model: client.decisionModel, error: null, attempts: client.attempts }));
    } catch (e) {
      if (e instanceof QuotaWait) wait = e;
      else if ((e instanceof InvalidCompanyBatch || e instanceof InvalidCompletion) && rows.length > 1) split = true;
      else if (e instanceof CampaignError) results = rows.map(({ key }) => ({ key, fit: "error", model: null, error: e.message, attempts: client.attempts }));
      else throw e;
    }
    const proceed = await db.transaction(async tx => {
      if (!await renewLease(tx, lease)) return false;
      await tx.update(runs).set({ companyAttempts: sql`${runs.companyAttempts} + ${client.attempts}` }).where(eq(runs.id, lease.id));
      if (wait) { await deferRun(tx, lease, wait); return false; }
      if (results.length) await saveResults(tx, lease, results);
      return true;
    });
    if (!proceed || !split) return proceed;
    const mid = Math.ceil(rows.length / 2);
    return await score(rows.slice(0, mid)) && await score(rows.slice(mid));
  }
  return score(work.rows.map(row => ({ key: row.key!, company: companyProfile(row.raw) })));
}
