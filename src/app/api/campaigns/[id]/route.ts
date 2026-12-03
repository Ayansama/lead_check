import { z } from "zod";
import { archiveCampaign, getCampaign, renameCampaign } from "../../../../lib/db/campaigns";
import { invalidName, readName } from "../input";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const idSchema = z.guid();
const notFound = () => Response.json({ error: "Campaign not found." }, { status: 404 });

export async function GET(_: Request, { params }: Context) {
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return notFound();
  const campaign = await getCampaign(id);
  return campaign ? Response.json(campaign) : notFound();
}

export async function PATCH(request: Request, { params }: Context) {
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return notFound();
  const name = await readName(request);
  if (!name) return invalidName();
  const campaign = await renameCampaign(id, name);
  return campaign ? Response.json(campaign) : notFound();
}

export async function DELETE(_: Request, { params }: Context) {
  const { id } = await params;
  if (!idSchema.safeParse(id).success || !(await archiveCampaign(id))) return notFound();
  return new Response(null, { status: 204 });
}
