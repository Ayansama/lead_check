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
});

export const importErrors = pgTable("import_errors", {
  campaignId: uuid("campaign_id").notNull().references(() => campaigns.id),
  sourceRecord: integer("source_record").notNull(),
  diagnostic: text("diagnostic").notNull(),
}, t => [primaryKey({ columns: [t.campaignId, t.sourceRecord] })]);

export const fitResult = pgEnum("fit_result", ["fit", "no_fit", "error"]);

export const leads = pgTable("leads", {
  id: uuid("id").defaultRandom().primaryKey(),
  campaignId: uuid("campaign_id").notNull().references(() => campaigns.id),
  sourceRecord: integer("source_record").notNull(),
  raw: jsonb("raw").$type<Record<string, string>>().notNull(),
  emailNorm: text("email_norm"),
  companyKey: text("company_key"),
  titleKey: text("title_key"),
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
  index("leads_title_idx").on(t.campaignId, t.titleFit, t.titleKey),
  index("leads_post_check_idx").on(t.campaignId, t.postCheck),
  index("leads_qualified_idx").on(t.campaignId, t.qualified),
]);
