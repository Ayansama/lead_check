import { campaignProgress } from "../../../../../lib/db/metrics";
import { campaignResponse, type CampaignContext } from "../workflow";

export async function GET(_: Request, context: CampaignContext) {
  return campaignResponse(context, async (id) =>
    Response.json(await campaignProgress(id), {
      headers: { "Cache-Control": "no-store" },
    }),
  );
}
