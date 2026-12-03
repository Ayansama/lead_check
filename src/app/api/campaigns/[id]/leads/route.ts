import { and, count, eq, isNotNull, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { getCampaign } from "../../../../../lib/db/campaigns";
import { leads } from "../../../../../lib/db/schema";
import { campaignResponse, type CampaignContext } from "../workflow";

const fit = z.enum(["fit", "no_fit", "error"]).optional();
const query = z.strictObject({
  page: z.coerce.number().int().min(1).max(21474836).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  companyFit: fit, titleFit: fit, status: z.enum(["qualified", "dropped", "pending", "error"]).optional(),
});

export async function GET(request: Request, context: CampaignContext) {
  return campaignResponse(context, async id => {
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) return Response.json({ error: "Invalid lead filters or page." }, { status: 400 });
    if (!await getCampaign(id)) return Response.json({ error: "Campaign not found." }, { status: 404 });
    const { db } = await import("../../../../../lib/db/index");
    const { page, pageSize, companyFit, titleFit, status } = parsed.data;
    const statusFilters = {
      qualified: eq(leads.qualified, true), dropped: isNotNull(leads.dropReason),
      pending: and(isNull(leads.qualified), isNull(leads.dropReason)),
      error: or(eq(leads.companyFit, "error"), eq(leads.titleFit, "error")),
    };
    const where = and(eq(leads.campaignId, id), companyFit && eq(leads.companyFit, companyFit),
      titleFit && eq(leads.titleFit, titleFit), status && statusFilters[status]);
    const result = await db.transaction(async tx => {
      const [total] = await tx.select({ n: count() }).from(leads).where(where);
      const rows = await tx.select().from(leads).where(where).orderBy(leads.sourceRecord)
        .limit(pageSize).offset((page - 1) * pageSize);
      return { page, pageSize, total: total.n, leads: rows };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
    return Response.json(result);
  });
}
