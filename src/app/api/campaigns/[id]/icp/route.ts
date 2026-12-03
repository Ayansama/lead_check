import { uploadFilename } from "../../filename";
import { readIcpPdf } from "../../../../../lib/pdf/extract";
import { saveIcp } from "../../../../../lib/processing/runs";
import { campaignResponse, type CampaignContext } from "../workflow";

export async function POST(request: Request, context: CampaignContext) {
  return campaignResponse(context, async id => {
    const text = await readIcpPdf(request);
    return Response.json(await saveIcp(id, uploadFilename(request, "icp.pdf"), text));
  });
}
