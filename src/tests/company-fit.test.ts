import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { GET } from "../app/api/campaigns/[id]/runs/[runId]/route";
import { campaigns, leads, processingRuns, providerQuotas } from "../lib/db/schema";
import type { CompanyInput } from "../lib/llm/classify";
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
  const { companies } = JSON.parse(input) as { companies: CompanyInput[] };
  return JSON.stringify({ decisions: companies.map(({key, company}) => ({key, fit: company.industry === "software" && company.employees === "200" ? "fit" : "no_fit"})) });
};

it("schedules the earliest retry or lease expiry and ignores archived and finished campaigns", async () => {
  const { nextWakeDelay } = await import("../lib/processing/worker");
  expect(await nextWakeDelay()).toBeNull();
  const pending = await queued([]);
  const leased = await queued([]);
  await db.update(processingRuns).set({ retryAt: new Date(Date.now() + 120000) }).where(eq(processingRuns.id, pending.id));
  await db.update(processingRuns).set({ status: "running", leaseExpiresAt: new Date(Date.now() + 60000) })
    .where(eq(processingRuns.id, leased.id));
  expect(await nextWakeDelay()).toBeGreaterThan(50000);
  expect(await nextWakeDelay()).toBeLessThanOrEqual(61000);
  await db.update(campaigns).set({ archivedAt: new Date() }).where(eq(campaigns.id, leased.campaignId));
  expect(await nextWakeDelay()).toBeGreaterThan(110000);
  await db.update(processingRuns).set({ status: "completed" }).where(eq(processingRuns.id, pending.id));
  expect(await nextWakeDelay()).toBeNull();
});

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
  expect(complete).toHaveBeenCalledTimes(1);
  expect(JSON.parse(complete.mock.calls[0][1]).companies.map((c: CompanyInput) => c.company.description)).toContain("First complete profile");
  const stored = await saved(run.id);
  expect(stored.map(r => r.companyFit)).toEqual(["fit", "fit", "fit", "no_fit", "no_fit"]);
  expect(stored.map(r => r.dropReason)).toEqual([null, null, null, "company_no_fit", "company_no_fit"]);
  expect(stored.every(r => r.titleFit === null)).toBe(true);
  const result = await (await status(run.campaignId, run.id)).json();
  expect(result).toMatchObject({ stage: "title_fit", status: "queued", companyAttempts: 1, companyEvaluations: 3,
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
  const committedWebsite = JSON.parse(complete.mock.calls[0][1]).companies[0].company.website;
  let deliver!: () => void;
  let started!: () => void;
  const sent = new Promise<void>(resolve => { started = resolve; });
  const late = chunk(first, () => ({ model, complete: async (_, input) => {
    started();
    return new Promise(resolve => { deliver = () => resolve(JSON.stringify({ decisions: [{ key: JSON.parse(input).companies[0].key, fit: "fit" }] })); });
  } }), 1);
  await sent;
  await db.update(processingRuns).set({ leaseExpiresAt: new Date(0) }).where(eq(processingRuns.id, run.id));
  const replacement = (await claim())!;
  expect(replacement.token).not.toBe(first.token);
  const resumed = vi.fn(fits);
  await drain(replacement, resumed, 1);
  expect(resumed.mock.calls.map(c => JSON.parse(c[1]).companies[0].company.website)).not.toContain(committedWebsite);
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
  vi.stubEnv("GROQ_TPM", "9999999");
  vi.stubEnv("GROQ_RPM", "999999");
  const attempts = new Map<string, number>();
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe(model);
    expect(body.temperature).toBe(0);
    expect(body.response_format.json_schema.strict).toBe(true);
    const [{ key, company }] = JSON.parse(body.messages[1].content).companies;
    const n = (attempts.get(company.website) || 0) + 1;
    attempts.set(company.website, n);
    if (company.industry === "software" && n === 1) return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
    const content = company.industry === "software" ? JSON.stringify({ decisions: [{ key, fit: "fit" }] })
      : n === 1 ? "not JSON" : n === 2 ? JSON.stringify({ key, fit: "maybe" }) : JSON.stringify({ key: "wrong", fit: "no_fit" });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
  });
  vi.stubGlobal("fetch", fetchMock);
  while (await chunk(lease, createChatClient, 1)) { /* until quota wait */ }
  expect(await claim()).toBeNull();
  expect((await saved(run.id)).filter(r => r.companyFit === null).length).toBeGreaterThan(0);
  await db.update(providerQuotas).set({ retryAt: new Date(0) });
  await db.update(processingRuns).set({ retryAt: new Date(0) }).where(eq(processingRuns.id, run.id));
  const resumed = (await claim())!;
  while (await chunk(resumed, createChatClient, 1)) { /* resume */ }
  const results = await saved(run.id);
  expect(results.map(r => r.companyFit)).toEqual(["fit", "fit", "error"]);
  expect(results[2]).toMatchObject({ companyAttempts: 3, dropReason: "company_error", titleFit: null,
    companyError: "Invalid company batch. Expected one decision per requested key." });
  expect(await (await status(run.campaignId, run.id)).json()).toMatchObject({
    companyEvaluations: 2, companyAttempts: 5, companyFitLeads: 2, companyNoFitLeads: 0, companyErrorLeads: 1,
  });
});

it("scores eight companies together and hands off empty runs", async () => {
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
  expect(peak).toBe(1);
});

it("splits an invalid batch and preserves valid companies from either half", async () => {
  const run = await queued([acme, builder, enterprise]);
  const lease = (await claim())!;
  const sizes: number[] = [];
  await drain(lease, async (...args) => {
    const companies: CompanyInput[] = JSON.parse(args[1]).companies;
    sizes.push(companies.length);
    if (companies.length === 3) return '{"decisions":[]}';
    return fits(...args);
  });
  expect(sizes).toEqual([3,3,3,2,1]);
  expect((await saved(run.id)).map(r=>r.companyFit)).toEqual(["fit","no_fit","no_fit"]);
  expect(await (await status(run.campaignId, run.id)).json()).toMatchObject({ companyEvaluations: 3, companyAttempts: 5 });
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
