import { describe, expect, it, vi } from "vitest";
import { cooldownMs, QuotaWait } from "../lib/llm/quota";
import { scoringClient } from "../lib/llm/client";
import { classifyCompanies, companyBatchFits } from "../lib/llm/classify";

describe("quota-aware routing", () => {
  it("honors provider hints, including daily limits, and caps only inferred waits", () => {
    expect([0,1,2,3,4,5,6].map(n => cooldownMs(new Headers(), n))).toEqual([30,60,120,240,480,900,900].map(n=>n*1000));
    const headers = new Headers({"retry-after":"4", "x-ratelimit-reset-tokens":"2m3.5s", "x-ratelimit-remaining-tokens":"20",
      "x-ratelimit-reset-requests":"23h", "x-ratelimit-remaining-requests":"900"});
    expect(cooldownMs(headers, 0, 0, 100)).toBe(123500);
    headers.set("retry-after", "Thu, 01 Jan 1970 01:00:00 GMT");
    expect(cooldownMs(headers, 0, 0, 100)).toBe(3600000);
    expect(cooldownMs(new Headers({"retry-after":"0"}), 0)).toBe(0);
  });
  it("keeps short waits on Groq, switches on long waits and returns the earliest available retry", async () => {
    const primary = vi.fn(), backup = vi.fn().mockResolvedValue("ok");
    const client = scoringClient("primary", "backup", (model, provider) => ({model: model!, complete: provider === "cloudflare" ? backup : primary}));
    const short = new QuotaWait("groq", new Date(Date.now()+60000), true);
    const long = new QuotaWait("groq", new Date(Date.now()+3600000));
    const call = () => client.complete("criterion", "profiles", {name:"company_fit",schema:{}});
    primary.mockRejectedValueOnce(short).mockRejectedValue(long);
    await expect(call()).rejects.toBe(short);
    expect(backup).not.toHaveBeenCalled();
    expect(await call()).toBe("ok");
    expect(client.attempts).toBe(2);
    expect(client.decisionModel).toBe("cloudflare/backup");
    const first = new QuotaWait("cloudflare", new Date(Date.now()+60000), true);
    backup.mockRejectedValueOnce(first).mockRejectedValueOnce(new QuotaWait("cloudflare", new Date(Date.now()+7200000)));
    await expect(call()).rejects.toBe(first);
    await expect(call()).rejects.toBe(long);
    expect(client.attempts).toBe(3);
  });
  it("rejects duplicate keys even when response length matches the request", async () => {
    const companies = ["a","b"].map(key => ({key,company:{name:key}}));
    const client = {model:"m",complete:async () => JSON.stringify({decisions:companies.map(()=>({key:"a",fit:"fit"}))})};
    await expect(classifyCompanies(client,"p",companies)).rejects.toThrow("Expected one decision");
    expect(companyBatchFits("p",companies)).toBe(true);
    expect(companyBatchFits("p",[{key:"k",company:{description:"a".repeat(100000)}}])).toBe(false);
  });
});
