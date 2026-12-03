import { createCampaign, listCampaigns } from "../../../lib/db/campaigns";
import { invalidName, readName } from "./input";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await listCampaigns());
}

export async function POST(request: Request) {
  const name = await readName(request);
  if (!name) return invalidName();
  return Response.json(await createCampaign(name), { status: 201 });
}
