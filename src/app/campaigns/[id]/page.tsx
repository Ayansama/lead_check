import { notFound } from "next/navigation";
import { z } from "zod";
import { getCampaign } from "@/lib/db/campaigns";
import { campaignProgress } from "@/lib/db/metrics";
import { readPrompts } from "@/lib/processing/runs";
import { CampaignDetail } from "@/components/campaign-detail";

export const dynamic = "force-dynamic";

export default async function CampaignPage({ params }: PageProps<"/campaigns/[id]">) {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) notFound();
  const campaign = await getCampaign(id);
  if (!campaign) notFound();
  const [progress, { drafts, run }] = await Promise.all([campaignProgress(id), readPrompts(id)]);
  return (
    <CampaignDetail
      key={JSON.stringify([id, campaign.importStatus, campaign.icpFilename, drafts.companyPrompt, run?.id])}
      campaign={campaign}
      initial={progress}
      drafts={drafts}
      snapshot={run}
    />
  );
}
