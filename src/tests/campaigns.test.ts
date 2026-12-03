import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as collection from "../app/api/campaigns/route";
import * as detail from "../app/api/campaigns/[id]/route";
import { leads } from "../lib/db/schema";

const client = new PGlite();
const db = drizzle(client);
vi.mock("../lib/db/index", () => ({ db }));
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (name: string) => new Request("https://example.test/api/campaigns", {
  method: "POST", body: JSON.stringify({ name }),
});

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
}, 30000);
afterAll(() => client.close());

it("creates, lists, renames and archives a campaign while preserving its leads", async () => {
  const created = await collection.POST(request("  Market research  "));
  expect(created.status).toBe(201);
  const campaign = await created.json();
  expect(campaign).toMatchObject({ name: "Market research", status: "draft", archivedAt: null });
  const ctx = context(campaign.id);
  const req = request("Renamed");
  expect((await detail.PATCH(req, ctx)).status).toBe(200);
  const reloaded = await (await detail.GET(req, ctx)).json();
  expect(reloaded).toMatchObject({ id: campaign.id, name: "Renamed" });
  expect(await (await collection.GET()).json()).toContainEqual(reloaded);

  const row = { campaignId: campaign.id, sourceRecord: 1, raw: { Email: "a@acme.com" }, emailNorm: "a@acme.com" };
  await db.insert(leads).values([row, { ...row, sourceRecord: 2 }]);
  await expect(db.insert(leads).values(row)).rejects.toThrow();
  expect((await detail.DELETE(req, ctx)).status).toBe(204);
  expect(await (await collection.GET()).json()).not.toContainEqual(reloaded);
  expect((await detail.GET(req, ctx)).status).toBe(404);
  expect((await detail.PATCH(request("Revived"), ctx)).status).toBe(404);
  const saved = await db.select().from(leads);
  expect(saved).toHaveLength(2);
  for (const lead of saved) expect(lead).toMatchObject({
    campaignId: campaign.id, raw: row.raw, companyFit: null, titleFit: null,
    postCheck: null, dropReason: null, qualified: null, preprocessed: false,
  });
});

it("rejects invalid names, malformed JSON and missing campaigns", async () => {
  expect((await collection.POST(request("   "))).status).toBe(400);
  const badJson = new Request("https://example.test", { method: "POST", body: "{" });
  expect((await collection.POST(badJson)).status).toBe(400);
  for (const id of ["invalid-id", randomUUID()]) {
    expect((await detail.GET(request("name"), context(id))).status).toBe(404);
    expect((await detail.PATCH(request("name"), context(id))).status).toBe(404);
    expect((await detail.DELETE(request("name"), context(id))).status).toBe(404);
  }
});
