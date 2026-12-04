import { boolean, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

export const campaigns = pgTable("campaigns", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  status: text("status").default("draft"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  importStatus: text("import_status").notNull().default("empty"),
  importFilename: text("import_filename"),
  importSha256: text("import_sha256"),
  importHeaders: jsonb("import_headers").$type<string[]>(),
  icpFilename: text("icp_filename"),
  icpText: text("icp_text"),
  companyPrompt: text("company_prompt"),
  titlePrompt: text("title_prompt"),
  promptModel: text("prompt_model"),
  promptRevision: integer("prompt_revision").notNull().default(0),
});

export const importErrors = pgTable("import_errors", {
  campaignId: uuid("campaign_id").notNull().references(() => campaigns.id),
  sourceRecord: integer("source_record").notNull(),
  diagnostic: text("diagnostic").notNull(),
}, t => [primaryKey({ columns: [t.campaignId, t.sourceRecord] })]);

export const fitResult = pgEnum("fit_result", ["fit", "no_fit", "error"]);
export const providerQuotas = pgTable("provider_quotas", {
  provider: text("provider").primaryKey(),
  retryAt: timestamp("retry_at", { withTimezone: true }),
  streak: integer("streak").default(0).notNull(),
});

export const processingRuns = pgTable("processing_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  campaignId: uuid("campaign_id").notNull().unique().references(() => campaigns.id),
  status: text("status").notNull().default("queued"),
  stage: text("stage").notNull().default("company_fit"),
  companyPrompt: text("company_prompt").notNull(),
  companyHash: text("company_hash").notNull(),
  titlePrompt: text("title_prompt").notNull(),
  titleHash: text("title_hash").notNull(),
  model: text("model").notNull(),
  fallbackModel: text("fallback_model"),
  retryAt: timestamp("retry_at", { withTimezone: true }),
  waitingProvider: text("waiting_provider"),
  leaseToken: uuid("lease_token"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  companyEvaluations: integer("company_evaluations").default(0).notNull(),
  companyAttempts: integer("company_attempts").default(0).notNull(),
  companyFitLeads: integer("company_fit_leads").default(0).notNull(),
  companyNoFitLeads: integer("company_no_fit_leads").default(0).notNull(),
  companyErrorLeads: integer("company_error_leads").default(0).notNull(),
  titleEvaluations: integer("title_evaluations").default(0).notNull(),
  titleAttempts: integer("title_attempts").default(0).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const leads = pgTable("leads", {
  id: uuid("id").defaultRandom().primaryKey(),
  runId: uuid("run_id").references(() => processingRuns.id),
  campaignId: uuid("campaign_id").notNull().references(() => campaigns.id),
  sourceRecord: integer("source_record").notNull(),
  raw: jsonb("raw").$type<Record<string, string>>().notNull(),
  emailNorm: text("email_norm"),
  companyKey: text("company_key"),
  companyEvidenceCount: integer("company_evidence_count"),
  companyError: text("company_error"),
  companyDecisionModel: text("company_decision_model"),
  titleDecisionModel: text("title_decision_model"),
  companyAttempts: integer("company_attempts"),
  titleKey: text("title_key"),
  titleError: text("title_error"),
  cleanFirstName: text("clean_first_name"),
  cleanCompanyName: text("clean_company_name"),
  preprocessed: boolean("preprocessed").notNull().default(false),
  dropReason: text("drop_reason"),
  companyFit: fitResult("company_fit"),
  titleFit: fitResult("title_fit"),
  postCheck: text("post_check"),
  qualified: boolean("qualified"),
}, t => [
  unique("leads_campaign_record").on(t.campaignId, t.sourceRecord),
  index("leads_preprocess_idx").on(t.campaignId, t.preprocessed, t.sourceRecord),
  index("leads_email_idx").on(t.campaignId, t.emailNorm),
  index("leads_company_idx").on(t.campaignId, t.companyFit, t.companyKey),
  index("leads_run_company_idx").on(t.runId, t.companyFit, t.companyKey),
  index("leads_title_idx").on(t.campaignId, t.titleFit, t.titleKey),
  index("leads_post_check_idx").on(t.campaignId, t.postCheck),
  index("leads_qualified_idx").on(t.campaignId, t.qualified),
]);
