import { and, desc, eq, isNull } from "drizzle-orm";
import { campaigns } from "./schema";

// Load the pool on first request so building the routes needs no database credentials.
const active = isNull(campaigns.archivedAt);
const activeId = (id: string) => and(active, eq(campaigns.id, id));

// Keep long ICP text and prompt drafts out of campaign list responses.
const metadata = {
  id: campaigns.id, name: campaigns.name, status: campaigns.status,
  createdAt: campaigns.createdAt, archivedAt: campaigns.archivedAt,
  importStatus: campaigns.importStatus, importFilename: campaigns.importFilename,
  importSha256: campaigns.importSha256, importHeaders: campaigns.importHeaders,
  icpFilename: campaigns.icpFilename,
};

export async function listCampaigns() {
  const { db } = await import("./index");
  return db.select(metadata).from(campaigns).where(active).orderBy(desc(campaigns.createdAt), campaigns.id);
}

export async function createCampaign(name: string) {
  const { db } = await import("./index");
  const [row] = await db.insert(campaigns).values({ name }).returning(metadata);
  return row;
}

export async function getCampaign(id: string) {
  const { db } = await import("./index");
  const [row] = await db.select(metadata).from(campaigns).where(activeId(id));
  return row;
}

export async function renameCampaign(id: string, name: string) {
  const { db } = await import("./index");
  const [row] = await db.update(campaigns).set({ name }).where(activeId(id)).returning(metadata);
  return row;
}

export async function archiveCampaign(id: string) {
  const { db } = await import("./index");
  const rows = await db.update(campaigns).set({ archivedAt: new Date() }).where(activeId(id)).returning({ id: campaigns.id });
  return rows.length === 1;
}
