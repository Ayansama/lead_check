import { z } from "zod";
import { CampaignError } from "../../../../lib/db/campaign-lock";

export type CampaignContext = { params: Promise<{ id: string }> };

export async function campaignResponse(context: CampaignContext, handle: (id: string) => Promise<Response>) {
  const { id } = await context.params;
  if (!z.guid().safeParse(id).success) return Response.json({ error: "Campaign not found." }, { status: 404 });
  try {
    return await handle(id);
  } catch (error) {
    if (error instanceof CampaignError) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
