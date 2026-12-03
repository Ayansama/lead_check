import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db/index";
import { leads } from "../db/schema";
import { cleanCompanyName, cleanFirstName } from "../cleaning/names";
import { checkCompanyDomain } from "../validation/domain";
import { checkEmail } from "../validation/email";
import { queueStage, renewLease, type RunLease } from "./run-lease";

export function checkPostFit(raw: Record<string, string>) {
  const email = checkEmail(raw.Email);
  const outcome = email.status === "valid" ? checkCompanyDomain(email, raw["Company Website"]) : email.status;
  return { outcome, first: outcome === "pass" ? cleanFirstName(raw["First Name"] || "") : null,
    company: outcome === "pass" ? cleanCompanyName(raw["Company Name"] || "") : null };
}

export async function processPostFitChunk(lease: RunLease) {
  return db.transaction(async tx => {
    if (!await renewLease(tx, lease)) return false;
    const rows = await tx.select({ id: leads.id, raw: leads.raw }).from(leads).where(and(
      eq(leads.runId, lease.id), eq(leads.companyFit, "fit"), eq(leads.titleFit, "fit"), isNull(leads.dropReason), isNull(leads.postCheck),
    )).orderBy(leads.sourceRecord).limit(250);
    if (rows.length) {
      const values = rows.map(row => ({ id: row.id, ...checkPostFit(row.raw) }));
      await tx.execute(sql`update ${leads} set post_check=d.outcome, drop_reason=nullif(d.outcome,'pass'),
        clean_first_name=d.first, clean_company_name=d.company from
        jsonb_to_recordset(${JSON.stringify(values)}::jsonb) as d(id uuid,outcome text,first text,company text)
        where ${leads.id}=d.id`);
      return true;
    }
    await queueStage(tx, lease, "final");
    return false;
  });
}
