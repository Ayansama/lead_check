import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { GET } from "../app/api/campaigns/[id]/runs/[runId]/route";
import { campaigns, leads, processingRuns } from "../lib/db/schema";
import { companyIdentity, companyProfile } from "../lib/processing/company-profile";
import { createChatClient, RetryableLlmError, withLlmRetries, type ChatClient } from "../lib/llm/client";
import type { RunLease } from "../lib/processing/run-lease";

const pg = new PGlite();
const db = drizzle(pg);
vi.mock("../lib/db/index", () => ({ db }));
let claim: () => Promise<RunLease | null>;
let chunk: typeof import("../lib/processing/company-fit").processCompanyChunk;
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
  const { claimRun } = await import("../lib/processing/worker");
  claim = () => claimRun(["company_fit"]);
  ({ processCompanyChunk: chunk } = await import("../lib/processing/company-fit"));
}, 30000);
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
afterAll(() => pg.close());

const prompt = "The ICP targets software companies with 51–500 employees.";
const model = "snapshot-model";
const acme = { "Company Website": "https://www.acme.com", "Company Industry": "software", "Company Employee Count": "200" };
const builder = { "Company Website": "builder.com", "Company Industry": "construction", "Company Employee Count": "200" };
const enterprise = { "Company Website": "large.com", "Company Industry": "software", "Company Employee Count": "5000" };
async function queued(rows: Record<string, string>[]) {
  const [campaign] = await db.insert(campaigns).values({ name: "Software ICP" }).returning();
  const [run] = await db.insert(processingRuns).values({
    campaignId: campaign.id, companyPrompt: prompt, companyHash: "company", titlePrompt: "Titles", titleHash: "title", model,
  }).returning();
  if (rows.length) await db.insert(leads).values(rows.map((raw, i) => ({
    campaignId: campaign.id, runId: run.id, preprocessed: true, sourceRecord: i + 1, raw,
  })));
  return run;
}
const saved = (id: string) => db.select().from(leads).where(eq(leads.runId, id)).orderBy(leads.sourceRecord);
const status = (id: string, runId: string) => GET(new Request("http://localhost"), { params: Promise.resolve({ id, runId }) });
async function drain(lease: RunLease, complete: ChatClient["complete"], size = 8) {
  const factory = (id?: string) => {
    expect(id).toBe(model);
    return { model, complete };
  };
  while (await chunk(lease, factory, size)) { /* exhaust committed chunks */ }
}
const fits: ChatClient["complete"] = async (system, input) => {
  expect(system).toBe(prompt);
  const { key, company } = JSON.parse(input);
  return JSON.stringify({ key, fit: company.industry === "software" && company.employees === "200" ? "fit" : "no_fit" });
};

it("uses website or consistent name evidence and keeps ambiguous identities and segments separate", () => {
  const key = (raw: Record<string, string>, record = 1) => companyIdentity(raw, record).key;
  expect(key(acme)).toBe(key({ "Company Website": "ACME.com/about" }, 7));
  const named = { "Company Name": "Acme, Inc.", "Company Country": "USA" };
  expect(key(named)).toBe(key({ "Company Name": " ACME ", "Company Country": "usa" }, 9));
  expect(key(named)).not.toBe(key({ ...named, "Company Country": "France" }));
  expect(key({})).not.toBe(key({}, 2));
  expect(key({ ...acme, Segment: "Research" })).not.toBe(key({ ...acme, Segment: "Retail" }));
  expect(companyProfile({ Email: "private@example.com", "First Name": "Pat", Segment: "Software" })).toMatchObject({ segment: "Software" });
  expect(JSON.stringify(companyProfile({ Email: "private@example.com" }))).not.toContain("private");
});

it("evaluates 3 keys for 5 leads using the best profile and the frozen prompt and model", async () => {
  const rich = { ...acme, "Company Description": "First complete profile" };
  const run = await queued([{ "Company Website": "acme.com" }, rich, { ...rich, "Company Description": "Later tie" }, builder, enterprise]);
  const lease = (await claim())!;
  expect(await claim()).toBeNull();
  const complete = vi.fn(fits);
  await drain(lease, complete);
  expect(complete).toHaveBeenCalledTimes(3);
  expect(complete.mock.calls.map(c => JSON.parse(c[1]).company.description)).toContain("First complete profile");
  const stored = await saved(run.id);
  expect(stored.map(r => r.companyFit)).toEqual(["fit", "fit", "fit", "no_fit", "no_fit"]);
  expect(stored.map(r => r.dropReason)).toEqual([null, null, null, "company_no_fit", "company_no_fit"]);
  expect(stored.every(r => r.titleFit === null)).toBe(true);
  const result = await (await status(run.campaignId, run.id)).json();
  expect(result).toMatchObject({ stage: "title_fit", status: "queued", companyAttempts: 3, companyEvaluations: 3,
    companyFitLeads: 3, companyNoFitLeads: 2, companyErrorLeads: 0 });
  expect(result).not.toHaveProperty("leaseToken");
  expect((await status(randomUUID(), run.id)).status).toBe(404);
  expect(await claim()).toBeNull();
});

it("resumes after a committed chunk and fences the expired owner even with a late response", async () => {
  const run = await queued([acme, builder, enterprise]);
  const first = (await claim())!;
  const complete = vi.fn(fits);
  const factory = () => ({ model, complete });
  expect(await chunk(first, factory, 1)).toBe(true); // key preparation
  expect(await chunk(first, factory, 1)).toBe(true);
  const committedKey = JSON.parse(complete.mock.calls[0][1]).key;
  let deliver!: () => void;
  let started!: () => void;
  const sent = new Promise<void>(resolve => { started = resolve; });
  const late = chunk(first, () => ({ model, complete: async (_, input) => {
    started();
    return new Promise(resolve => { deliver = () => resolve(JSON.stringify({ key: JSON.parse(input).key, fit: "fit" })); });
  } }), 1);
  await sent;
  await db.update(processingRuns).set({ leaseExpiresAt: new Date(0) }).where(eq(processingRuns.id, run.id));
  const replacement = (await claim())!;
  expect(replacement.token).not.toBe(first.token);
  const resumed = vi.fn(fits);
  await drain(replacement, resumed, 1);
  expect(resumed.mock.calls.map(c => JSON.parse(c[1]).key)).not.toContain(committedKey);
  const before = await saved(run.id);
  deliver();
  expect(await late).toBe(false);
  expect(await saved(run.id)).toEqual(before);
  expect(await (await status(run.campaignId, run.id)).json()).toMatchObject({ companyAttempts: 3, companyEvaluations: 3 });
});

it("retries rate limits and malformed replies, persists exhausted errors independently of no_fit", async () => {
  const run = await queued([acme, acme, builder]);
  const lease = (await claim())!;
  vi.stubEnv("LLM_API_KEY", "test-only");
  const attempts = new Map<string, number>();
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe(model);
    expect(body.temperature).toBe(0);
    expect(body.response_format.json_schema.strict).toBe(true);
    const { key, company } = JSON.parse(body.messages[1].content);
    const n = (attempts.get(key) || 0) + 1;
    attempts.set(key, n);
    if (company.industry === "software" && n === 1) return new Response(null, { status: 429, headers: { "Retry-After": "0" } });
    const content = company.industry === "software" ? JSON.stringify({ key, fit: "fit" })
      : n === 1 ? "not JSON" : n === 2 ? JSON.stringify({ key, fit: "maybe" }) : JSON.stringify({ key: "wrong", fit: "no_fit" });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
  });
  vi.stubGlobal("fetch", fetchMock);
  while (await chunk(lease, createChatClient)) { /* drain */ }
  const results = await saved(run.id);
  expect(results.map(r => r.companyFit)).toEqual(["fit", "fit", "error"]);
  expect(results[2]).toMatchObject({ companyAttempts: 3, dropReason: "company_error", titleFit: null,
    companyError: "Invalid company classification or mismatched company key." });
  expect(await (await status(run.campaignId, run.id)).json()).toMatchObject({
    companyEvaluations: 2, companyAttempts: 5, companyFitLeads: 2, companyNoFitLeads: 0, companyErrorLeads: 1,
  });
});

it("caps concurrent calls at three and hands off empty runs", async () => {
  const empty = await queued([]);
  const unused = vi.fn(fits);
  await drain((await claim())!, unused);
  expect(unused).not.toHaveBeenCalled();
  expect(await (await status(empty.campaignId, empty.id)).json()).toMatchObject({ stage: "title_fit", companyEvaluations: 0 });
  await queued(Array.from({ length: 8 }, (_, i) => ({ ...acme, "Company Website": `org${i}.com` })));
  let active = 0, peak = 0;
  await drain((await claim())!, async (...args) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    return fits(...args);
  });
  expect(peak).toBe(3);
});

it("waits the full provider cooldown before retrying and stops on an excessive wait", async () => {
  vi.useFakeTimers();
  try {
    const retryAt = new Date(Math.ceil(Date.now() / 1000) * 1000 + 12000);
    const operation = vi.fn().mockRejectedValueOnce(new RetryableLlmError("Rate limit", 503, retryAt.toUTCString()))
      .mockResolvedValue("ok");
    const result = withLlmRetries(operation, { background: true });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(retryAt.getTime() - Date.now() - 1);
    expect(operation).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe("ok");
    const longWait = vi.fn().mockRejectedValue(new RetryableLlmError("Rate limit", 503, "121"));
    await expect(withLlmRetries(longWait, { background: true })).rejects.toMatchObject({ status: 503 });
    expect(longWait).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
