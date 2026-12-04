import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { GET as list } from "../app/api/campaigns/[id]/leads/route";
import { GET as download } from "../app/api/campaigns/[id]/export/route";
import { importCsv } from "../lib/csv/import";
import { preprocess } from "../lib/processing/preprocess";
import { campaigns, leads, processingRuns as runs } from "../lib/db/schema";
import { csvRecord } from "../lib/export/csv";
import { campaignProgress } from "../lib/db/metrics";
import type { ChatClient } from "../lib/llm/client";

const pg = new PGlite(), db = drizzle(pg);
vi.mock("../lib/db/index", () => ({ db }));
let worker: typeof import("../lib/processing/worker");
let titles: typeof import("../lib/processing/title-fit");
let post: typeof import("../lib/processing/post-fit");
let final: typeof import("../lib/processing/finalize");
let companies: typeof import("../lib/processing/company-fit");
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
  worker = await import("../lib/processing/worker");
  titles = await import("../lib/processing/title-fit");
  post = await import("../lib/processing/post-fit");
  final = await import("../lib/processing/finalize");
  companies = await import("../lib/processing/company-fit");
}, 30000);
afterAll(() => pg.close());

const headers = ["Email","First Name","Last Name","Title","Company Name","Company Website","Notes"];
const titlePrompt = "Match CTOs, Engineering Managers, and DevOps Leads.";
const model = "fixture-model";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (query = "") => new Request("http://localhost/api" + query);
async function campaignWithRun(stage: string) {
  const [c] = await db.insert(campaigns).values({ name: "Test", importHeaders: headers }).returning();
  const [run] = await db.insert(runs).values({ campaignId: c.id, stage, companyPrompt: "Software", titlePrompt,
    model, companyHash: "company", titleHash: "title" }).returning();
  return run;
}
const factory = (complete: ChatClient["complete"]) => (m?: string) => {
  expect(m).toBe(model); return { model, complete };
};
const titleReply: ChatClient["complete"] = async (prompt, input) => {
  expect(prompt).toBe(titlePrompt);
  const { titles: batch } = JSON.parse(input) as {titles: {id: number; title: string}[]};
  return JSON.stringify({ decisions: batch.map(({ title, id }) => ({ id, fit: title === "marketing manager" ? "no_fit" : "fit" })).reverse() });
};
async function finish() {
  for (const stage of ["post_fit", "final"]) {
    const lease = await worker.claimRun([stage]);
    expect(lease?.stage).toBe(stage);
    const process = stage === "final" ? final.finalizeChunk : post.processPostFitChunk;
    while (await process(lease!)) { /* durable chunks */ }
  }
}
it("imports 9 source records and exports the one qualified lead with original headers and CSV quoting", async () => {
  const run = await campaignWithRun("company_fit");
  const id = run.campaignId;
  const row = (email: string, title = "Chief Technology Officer", domain = "acme.com") =>
    csvRecord([email, "Dr. Mary Ann", "Lee", title, "TFWW, Inc (TForce Worldwide)", domain, 'two, lines\nwith "quotes"']);
  const input = csvRecord(headers) + row("pat@acme.io") + "wrong,width\r\n" + row("") + row("bad") +
    row("PAT@acme.io") + row("jane@gmail.com") + row("lee@otherco.com") + row("sales@acme.com","Marketing Manager") + row("ed@builder.com","Director","builder.com");
  await importCsv(id, "fixture.csv", new Blob([input]).stream());
  expect(await preprocess(id)).toMatchObject({ importedLeads: 8, survivors: 5, importErrors: 1 });
  const { isNull, and } = await import("drizzle-orm");
  await db.update(leads).set({ runId: run.id }).where(and(eq(leads.campaignId,id),isNull(leads.dropReason)));
  expect((await download(req(),ctx(id))).status).toBe(409);
  const company = (await worker.claimRun(["company_fit"]))!;
  const classify = factory(async (_, input) => {
    const { companies } = JSON.parse(input);
    return JSON.stringify({ decisions: companies.map(({ key, company }: {key: string; company: {website: string}}) =>
      ({ key, fit: company.website === "builder.com" ? "no_fit" : "fit" })) });
  });
  while (await companies.processCompanyChunk(company,classify)) { /* drain */ }
  const lease = (await worker.claimRun(["title_fit"]))!;
  while (await titles.processTitleChunk(lease,factory(titleReply))) { /* drain */ }
  await finish();
  const rows = await db.select().from(leads).where(eq(leads.campaignId,id)).orderBy(leads.sourceRecord);
  expect(rows.map(r => r.dropReason)).toEqual([null,"blank_email","malformed_email","duplicate_email","personal_email","domain_mismatch","title_no_fit","company_no_fit"]);
  expect(rows.filter(r => r.companyFit === "fit")).toHaveLength(4);
  expect(rows.filter(r => r.titleFit === "fit")).toHaveLength(3);
  expect(rows.map(r => r.qualified)).toEqual([true,false,false,false,false,false,false,false]);
  expect(await campaignProgress(id)).toMatchObject({
    status: "completed", run: { companyEvaluations: 2, companyAttempts: 1, titleEvaluations: 2, titleAttempts: 1 },
    counts: { sourceRecords: 9, imported: 8, importErrors: 1, blankEmail: 1, malformedEmail: 1, duplicateEmail: 1,
      survivors: 5, companyFit: 4, companyNoFit: 1, companyError: 0, titleFit: 3, titleNoFit: 1, titleError: 0,
      personalEmail: 1, domainMismatch: 1, unverifiedDomain: 0, postPass: 1, qualified: 1, finalized: 8 },
  });
  const csv = await download(req(),ctx(id));
  expect(await csv.text()).toBe(csvRecord(headers) + csvRecord(["pat@acme.io","Mary","Lee","Chief Technology Officer","TForce Worldwide","acme.com",'two, lines\nwith "quotes"']));
  const page = await (await list(req("?status=dropped&companyFit=fit&pageSize=1&page=2"),ctx(id))).json();
  expect(page.total).toBe(3); expect(page.leads[0].dropReason).toBe("domain_mismatch");
  expect((await list(req("?page=0"),ctx(id))).status).toBe(400);
  expect((await db.select().from(runs).where(eq(runs.id,run.id)))[0]).toMatchObject({
    titleAttempts: 1, titleEvaluations: 2, titlePrompt, titleHash: run.titleHash, companyPrompt: run.companyPrompt, status: "completed",
  });
});

it("batches 81 distinct title/context keys as 40/40/1 and resumes without repeating committed keys", async () => {
  const run = await campaignWithRun("title_fit");
  const rows = Array.from({length: 260}, (_,i) => ({campaignId:run.campaignId, runId:run.id, sourceRecord:i+1,
    raw:{ Title: i % 80 === 0 ? "  CTO  " : "Engineer "+(i%80), Segment: i === 259 ? "retail" : "software" }, companyFit:"fit" as const }));
  await db.insert(leads).values(rows);
  const provider = vi.fn(titleReply);
  let lease = (await worker.claimRun(["title_fit"]))!;
  while (!provider.mock.calls.length) await titles.processTitleChunk(lease,factory(provider));
  await db.update(runs).set({ leaseExpiresAt:new Date(0) }).where(eq(runs.id,run.id));
  const stale = lease; lease = (await worker.claimRun(["title_fit"]))!;
  expect(await titles.processTitleChunk(stale,factory(provider))).toBe(false);
  while (await titles.processTitleChunk(lease,factory(provider))) { /* drain */ }
  expect(provider.mock.calls.map(call => JSON.parse(call[1]).titles.length)).toEqual([40,40,1]);
  expect((await db.select().from(leads).where(eq(leads.runId,run.id))).every(r=>r.titleFit==="fit")).toBe(true);
  await finish();
});

it("records missing titles and exhausted invalid decisions as errors and exports a header-only file", async () => {
  const run = await campaignWithRun("title_fit");
  await db.insert(leads).values(["", "CEO","CTO"].map((Title,i)=>({campaignId:run.campaignId,runId:run.id,sourceRecord:i+1,raw:{Title},companyFit:"fit" as const})));
  const lease = (await worker.claimRun(["title_fit"]))!;
  const provider = vi.fn<ChatClient["complete"]>().mockResolvedValueOnce("bad json")
    .mockResolvedValueOnce('{"decisions":[{"id":0,"fit":"fit"}]}')
    .mockResolvedValue('{"decisions":[{"id":0,"fit":"fit"},{"id":0,"fit":"no_fit"}]}');
  while (await titles.processTitleChunk(lease,factory(provider))) { /* drain */ }
  await finish();
  expect(provider).toHaveBeenCalledTimes(3);
  const rows = await db.select().from(leads).where(eq(leads.runId,run.id));
  expect(rows.every(r=>r.titleFit==="error" && r.qualified===false && r.titleError)).toBe(true);
  expect((await db.select().from(runs).where(eq(runs.id,run.id)))[0].status).toBe("completed_with_errors");
  expect(await (await download(req(),ctx(run.campaignId))).text()).toBe(csvRecord(headers));
});

it("defers title scoring and records the fallback model on successful recovery", async () => {
  const { QuotaWait } = await import("../lib/llm/quota");
  const run = await campaignWithRun("title_fit");
  await db.update(runs).set({ fallbackModel: "backup" }).where(eq(runs.id, run.id));
  await db.insert(leads).values({ campaignId: run.campaignId, runId: run.id, sourceRecord: 1, raw: {Title:"CTO"}, companyFit:"fit" });
  const lease = (await worker.claimRun(["title_fit"]))!;
  const short = new QuotaWait("groq", new Date(Date.now()+60000), true);
  const paused = factory(async () => { throw short; });
  while (await titles.processTitleChunk(lease, paused)) { /* prepare keys, then defer */ }
  expect(await worker.claimRun(["title_fit"])).toBeNull();
  expect((await db.select().from(leads).where(eq(leads.runId, run.id)))[0]).toMatchObject({titleFit:null,dropReason:null});
  await db.update(runs).set({retryAt:new Date(0)}).where(eq(runs.id,run.id));
  const next = (await worker.claimRun(["title_fit"]))!;
  while (await titles.processTitleChunk(next, (model, provider) => ({
    model: model!, complete: provider === "cloudflare" ? titleReply : async () => { throw new QuotaWait("groq",new Date(Date.now()+180000)); },
  }))) { /* drain */ }
  expect((await db.select().from(leads).where(eq(leads.runId,run.id)))[0]).toMatchObject({titleFit:"fit",titleDecisionModel:"cloudflare/backup"});
  expect((await db.select().from(runs).where(eq(runs.id,run.id)))[0]).toMatchObject({titleAttempts:2,titleEvaluations:1});
  await finish();
});

it("normalizes title and segment independently and quotes CSV fields", () => {
  expect(titles.titleIdentity({Title:"Chief   Technology Officer", Segment:"SaaS"})).toEqual(
    titles.titleIdentity({Title:"CHIEF TECHNOLOGY OFFICER",Segment:"saas"}));
  expect(titles.titleIdentity({Title:"CTO",Segment:"retail"}).key).not.toBe(titles.titleIdentity({Title:"CTO",Segment:"software"}).key);
  expect(csvRecord(['a,b','"quoted"',"line\n2",""])).toBe('"a,b","""quoted""","line\n2",\r\n');
  expect(post.checkPostFit({"Email":"jane@gmail.com","Company Website":"gmail.com","First Name":"Prof. Jane","Company Name":"Acme Inc"}))
    .toEqual({outcome:"pass",first:"Jane",company:"Acme"});
});

it("discards a late title response after another worker completes the run", async () => {
  const run = await campaignWithRun("title_fit");
  await db.insert(leads).values({ campaignId: run.campaignId, runId: run.id, sourceRecord: 1,
    raw: { Title: "Chief Technology Officer", Email: "pat@acme.io", "Company Website": "acme.com" }, companyFit: "fit" });
  const old = (await worker.claimRun(["title_fit"]))!;
  expect(await titles.processTitleChunk(old, factory(titleReply))).toBe(true);
  let deliver!: (s: string) => void;
  const late = titles.processTitleChunk(old, factory(async () => new Promise(resolve => { deliver = resolve; })));
  await vi.waitFor(() => expect(deliver).toBeDefined());
  await db.update(runs).set({ leaseExpiresAt: new Date(0) }).where(eq(runs.id, run.id));
  const replacement = (await worker.claimRun(["title_fit"]))!;
  while (await titles.processTitleChunk(replacement, factory(titleReply))) { /* drain */ }
  await finish();
  deliver('{"decisions":[{"id":0,"fit":"no_fit"}]}');
  expect(await late).toBe(false);
  const [row] = await db.select().from(leads).where(eq(leads.runId, run.id));
  expect(row).toMatchObject({ titleFit: "fit", qualified: true });
});

it("streams beyond both the browse page and a 250-row export chunk in source order", async () => {
  const [campaign] = await db.insert(campaigns).values({ name: "Completed export",
    status: "completed", importHeaders: ["First Name", "Title"] }).returning();
  const records = Array.from({ length: 253 }, (_, i) => ({
    campaignId: campaign.id, sourceRecord: i + 1, qualified: i !== 10, cleanFirstName: String(i + 1),
    raw: { "First Name": "Dr. Sample", Title: "Director" },
  }));
  await db.insert(leads).values([...records].reverse());
  const exportText = await (await download(req(), ctx(campaign.id))).text();
  expect(exportText).toBe(csvRecord(["First Name", "Title"]) +
    records.filter(r => r.qualified).map(r => csvRecord([r.cleanFirstName, "Director"])).join(""));
});
