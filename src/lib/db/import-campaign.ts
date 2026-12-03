import { and, eq, isNull } from "drizzle-orm";
import { campaigns } from "./schema";
import type { db } from "./index";

export type ImportTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class ImportError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function lockImportCampaign(tx: ImportTransaction, id: string) {
  const [campaign] = await tx.select().from(campaigns)
    .where(and(eq(campaigns.id, id), isNull(campaigns.archivedAt))).for("update");
  if (!campaign) throw new ImportError("Campaign not found.", 404);
  return campaign;
}
