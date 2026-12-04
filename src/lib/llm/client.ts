import { z } from "zod";
import { CampaignError } from "../db/campaign-lock";
import { estimateTokens, paced, QuotaWait, type Provider } from "./quota";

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
export class InvalidCompletion extends RetryableLlmError {}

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

export function createChatClient(model = process.env.LLM_MODEL?.trim() || "openai/gpt-oss-20b", provider: Provider = "groq"): ChatClient {
  const cf = provider === "cloudflare";
  const key = (cf ? process.env.CLOUDFLARE_API_TOKEN : process.env.LLM_API_KEY)?.trim();
  const account = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (cf && (!key || !account || !/^[a-f\d]{32}$/i.test(account))) throw new CampaignError("Check the Workers AI account ID and token.", 503);
  if (!key) throw new CampaignError("Set LLM_API_KEY on the server before using the LLM.", 503);
  return {
    model,
    async complete(system, input, output) {
      // Prompt drafting needs room for two full prompts plus the model's reasoning tokens.
      const maxTokens = output.name === "icp_prompts" ? 4096 : output.name === "company_fit" ? 1536 : 2048;
      const contract = output.name === "title_fit"
        ? "\nEvaluate each titles[] item independently using the criteria above. A matching role or equivalent wording gets fit, a nonmatching role gets no_fit. Return one decision per numeric id. Keep the id and its decision together."
        : output.name === "company_fit"
          ? "\nEvaluate each companies[] profile independently. Return one decision for every supplied key, copying the key exactly."
          : "";
      const body = JSON.stringify({
        model, temperature: 0, max_completion_tokens: maxTokens,
        response_format: { type: "json_schema", json_schema: { ...output, strict: true } },
        ...(cf ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        ...(!cf && model.startsWith("openai/gpt-oss-") ? { reasoning_effort: "low" } : {}),
        messages: [{ role: "system", content: system + contract }, { role: "user", content: input }],
      });
      const url = cf ? `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions` : "https://api.groq.com/openai/v1/chat/completions";
      const response = await paced(provider, estimateTokens(body) + maxTokens, async () => {
        try { return await fetch(url, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body,
        }); } catch { throw new RetryableLlmError("Could not connect to the LLM provider."); }
      });
      if (!response.ok) {
        const message = `LLM request failed (HTTP ${response.status}).`;
        await response.body?.cancel();
        if (response.status >= 500) {
          throw new RetryableLlmError(message, 502, response.headers.get("retry-after"), true);
        }
        throw new CampaignError(message, 502);
      }
      const parsed = completion.safeParse(await response.json().catch(() => null));
      if (!parsed.success) throw new InvalidCompletion("The LLM returned an incomplete response.");
      return parsed.data.choices[0].message.content;
    },
  };
}

// A logical batch can attempt both providers. Count only dispatched requests on a quota wait.
export function scoringClient(model: string, fallback: string | null | undefined, factory = createChatClient) {
  let attempts = 0;
  let decisionModel = "";
  async function attempt(provider: Provider, id: string, args: Parameters<ChatClient["complete"]>) {
    const client = factory(id, provider);
    attempts++;
    try {
      const content = await client.complete(...args);
      decisionModel = provider + "/" + id;
      return content;
    } catch (e) {
      if (e instanceof QuotaWait && !e.dispatched) attempts--;
      throw e;
    }
  }
  return { model, get attempts() { return attempts; }, get decisionModel() { return decisionModel; },
    async complete(...args: Parameters<ChatClient["complete"]>) {
      try { return await attempt("groq", model, args); }
      catch (primary) {
        if (!(primary instanceof QuotaWait) || !fallback || primary.retryAt.getTime() - Date.now() <= 120000) throw primary;
        try { return await attempt("cloudflare", fallback, args); }
        catch (secondary) {
          if (secondary instanceof QuotaWait && secondary.retryAt > primary.retryAt) throw primary;
          if (secondary instanceof CampaignError && !(secondary instanceof RetryableLlmError) && !(secondary instanceof QuotaWait)) {
            console.warn("Cloudflare fallback unavailable; waiting for Groq.", { status: secondary.status });
            throw primary;
          }
          throw secondary;
        }
      }
    },
  };
}
