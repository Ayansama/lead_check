import { promptEdit } from "../../../../../lib/llm/prompts";
import { editDrafts, generateDrafts, readPrompts } from "../../../../../lib/processing/runs";
import { campaignResponse, type CampaignContext } from "../workflow";

export async function GET(_: Request, context: CampaignContext) {
  return campaignResponse(context, async id => Response.json(await readPrompts(id)));
}

export async function POST(_: Request, context: CampaignContext) {
  return campaignResponse(context, async id => Response.json(await generateDrafts(id)));
}

export async function PATCH(request: Request, context: CampaignContext) {
  return campaignResponse(context, async id => {
    const parsed = promptEdit.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: "Provide nonblank companyPrompt or titlePrompt text." }, { status: 400 });
    return Response.json(await editDrafts(id, parsed.data));
  });
}
