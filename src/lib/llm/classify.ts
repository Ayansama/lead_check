import { z } from "zod";
import { RetryableLlmError, type ChatClient } from "./client";
import { estimateTokens, groqTokenBudget } from "./quota";

export type CompanyInput = { key: string; company: Record<string, string> };
const decision = z.strictObject({ key: z.string(), fit: z.enum(["fit", "no_fit"]) });
const batch = z.strictObject({ decisions: z.array(decision) });
const output = { name: "company_fit", schema: z.toJSONSchema(batch, { target: "openapi-3.0" }) };
export const companyBatchFits = (prompt: string, rows: CompanyInput[]) =>
  estimateTokens(prompt + JSON.stringify({ companies: rows }) + JSON.stringify(output)) + 1696 <= groqTokenBudget();

export class InvalidCompanyBatch extends RetryableLlmError {}
export async function classifyCompanies(client: ChatClient, prompt: string, companies: CompanyInput[]) {
  // Short batch-local keys save the model from reproducing 64-character database hashes.
  const items = companies.map(({ company }, i) => ({ key: String(i + 1), company }));
  const text = await client.complete(prompt, JSON.stringify({ companies: items }), output);
  try {
    const { decisions } = batch.parse(JSON.parse(text));
    const fits = new Map(decisions.map(d => [d.key, d.fit]));
    if (decisions.length === items.length && items.every(c => fits.has(c.key)))
      return new Map(companies.map((c, i) => [c.key, fits.get(items[i].key)!]));
  } catch { /* Retry malformed structured output. */ }
  throw new InvalidCompanyBatch("Invalid company batch. Expected one decision per requested key.");
}
