import { startRun } from "../../../../../lib/processing/runs";
import { campaignResponse, type CampaignContext } from "../workflow";

export async function POST(_: Request, context: CampaignContext) {
  return campaignResponse(context, async id => {
    const { run, created } = await startRun(id);
    return Response.json(run, { status: created ? 201 : 200 });
  });
}
