import { z } from "zod";
import { CampaignError } from "../db/campaign-lock";

export interface ChatClient {
  model: string;
  complete(system: string, input: string, output: { name: string; schema: Record<string, unknown> }): Promise<string>;
}

const completion = z.object({ choices: z.array(z.object({
  finish_reason: z.literal("stop"), message: z.object({ content: z.string() }),
})).min(1) });

export class RetryableLlmError extends CampaignError {
  constructor(message: string, status = 502, readonly retryAfter: string | null = null, readonly retryInteractive = false) {
    super(message, status);
  }
}

export async function withLlmRetries<T>(operation: () => Promise<T>, { background = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof RetryableLlmError) || attempt >= 3) throw error;
      if (!background && !error.retryInteractive) throw error;
      let wait = 250 * 2 ** (attempt - 1) * (1 + Math.random());
      if (error.retryAfter) {
        const value = error.retryAfter;
        const minimum = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
        if (Number.isFinite(minimum)) wait = Math.max(minimum, wait);
      }
      // Interactive requests surface a long cooldown; the background worker can wait.
      if (wait > (background ? 120000 : 10000)) throw error;
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
}

export function createChatClient(model = process.env.LLM_MODEL?.trim() || "openai/gpt-oss-20b"): ChatClient {
  const key = process.env.LLM_API_KEY?.trim();
  if (!key) throw new CampaignError("Set LLM_API_KEY on the server before using the LLM.", 503);
  return {
    model,
    async complete(system, input, output) {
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
        throw new RetryableLlmError("Could not connect to the LLM provider.");
      }
      if (!response.ok) {
        const message = `LLM request failed (HTTP ${response.status}).`;
        await response.body?.cancel();
        if (response.status === 429 || response.status >= 500) {
          throw new RetryableLlmError(message, response.status === 429 ? 503 : 502, response.headers.get("retry-after"), true);
        }
        throw new CampaignError(message, 502);
      }
      const parsed = completion.safeParse(await response.json().catch(() => null));
      if (!parsed.success) throw new RetryableLlmError("The LLM returned an incomplete response.");
      return parsed.data.choices[0].message.content;
    },
  };
}
