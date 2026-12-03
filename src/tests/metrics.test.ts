import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { GET as progress } from "../app/api/campaigns/[id]/progress/route";
import { GET as download } from "../app/api/campaigns/[id]/export/route";
import { importCsv } from "../lib/csv/import";
import { preprocess } from "../lib/processing/preprocess";
import { campaigns, processingRuns } from "../lib/db/schema";

const pg = new PGlite();
const db = drizzle(pg);
vi.mock("../lib/db/index", () => ({ db }));
beforeAll(() => migrate(db, { migrationsFolder: "drizzle" }), 30000);
afterAll(() => pg.close());
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = new Request("http://localhost/api");

it("returns 404 for invalid, missing and archived campaigns", async () => {
  const [archived] = await db
    .insert(campaigns)
    .values({ name: "Archived", archivedAt: new Date() })
    .returning();
  for (const id of ["bad-id", crypto.randomUUID(), archived.id])
    expect((await progress(req, ctx(id))).status).toBe(404);
});

it("reports draft, queued and terminal counts for a list with zero survivors and exports only headers", async () => {
  const [c] = await db.insert(campaigns).values({ name: "Empty survivors" }).returning();
  const context = ctx(c.id);
  const read = async () => (await progress(req, context)).json();
  expect(await read()).toMatchObject({ run: null, counts: { sourceRecords: 0, survivors: 0, qualified: 0 } });
  const header = "Email,First Name,Last Name,Title,Company Name,Company Website\r\n";
  await importCsv(c.id, "empty.csv", new Blob([header + ",A,B,CTO,Acme,acme.com\r\n"]).stream());
  await preprocess(c.id);
  await db
    .insert(processingRuns)
    .values({
      campaignId: c.id,
      companyHash: "c",
      titleHash: "t",
      companyPrompt: "C",
      titlePrompt: "T",
      model: "test",
    });
  expect(await read()).toMatchObject({ run: { status: "queued" }, counts: { blankEmail: 1, survivors: 0 } });
  const { claimRun } = await import("../lib/processing/worker");
  const { processCompanyChunk } = await import("../lib/processing/company-fit");
  const { processTitleChunk } = await import("../lib/processing/title-fit");
  const { processPostFitChunk } = await import("../lib/processing/post-fit");
  const { finalizeChunk } = await import("../lib/processing/finalize");
  for (const handler of [processCompanyChunk, processTitleChunk, processPostFitChunk, finalizeChunk]) {
    const lease = await claimRun();
    expect(lease).toBeTruthy();
    while (await handler(lease!)) {
      /* drain the stage */
    }
  }
  expect(await read()).toMatchObject({
    status: "completed",
    run: { companyEvaluations: 0, titleEvaluations: 0, companyAttempts: 0, titleAttempts: 0 },
    counts: {
      sourceRecords: 1,
      imported: 1,
      blankEmail: 1,
      companyFit: 0,
      titleFit: 0,
      finalized: 1,
      qualified: 0,
    },
  });
  expect(await (await download(req, context)).text()).toBe(header);
});
