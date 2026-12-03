import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { CsvError, parse } from "csv-parse";
import { eq } from "drizzle-orm";
import { CampaignError, lockActiveCampaign, type CampaignTransaction } from "../db/campaign-lock";
import { campaigns, importErrors, leads } from "../db/schema";

const batchSize = 250;
const requiredHeaders = ["First Name", "Last Name", "Title", "Email", "Company Name", "Company Website"];

function validateHeaders(headers: string[]) {
  if (headers.some(name => !name.trim() || name.includes("\0")) || new Set(headers).size !== headers.length) {
    throw new CampaignError("CSV headers must be nonblank and unique.", 400);
  }
  const missing = requiredHeaders.filter(name => !headers.includes(name));
  if (missing.length) throw new CampaignError(`Missing CSV columns: ${missing.join(", ")}.`, 400);
}

async function storeRecords(tx: CampaignTransaction, campaignId: string, records: AsyncIterable<string[]>) {
  let headers: string[] | undefined;
  let sourceRecord = 0;
  const rows: (typeof leads.$inferInsert)[] = [];
  const errors: (typeof importErrors.$inferInsert)[] = [];

  async function flush() {
    if (rows.length) await tx.insert(leads).values(rows.splice(0));
    if (errors.length) await tx.insert(importErrors).values(errors.splice(0));
  }

  for await (const fields of records) {
    if (!headers) {
      validateHeaders(fields);
      headers = fields;
      continue;
    }
    sourceRecord++;
    if (fields.length !== headers.length) {
      errors.push({ campaignId, sourceRecord, diagnostic: `Expected ${headers.length} columns, received ${fields.length}.` });
    } else if (fields.some(value => value.includes("\0"))) {
      errors.push({ campaignId, sourceRecord, diagnostic: "Field contains a null character." });
    } else {
      const raw = Object.fromEntries(headers.map((name, i) => [name, fields[i]]));
      rows.push({ campaignId, sourceRecord, raw });
    }
    if (rows.length + errors.length >= batchSize) await flush();
  }
  if (!headers) throw new CampaignError("The CSV is missing its header.", 400);
  await flush();
  return headers;
}

export async function importCsv(campaignId: string, filename: string, body: ReadableStream<Uint8Array>) {
  const { db } = await import("../db/index");
  await db.transaction(async tx => {
    const campaign = await lockActiveCampaign(tx, campaignId);
    const source = Readable.fromWeb(body as NodeReadableStream<Uint8Array>);
    const digest = createHash("sha256");
    if (campaign.importSha256) {
      for await (const chunk of source) digest.update(chunk);
      if (digest.digest("hex") !== campaign.importSha256) {
        throw new CampaignError("This campaign already contains a different CSV.", 409);
      }
      return;
    }

    let headers: string[] = [];
    try {
      await pipeline(source, async function* (chunks) {
        for await (const chunk of chunks) {
          digest.update(chunk);
          yield chunk;
        }
      }, parse({ bom: true, relax_column_count: true }), async records => {
        headers = await storeRecords(tx, campaignId, records);
      });
    } catch (error) {
      if (error instanceof CsvError) {
        throw new CampaignError(`Invalid CSV near line ${error.lines}: ${error.code}.`, 400);
      }
      throw error;
    }
    await tx.update(campaigns).set({
      importStatus: "imported", importHeaders: headers, importFilename: filename, importSha256: digest.digest("hex"),
    }).where(eq(campaigns.id, campaignId));
  });
}
