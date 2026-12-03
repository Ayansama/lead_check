import { getCampaign } from "../../../../../lib/db/campaigns";
import { exportQualified } from "../../../../../lib/export/csv";
import { campaignResponse, type CampaignContext } from "../workflow";

export async function GET(_: Request, context: CampaignContext) {
  return campaignResponse(context, async id => {
    const campaign = await getCampaign(id);
    if (!campaign) return Response.json({ error: "Campaign not found." }, { status: 404 });
    if (!campaign.importHeaders || !["completed", "completed_with_errors"].includes(campaign.status ?? "")) {
      return Response.json({ error: "Finish qualification before exporting." }, { status: 409 });
    }
    return new Response(await exportQualified(id, campaign.importHeaders), { headers: {
      "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="qualified.csv"',
    } });
  });
}
