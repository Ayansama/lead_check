import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { CampaignError, lockActiveCampaign, type CampaignTransaction } from "../db/campaign-lock";
import { campaigns, leads, processingRuns } from "../db/schema";
import { createChatClient } from "../llm/client";
import { configuredFallback } from "../llm/quota";
import { generatePromptPair, type PromptPair } from "../llm/prompts";
import { wakeQualificationWorker } from "./worker-schedule";

type Campaign = typeof campaigns.$inferSelect;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
let database: Promise<typeof import("../db/index")> | undefined;
function loadDatabase() {
  return database ??= import("../db/index");
}

async function findRun(tx: CampaignTransaction, id: string) {
  const [run] = await tx.select(runFields).from(processingRuns).where(eq(processingRuns.campaignId, id));
  return run ?? null;
}

const runFields = {
  fallbackModel: processingRuns.fallbackModel, retryAt: processingRuns.retryAt, waitingProvider: processingRuns.waitingProvider,
  id: processingRuns.id, campaignId: processingRuns.campaignId, createdAt: processingRuns.createdAt,
  status: processingRuns.status, stage: processingRuns.stage, model: processingRuns.model,
  companyPrompt: processingRuns.companyPrompt, companyHash: processingRuns.companyHash,
  titlePrompt: processingRuns.titlePrompt, titleHash: processingRuns.titleHash,
  companyEvaluations: processingRuns.companyEvaluations, companyAttempts: processingRuns.companyAttempts,
  companyFitLeads: processingRuns.companyFitLeads, companyNoFitLeads: processingRuns.companyNoFitLeads,
  companyErrorLeads: processingRuns.companyErrorLeads,
  titleEvaluations: processingRuns.titleEvaluations, titleAttempts: processingRuns.titleAttempts,
};

export async function getRun(campaignId: string, runId: string) {
  const { db } = await loadDatabase();
  const [run] = await db.select(runFields).from(processingRuns)
    .innerJoin(campaigns, eq(processingRuns.campaignId, campaigns.id))
    .where(and(eq(campaigns.id, campaignId), eq(processingRuns.id, runId), isNull(campaigns.archivedAt)));
  return run;
}

async function withEditableCampaign<T>(id: string, work: (tx: CampaignTransaction, campaign: Campaign) => Promise<T>) {
  const { db } = await loadDatabase();
  return db.transaction(async tx => {
    const campaign = await lockActiveCampaign(tx, id);
    if (await findRun(tx, id)) throw new CampaignError("This run has already frozen its prompts.", 409);
    return work(tx, campaign);
  });
}

export async function saveIcp(id: string, filename: string, text: string) {
  return withEditableCampaign(id, async (tx, campaign) => {
    const changed = campaign.icpText !== text;
    await tx.update(campaigns).set({
      icpFilename: filename, icpText: text,
      ...(changed && { companyPrompt: null, titlePrompt: null, promptModel: null, promptRevision: campaign.promptRevision + 1 }),
    }).where(eq(campaigns.id, id));
    return { filename, characters: text.length };
  });
}

function drafts(campaign: Campaign) {
  return { companyPrompt: campaign.companyPrompt, titlePrompt: campaign.titlePrompt, model: campaign.promptModel };
}

export async function readPrompts(id: string) {
  const { db } = await loadDatabase();
  return db.transaction(async tx => {
    const campaign = await lockActiveCampaign(tx, id);
    return { drafts: drafts(campaign), run: await findRun(tx, id) };
  });
}

export async function generateDrafts(id: string) {
  const source = await withEditableCampaign(id, async (_, campaign) => {
    if (campaign.importStatus !== "preprocessed") throw new CampaignError("Finish CSV preprocessing first.", 409);
    if (!campaign.icpText) throw new CampaignError("Upload an ICP PDF first.", 409);
    return { text: campaign.icpText, revision: campaign.promptRevision };
  });
  // The provider call holds no database lock. A newer ICP or edit wins.
  const client = createChatClient(process.env.PROMPT_LLM_MODEL?.trim() || "openai/gpt-oss-120b");
  const pair = await generatePromptPair(client, source.text);
  return withEditableCampaign(id, async (tx, campaign) => {
    if (campaign.promptRevision !== source.revision) throw new CampaignError("The ICP or prompts changed during generation. Reload and retry.", 409);
    await tx.update(campaigns).set({
      ...pair, promptModel: client.model, promptRevision: source.revision + 1,
    }).where(eq(campaigns.id, id));
    return { ...pair, model: client.model };
  });
}

export async function editDrafts(id: string, edit: Partial<PromptPair>) {
  return withEditableCampaign(id, async (tx, campaign) => {
    if (!campaign.promptModel) throw new CampaignError("Generate both prompts before editing.", 409);
    await tx.update(campaigns).set({ ...edit, promptRevision: campaign.promptRevision + 1 }).where(eq(campaigns.id, id));
    return { ...drafts(campaign), ...edit };
  });
}

export async function startRun(id: string) {
  const { db } = await loadDatabase();
  const result = await db.transaction(async tx => {
    const campaign = await lockActiveCampaign(tx, id);
    const existing = await findRun(tx, id);
    if (existing) return { run: existing, created: false };
    const { companyPrompt, titlePrompt, promptModel } = campaign;
    if (campaign.importStatus !== "preprocessed" || !companyPrompt || !titlePrompt || !promptModel) {
      throw new CampaignError("Finish preprocessing and generate both prompts before starting.", 409);
    }
    const scoringModel = createChatClient().model; // Check server credentials before queuing the first run.
    const [run] = await tx.insert(processingRuns).values({
      campaignId: id, companyPrompt, titlePrompt, model: scoringModel, fallbackModel: configuredFallback(),
      companyHash: sha256(companyPrompt), titleHash: sha256(titlePrompt),
    }).returning(runFields);
    await tx.update(leads).set({ runId: run.id }).where(and(eq(leads.campaignId, id), isNull(leads.dropReason)));
    await tx.update(campaigns).set({ status: "queued" }).where(eq(campaigns.id, id));
    return { run, created: true };
  });
  if (result.created) wakeQualificationWorker();
  return result;
}
