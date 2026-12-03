import { and, eq, isNull } from "drizzle-orm";
import { campaigns } from "./schema";
import type { db } from "./index";

export type CampaignTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class CampaignError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function lockActiveCampaign(tx: CampaignTransaction, id: string) {
  const [campaign] = await tx.select().from(campaigns)
    .where(and(eq(campaigns.id, id), isNull(campaigns.archivedAt))).for("update");
  if (!campaign) throw new CampaignError("Campaign not found.", 404);
  return campaign;
}
