import { uploadFilename } from "../../filename";
import { z } from "zod";
import { importCsv } from "../../../../../lib/csv/import";
import { CampaignError } from "../../../../../lib/db/campaign-lock";
import { preprocess } from "../../../../../lib/processing/preprocess";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return Response.json({ error: "Campaign not found." }, { status: 404 });
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "text/csv") {
    return Response.json({ error: "Send the CSV file as text/csv." }, { status: 415 });
  }
  if (!request.body) return Response.json({ error: "The CSV body is empty." }, { status: 400 });

  try {
    await importCsv(id, uploadFilename(request, "leads.csv"), request.body);
    return Response.json(await preprocess(id));
  } catch (error) {
    if (error instanceof CampaignError) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
