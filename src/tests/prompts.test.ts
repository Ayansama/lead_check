import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { POST as uploadIcp } from "../app/api/campaigns/[id]/icp/route";
import { POST as uploadCsv } from "../app/api/campaigns/[id]/import/route";
import * as prompts from "../app/api/campaigns/[id]/prompts/route";
import { POST as start } from "../app/api/campaigns/[id]/runs/route";
import { campaigns, leads } from "../lib/db/schema";
import * as provider from "../lib/llm/client";
import { generatePromptPair, generatedPromptIssue } from "../lib/llm/prompts";
import { maxPdfBytes } from "../lib/pdf/extract";

const pg = new PGlite();
const db = drizzle(pg);
vi.mock("../lib/db/index", () => ({ db }));
beforeAll(() => migrate(db, { migrationsFolder: "drizzle" }), 30000);
afterAll(() => pg.close());
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const segment = "Market research firms. Primary buyer: Director of Sales.";
const pair = { companyPrompt: "Evaluate market research firms.", titlePrompt: "Look for the Director of Sales." };
const model = "test-model";
const req = () => new Request("http://localhost");
const csv = ["First Name,Last Name,Title,Email,Company Name,Company Website",
  "Ada,Lee,Director,ada@acme.com,Acme,acme.com", "Jan,Lee,VP,,Acme,acme.com"].join("\n");
async function campaign() {
  const [c] = await db.insert(campaigns).values({ name: "Test" }).returning();
  return { id: c.id, ctx: { params: Promise.resolve({ id: c.id }) } };
}

// One page with a standard font and an xref table. Empty content represents a page without selectable text.
function pdf(text: string) {
  const stream = text ? `BT /F1 12 Tf 20 100 Td (${text}) Tj ET\n` : "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let data = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f "];
  for (const [index, obj] of objects.entries()) {
    offsets.push(data.length.toString().padStart(10, "0") + " 00000 n ");
    data += `${index + 1} 0 obj\n${obj}\nendobj\n`;
  }
  return data + `xref\n0 6\n${offsets.join("\n")}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF`;
}
const upload = (body: string, type: string) => new Request("http://localhost", {
  method: "POST", body, headers: { "Content-Type": type, "X-Filename": "market.pdf" },
});
const edit = (data: unknown) => new Request("http://localhost", { method: "PATCH", body: JSON.stringify(data) });
const mockClient = (complete = vi.fn<provider.ChatClient["complete"]>().mockResolvedValue(JSON.stringify(pair))) =>
  vi.spyOn(provider, "createChatClient").mockReturnValue({ model, complete });

it("rejects generated response schemas and repeated instructions", () => {
  expect(generatedPromptIssue(pair)).toBeNull();
  expect(generatedPromptIssue({ ...pair, titlePrompt: 'Match VP Sales.\nResponse schema: {"fit": boolean}' }))
    .toMatch(/output schema/);
  expect(generatedPromptIssue({ ...pair, companyPrompt: "Target segment: Cloud\nDo not mention the headcount.\nDo not mention the headcount." }))
    .toMatch(/repeated instructions/);
});

it("accepts references to the application schema without accepting embedded schemas", async () => {
  const valid = {
    companyPrompt: "Target segment: Cloud Infrastructure & DevOps\nEvaluate the company as fit or no_fit using the supplied criteria and application response schema.",
    titlePrompt: "Target segment: Cloud Infrastructure & DevOps\nMatch any primary or secondary buyer role. Follow the application's output format.",
  };
  const client = { model, complete: vi.fn().mockResolvedValue(JSON.stringify(valid)) };
  expect(await generatePromptPair(client, segment)).toEqual(valid);
  for (const embedded of ['{"fit": boolean, "reason": string}', '{"results": [{"classification": "fit"}]}', '{classification: "fit"}']) {
    client.complete.mockResolvedValueOnce(JSON.stringify({ ...valid, companyPrompt: valid.companyPrompt + "\n" + embedded }));
    await expect(generatePromptPair(client, segment)).rejects.toMatchObject({ status: 502 });
  }
});

it("uses a separate drafting model and records the scoring model on the run", async () => {
  vi.stubEnv("PROMPT_LLM_MODEL", "openai/gpt-oss-120b");
  vi.stubEnv("LLM_MODEL", "openai/gpt-oss-20b");
  const factory = vi.spyOn(provider, "createChatClient").mockImplementation((requested) => ({
    model: requested || "openai/gpt-oss-20b",
    complete: vi.fn().mockResolvedValue(JSON.stringify(pair)),
  }));
  const { ctx } = await campaign();
  await uploadIcp(upload(pdf(segment), "application/pdf"), ctx);
  await uploadCsv(upload(csv, "text/csv"), ctx);
  expect((await (await prompts.POST(req(), ctx)).json()).model).toBe("openai/gpt-oss-120b");
  expect((await (await start(req(), ctx)).json()).model).toBe("openai/gpt-oss-20b");
  expect(factory).toHaveBeenCalledWith("openai/gpt-oss-120b");
});

it("uploads before CSV, edits exact text, and freezes one run across repeated starts", async () => {
  const { id, ctx } = await campaign();
  const client = mockClient();
  const uploaded = await uploadIcp(upload(pdf(segment), "application/pdf"), ctx);
  expect(uploaded.status).toBe(200);
  expect(await uploaded.json()).toEqual({ filename: "market.pdf", characters: segment.length });
  expect((await prompts.POST(req(), ctx)).status).toBe(409);
  expect(client).not.toHaveBeenCalled();
  expect((await uploadCsv(upload(csv, "text/csv"), ctx)).status).toBe(200);
  expect((await start(req(), ctx)).status).toBe(409);
  expect(await (await prompts.POST(req(), ctx)).json()).toEqual({ ...pair, model });
  const edited = "  Evaluate the café segment.\r\nKeep this line.  ";
  expect((await prompts.PATCH(edit({ companyPrompt: edited }), ctx)).status).toBe(200);
  const results = await Promise.all([start(req(), ctx), start(req(), ctx)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 201]);
  const [run, replay] = await Promise.all(results.map(r => r.json()));
  expect(replay).toEqual(run);
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  expect(run).toMatchObject({ campaignId: id, status: "queued", stage: "company_fit", model,
    companyPrompt: edited, companyHash: hash(edited), titlePrompt: pair.titlePrompt, titleHash: hash(pair.titlePrompt) });
  expect((await prompts.PATCH(edit({ titlePrompt: "Change" }), ctx)).status).toBe(409);
  expect((await prompts.POST(req(), ctx)).status).toBe(409);
  expect((await uploadIcp(upload(pdf("Other ICP"), "application/pdf"), ctx)).status).toBe(409);
  expect(await (await prompts.GET(req(), ctx)).json()).toEqual({
    drafts: { companyPrompt: edited, titlePrompt: pair.titlePrompt, model }, run,
  });
  const rows = await db.select().from(leads).where(eq(leads.campaignId, id)).orderBy(leads.sourceRecord);
  expect(rows.map(r => r.runId)).toEqual([run.id, null]);
});

it("accepts ICP after preprocessing and preserves drafts on provider or input errors", async () => {
  const { ctx } = await campaign();
  await uploadCsv(upload(csv, "text/csv"), ctx);
  expect((await prompts.POST(req(), ctx)).status).toBe(409);
  await uploadIcp(upload(pdf(segment), "application/pdf"), ctx);
  vi.stubEnv("LLM_API_KEY", "");
  expect((await prompts.POST(req(), ctx)).status).toBe(503);
  expect((await prompts.PATCH(edit(pair), ctx)).status).toBe(409);
  const complete = vi.fn<provider.ChatClient["complete"]>().mockResolvedValue(JSON.stringify(pair));
  const factory = mockClient(complete);
  await prompts.POST(req(), ctx);
  for (const value of ["not JSON", "{}", JSON.stringify({ ...pair, titlePrompt: " " })]) {
    complete.mockResolvedValueOnce(value);
    expect((await prompts.POST(req(), ctx)).status).toBe(502);
  }
  for (const invalid of [{}, { titlePrompt: " " }, { model: "override" }]) {
    expect((await prompts.PATCH(edit(invalid), ctx)).status).toBe(400);
  }
  factory.mockRestore();
  expect((await start(req(), ctx)).status).toBe(503);
  expect(await (await prompts.GET(req(), ctx)).json()).toEqual({ drafts: { ...pair, model }, run: null });
});

it("rejects late generation after an edit and invalidates drafts when the ICP changes", async () => {
  const { ctx } = await campaign();
  await uploadCsv(upload(csv, "text/csv"), ctx);
  await uploadIcp(upload(pdf(segment), "application/pdf"), ctx);
  const complete = vi.fn<provider.ChatClient["complete"]>().mockResolvedValue(JSON.stringify(pair));
  mockClient(complete);
  await prompts.POST(req(), ctx);
  let finish!: (s: string) => void;
  complete.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = prompts.POST(req(), ctx);
  await vi.waitFor(() => expect(finish).toBeDefined());
  await prompts.PATCH(edit({ titlePrompt: "Reviewed" }), ctx);
  finish(JSON.stringify(pair));
  expect((await pending).status).toBe(409);
  expect((await (await prompts.GET(req(), ctx)).json()).drafts.titlePrompt).toBe("Reviewed");
  await uploadIcp(upload(pdf("Different segment"), "application/pdf"), ctx);
  expect((await start(req(), ctx)).status).toBe(409);
  expect((await (await prompts.GET(req(), ctx)).json()).drafts.model).toBeNull();
});

it("rejects oversized, invalid and textless uploads", async () => {
  const { ctx } = await campaign();
  expect((await uploadIcp(upload(pdf(segment), "text/plain"), ctx)).status).toBe(415);
  expect((await uploadIcp(upload("invalid", "application/pdf"), ctx)).status).toBe(400);
  expect((await uploadIcp(upload(pdf(""), "application/pdf"), ctx)).status).toBe(422);
  expect((await uploadIcp(upload("a".repeat(maxPdfBytes + 1), "application/pdf"), ctx)).status).toBe(413);
});

it("sends the ICP as data, surfaces quota waits and validates the provider envelope", async () => {
  vi.stubEnv("GROQ_RPM", "1000000");
  vi.stubEnv("GROQ_TPM", "10000000");
  vi.stubEnv("LLM_API_KEY", "test");
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(pair) } }] }));
  vi.stubGlobal("fetch", request);
  const client = provider.createChatClient();
  expect(await generatePromptPair(client, segment)).toEqual(pair);
  expect(request).toHaveBeenCalledTimes(1);
  const sent = JSON.parse(String(request.mock.calls[0][1]?.body));
  expect(sent).toMatchObject({ model: client.model, temperature: 0, max_completion_tokens: 4096, response_format: {
    type: "json_schema", json_schema: { strict: true, schema: { required: ["companyPrompt", "titlePrompt"], additionalProperties: false } },
  } });
  expect(sent.messages[1]).toEqual({ role: "user", content: segment });
  request.mockResolvedValueOnce(Response.json({ choices: [] }));
  await expect(generatePromptPair(client, segment)).rejects.toMatchObject({ status: 502 });
  request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "60" } }));
  await expect(generatePromptPair(client, segment)).rejects.toMatchObject({ status: 429, retryAt: expect.any(Date) });
  await expect(generatePromptPair(client, segment)).rejects.toMatchObject({ status: 429, dispatched: false });
  expect(request).toHaveBeenCalledTimes(3);
});
