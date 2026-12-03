import { z } from "zod";
import { CampaignError } from "../db/campaign-lock";
import { RetryableLlmError, withLlmRetries, type ChatClient } from "./client";

const decision = z.strictObject({ key: z.string(), fit: z.enum(["fit", "no_fit"]) });
const output = { name: "company_fit", schema: z.toJSONSchema(decision, { target: "openapi-3.0" }) };
export type CompanyDecision = { fit: "fit" | "no_fit" | "error"; attempts: number; error: string | null };

export async function classifyCompany(getClient: () => ChatClient, prompt: string, key: string,
  profile: Record<string, string>): Promise<CompanyDecision> {
  let attempts = 0;
  try {
    const client = getClient();
    const fit = await withLlmRetries(async () => {
      attempts++;
      const response = await client.complete(prompt, JSON.stringify({ key, company: profile }), output);
      try {
        const result = decision.parse(JSON.parse(response));
        if (result.key !== key) throw new Error();
        return result.fit;
      } catch {
        throw new RetryableLlmError("Invalid company classification or mismatched company key.");
      }
    }, { background: true });
    return { fit, attempts, error: null };
  } catch (error) {
    if (!(error instanceof CampaignError)) throw error;
    return { fit: "error", attempts, error: error.message };
  }
}
