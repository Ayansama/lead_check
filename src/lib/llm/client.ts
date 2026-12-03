import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { CampaignError } from "../db/campaign-lock";

export interface ChatClient {
  model: string;
  complete(system: string, input: string, output: { name: string; schema: Record<string, unknown> }): Promise<string>;
}

const completion = z.object({ choices: z.array(z.object({
  finish_reason: z.literal("stop"), message: z.object({ content: z.string() }),
})).min(1) });

function retryDelay(value: string | null, attempt: number) {
  if (value) {
    const ms = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
    if (Number.isFinite(ms)) return Math.max(0, ms);
  }
  return 500 * 2 ** attempt;
}

export function createChatClient(): ChatClient {
  const key = process.env.LLM_API_KEY?.trim();
  if (!key) throw new CampaignError("Set LLM_API_KEY on the server before generating prompts or starting a run.", 503);
  const model = process.env.LLM_MODEL?.trim() || "openai/gpt-oss-20b";
  return {
    model,
    async complete(system, input, output) {
      for (let attempt = 0; ; attempt++) {
        let response: Response;
        try {
          response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              model, temperature: 0, response_format: { type: "json_schema", json_schema: { ...output, strict: true } },
              messages: [{ role: "system", content: system }, { role: "user", content: input }],
            }),
          });
        } catch {
          throw new CampaignError("Could not connect to the LLM provider. Retry prompt generation.", 502);
        }
        if (response.ok) {
          const parsed = completion.safeParse(await response.json().catch(() => null));
          if (parsed.success) return parsed.data.choices[0].message.content;
          throw new CampaignError("The LLM returned an incomplete response. Retry prompt generation.", 502);
        }
        const wait = retryDelay(response.headers.get("retry-after"), attempt);
        await response.body?.cancel();
        if ((response.status === 429 || response.status >= 500) && attempt < 2 && wait <= 10000) {
          await delay(wait);
          continue;
        }
        throw new CampaignError(`LLM request failed (HTTP ${response.status}). Check provider settings and retry.`,
          response.status === 429 ? 503 : 502);
      }
    },
  };
}
