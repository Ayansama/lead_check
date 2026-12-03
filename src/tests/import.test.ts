import { createHash, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { POST } from "../app/api/campaigns/[id]/import/route";
import { importCsv } from "../lib/csv/import";
import { campaigns, importErrors, leads } from "../lib/db/schema";
import { preprocess, preprocessChunk } from "../lib/processing/preprocess";

const client = new PGlite();
const db = drizzle(client);
vi.mock("../lib/db/index", () => ({ db }));
beforeAll(() => migrate(db, { migrationsFolder: "drizzle" }), 30000);
afterAll(() => client.close());

const headers = ["Email", "First Name", "Last Name", "Title", "Company Name", "Company Website", "Notes"];
const row = (email: string, note = "") => [email, "Ada", "Lee", "Researcher", '"Acme, Inc"', "acme.com", note].join(",");
const csv = [
  headers.join(","), row(" Ada@Acme.com ", '"One line, then\r\nanother ""quote"""'),
  "wrong,width", row("  "), row("missing-domain"), row("two@acme.com"),
  row("three@acme.com"), row("ada@acme.COM"), row("four@acme.com"), row("five@gmail.com"),
].join("\r\n");
const summary = {
  sourceRecords: 9, importedLeads: 8, importErrors: 1, survivors: 5,
  drops: { blank_email: 1, malformed_email: 1, duplicate_email: 1 },
};
const body = (text: string) => new Blob([text]).stream();
async function newCampaign() {
  const [campaign] = await db.insert(campaigns).values({ name: "CSV test" }).returning();
  return campaign.id;
}
const upload = (id: string, content: string, type = "text/csv") => POST(new Request("http://localhost/import", {
  method: "POST", headers: { "Content-Type": type, "X-Filename": "sample.csv" }, body: content,
}), { params: Promise.resolve({ id }) });
const savedRows = (id: string) => db.select().from(leads).where(eq(leads.campaignId, id)).orderBy(leads.sourceRecord);
const getCampaign = async (id: string) => (await db.select().from(campaigns).where(eq(campaigns.id, id)))[0];

it("keeps a browser upload's Unicode filename and accepts a legacy filename after invalid encoding", async () => {
  for (const [encoded, expected] of [[encodeURIComponent("企業.csv"), "企業.csv"], ["%zz", "legacy.csv"]]) {
    const id = await newCampaign();
    const response = await POST(new Request("http://localhost/import", {
      method: "POST", headers: { "Content-Type": "text/csv", "X-Filename-UTF8": encoded, "X-Filename": "legacy.csv" },
      body: csv,
    }), { params: Promise.resolve({ id }) });
    expect(response.status).toBe(200);
    expect((await getCampaign(id)).importFilename).toBe(expected);
  }
});

it("retains logical positions and raw values, resumes between chunks and replays the same bytes", async () => {
  const id = await newCampaign();
  await importCsv(id, "sample.csv", body(csv));
  expect(await getCampaign(id)).toMatchObject({
    importStatus: "imported", importFilename: "sample.csv", importHeaders: headers,
    importSha256: createHash("sha256").update(csv).digest("hex"),
  });
  const initial = await savedRows(id);
  expect(initial.map(r => r.sourceRecord)).toEqual([1, 3, 4, 5, 6, 7, 8, 9]);
  expect(initial[0].raw).toEqual({
    Email: " Ada@Acme.com ", "First Name": "Ada", "Last Name": "Lee", Title: "Researcher",
    "Company Name": "Acme, Inc", "Company Website": "acme.com", Notes: 'One line, then\r\nanother "quote"',
  });
  expect(await db.select().from(importErrors).where(eq(importErrors.campaignId, id))).toEqual([
    { campaignId: id, sourceRecord: 2, diagnostic: "Expected 7 columns, received 2." },
  ]);

  expect(await preprocessChunk(id, 3)).toBe(true);
  expect((await savedRows(id)).filter(r => r.preprocessed).map(r => r.sourceRecord)).toEqual([1, 3, 4]);
  expect(await preprocess(id)).toEqual(summary);
  const saved = await savedRows(id);
  expect(saved.map(r => r.dropReason)).toEqual([null, "blank_email", "malformed_email", null, null, "duplicate_email", null, null]);
  expect(saved.filter(r => !r.dropReason).map(r => r.id)).toEqual([0, 3, 4, 6, 7].map(i => initial[i].id));
  for (let i = 0; i < 2; i++) {
    const replay = await upload(id, csv);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(summary);
  }
  expect((await upload(id, csv + "\r\n" + row("new@acme.com"))).status).toBe(409);
  expect(await savedRows(id)).toEqual(saved);
  expect((await getCampaign(id)).importStatus).toBe("preprocessed");
});

it("rolls back a disconnected stream and accepts a full retry", async () => {
  const id = await newCampaign();
  const prefix = [headers.join(","), ...Array.from({ length: 300 }, (_, i) => row(`lead${i}@acme.com`))].join("\n") + "\n";
  let sent = false;
  const interrupted = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) throw new Error("connection lost");
      sent = true;
      controller.enqueue(new TextEncoder().encode(prefix));
    },
  });
  await expect(importCsv(id, "sample.csv", interrupted)).rejects.toThrow();
  expect(await savedRows(id)).toHaveLength(0);
  expect((await getCampaign(id)).importSha256).toBeNull();
  const result = await upload(id, prefix + row("lead0@acme.com"));
  expect(await result.json()).toMatchObject({ importedLeads: 301, survivors: 300, drops: { duplicate_email: 1 } });
});

it("rejects invalid headers and unreadable record boundaries without publishing a prefix", async () => {
  const id = await newCampaign();
  for (const invalid of ["", "First Name,Title", headers.concat("Email").join(","), headers.concat(" ").join(","),
    [headers.join(","), ...Array(260).fill(row("a@acme.com")), '"unclosed'].join("\n")]) {
    const response = await upload(id, invalid);
    expect(response.status).toBe(400);
    expect(await savedRows(id)).toHaveLength(0);
    expect((await getCampaign(id)).importStatus).toBe("empty");
  }
  const empty = await upload(id, "\uFEFF" + headers.join(","));
  expect(await empty.json()).toMatchObject({ sourceRecords: 0, importErrors: 0, survivors: 0 });
});

it("requires a CSV and an active campaign", async () => {
  const id = await newCampaign();
  expect((await upload(id, csv, "application/json")).status).toBe(415);
  await db.update(campaigns).set({ archivedAt: new Date() }).where(eq(campaigns.id, id));
  for (const missing of [id, randomUUID(), "invalid"]) expect((await upload(missing, csv)).status).toBe(404);
});

it("deduplicates within a chunk and keeps separate campaigns independent", async () => {
  const content = [headers.join(","), row("a@acme.com", "bad\0field"), row("a@acme.com"), row("A@ACME.COM")].join("\n");
  for (let i = 0; i < 2; i++) {
    const id = await newCampaign();
    const response = await upload(id, content);
    expect(await response.json()).toMatchObject({ sourceRecords: 3, importErrors: 1, survivors: 1, drops: { duplicate_email: 1 } });
    const saved = await savedRows(id);
    expect(saved.map(r => [r.sourceRecord, r.dropReason])).toEqual([[2, null], [3, "duplicate_email"]]);
  }
});
