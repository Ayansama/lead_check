import { and, eq, gt } from "drizzle-orm";
import { leads } from "../db/schema";

export function csvRecord(values: string[]) {
  return values.map(value => /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value).join(",") + "\r\n";
}

export async function exportQualified(id: string, headers: string[]) {
  const { db } = await import("../db/index");
  const encode = new TextEncoder();
  let cursor = 0;
  return new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(encode.encode(csvRecord(headers))); },
    async pull(controller) {
      const rows = await db.select({ raw: leads.raw, first: leads.cleanFirstName,
        company: leads.cleanCompanyName, record: leads.sourceRecord }).from(leads)
        .where(and(eq(leads.campaignId, id), eq(leads.qualified, true), gt(leads.sourceRecord, cursor)))
        .orderBy(leads.sourceRecord).limit(250);
      if (rows.length) {
        const records = rows.map(row => {
          const fields = { ...row.raw, "First Name": row.first ?? "", "Company Name": row.company ?? "" } as Record<string, string>;
          return csvRecord(headers.map(key => fields[key] ?? ""));
        });
        controller.enqueue(encode.encode(records.join("")));
        cursor = rows[rows.length - 1].record;
      }
      if (rows.length < 250) controller.close();
    },
  });
}
