import { and, count, eq, isNull, sql, type SQL } from "drizzle-orm";
import { CampaignError } from "./campaign-lock";
import { campaigns, importErrors, leads, processingRuns as runs } from "./schema";

const tally = (condition: SQL) => sql<number>`count(*) filter (where ${condition})`.mapWith(Number);

export async function campaignProgress(id: string) {
  const { db } = await import("./index");
  return db.transaction(
    async (tx) => {
      const [campaign] = await tx
        .select({ status: campaigns.status, importStatus: campaigns.importStatus })
        .from(campaigns)
        .where(and(eq(campaigns.id, id), isNull(campaigns.archivedAt)));
      if (!campaign) throw new CampaignError("Campaign not found.", 404);

      const [run] = await tx
        .select({
          stage: runs.stage,
          retryAt: runs.retryAt, waitingProvider: runs.waitingProvider,
          status: runs.status,
          companyEvaluations: runs.companyEvaluations,
          companyAttempts: runs.companyAttempts,
          titleEvaluations: runs.titleEvaluations,
          titleAttempts: runs.titleAttempts,
        })
        .from(runs)
        .where(eq(runs.campaignId, id));
      const [errors] = await tx
        .select({ total: count() })
        .from(importErrors)
        .where(eq(importErrors.campaignId, id));
      const [counts] = await tx
        .select({
          imported: count(),
          preprocessed: tally(eq(leads.preprocessed, true)),
          blankEmail: tally(eq(leads.dropReason, "blank_email")),
          malformedEmail: tally(eq(leads.dropReason, "malformed_email")),
          duplicateEmail: tally(eq(leads.dropReason, "duplicate_email")),
          companyFit: tally(eq(leads.companyFit, "fit")),
          companyNoFit: tally(eq(leads.companyFit, "no_fit")),
          companyError: tally(eq(leads.companyFit, "error")),
          titleFit: tally(eq(leads.titleFit, "fit")),
          titleNoFit: tally(eq(leads.titleFit, "no_fit")),
          titleError: tally(eq(leads.titleFit, "error")),
          personalEmail: tally(eq(leads.postCheck, "personal_email")),
          domainMismatch: tally(eq(leads.postCheck, "domain_mismatch")),
          unverifiedDomain: tally(eq(leads.postCheck, "unverified_domain")),
          postPass: tally(eq(leads.postCheck, "pass")),
          finalized: tally(sql`${leads.qualified} is not null`),
          qualified: tally(eq(leads.qualified, true)),
        })
        .from(leads)
        .where(eq(leads.campaignId, id));
      return {
        ...campaign,
        run: run ?? null,
        counts: {
          ...counts,
          sourceRecords: counts.imported + errors.total,
          importErrors: errors.total,
          survivors: counts.preprocessed - counts.blankEmail - counts.malformedEmail - counts.duplicateEmail,
        },
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export type CampaignProgress = Awaited<ReturnType<typeof campaignProgress>>;
