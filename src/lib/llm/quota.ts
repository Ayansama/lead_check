import pLimit from "p-limit";
import { eq } from "drizzle-orm";
import { CampaignError } from "../db/campaign-lock";
import { providerQuotas } from "../db/schema";

export type Provider = "groq" | "cloudflare";
export const cloudflareModel = "@cf/zai-org/glm-4.7-flash";
export function configuredFallback() {
  return process.env.CLOUDFLARE_FALLBACK_ENABLED === "true" && process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN ? cloudflareModel : null;
}
export class QuotaWait extends CampaignError {
  constructor(readonly provider: Provider, readonly retryAt: Date, readonly dispatched = false) {
    super(`Waiting for ${provider} quota. Retry at ${retryAt.toISOString()}.`, 429);
  }
}

function resetMs(value: string | null, now: number) {
  if (!value) return 0;
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 1000;
  if (/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/.test(value)) {
    const units: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };
    return [...value.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)].reduce((n, m) => n + Number(m[1]) * units[m[2]], 0);
  }
  return Math.max(0, Date.parse(value) - now) || 0;
}
export function cooldownMs(headers: Headers, streak: number, now = Date.now(), needed = 1) {
  const hints = [resetMs(headers.get("retry-after"), now)];
  for (const resource of ["requests", "tokens"]) {
    const remaining = headers.get("x-ratelimit-remaining-" + resource);
    if (remaining === null || Number(remaining) < (resource === "tokens" ? needed : 1))
      hints.push(resetMs(headers.get("x-ratelimit-reset-" + resource), now));
  }
  const longest = Math.max(...hints);
  if (longest > 0 || /^0+(?:\.0+)?$/.test(headers.get("retry-after") ?? "")) return longest;
  return Math.min(900000, 30000 * 2 ** Math.min(5, streak));
}
const state = globalThis as typeof globalThis & { roisterPacing?: ReturnType<typeof makePacing> };
function makePacing() { return { groq: { gate: pLimit(1), next: 0 }, cloudflare: { gate: pLimit(1), next: 0 } }; }
function limit(value: string | undefined, fallback: number) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
export const groqTokenBudget = () => Math.floor(limit(process.env.GROQ_TPM, 8000) * 0.8);
export const estimateTokens = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / 3);
export async function paced(provider: Provider, tokens: number, send: () => Promise<Response>) {
  const slot = (state.roisterPacing ??= makePacing())[provider];
  return slot.gate(async () => {
    const { db } = await import("../db/index");
    const [saved] = await db.select().from(providerQuotas).where(eq(providerQuotas.provider, provider));
    if (saved?.retryAt && saved.retryAt.getTime() > Date.now()) throw new QuotaWait(provider, saved.retryAt);
    const delay = Math.max(0, slot.next - Date.now());
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const start = Date.now();
    const spacing = (used: number) => provider === "groq" ? 60000 * Math.max(1 / (0.8 * limit(process.env.GROQ_RPM, 30)), used / groqTokenBudget()) : 1000;
    slot.next = start + spacing(tokens);
    const response = await send();
    if (response.status === 429) {
      const streak = saved?.streak ?? 0;
      const retryAt = new Date(Date.now() + cooldownMs(response.headers, streak, Date.now(), tokens));
      await response.body?.cancel();
      await db.insert(providerQuotas).values({ provider, streak: streak + 1, retryAt })
        .onConflictDoUpdate({ target: providerQuotas.provider, set: { streak: streak + 1, retryAt } });
      console.info("LLM provider rate limited", { provider, retryAt: retryAt.toISOString() });
      throw new QuotaWait(provider, retryAt, true);
    }
    if (response.ok) {
      const used = (await response.clone().json().catch(() => null))?.usage?.total_tokens;
      if (Number.isFinite(used) && used > 0) slot.next = start + spacing(used);
      if (saved?.streak) await db.update(providerQuotas).set({ streak: 0, retryAt: null }).where(eq(providerQuotas.provider, provider));
      const exhausted = ["requests", "tokens"].filter(r => response.headers.get("x-ratelimit-remaining-" + r) === "0");
      const reset = Math.max(0, ...exhausted.map(r => resetMs(response.headers.get("x-ratelimit-reset-" + r), Date.now())));
      if (reset > 0) {
        const retryAt = new Date(Date.now() + reset);
        await db.insert(providerQuotas).values({ provider, retryAt }).onConflictDoUpdate({ target: providerQuotas.provider,
          set: { retryAt, streak: 0 } });
      }
    }
    return response;
  });
}
