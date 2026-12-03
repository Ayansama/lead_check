import { z } from "zod";
import { getRun } from "../../../../../../lib/processing/runs";
import { campaignResponse } from "../../workflow";

export async function GET(_: Request, context: { params: Promise<{ id: string; runId: string }> }) {
  return campaignResponse(context, async id => {
    const { runId } = await context.params;
    const run = z.guid().safeParse(runId).success ? await getRun(id, runId) : null;
    return run ? Response.json(run) : Response.json({ error: "Run not found." }, { status: 404 });
  });
}
