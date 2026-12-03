ALTER TABLE "leads" ADD COLUMN "company_evidence_count" integer;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "company_error" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "company_attempts" integer;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "lease_token" uuid;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "lease_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "company_evaluations" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "company_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "company_fit_leads" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "company_no_fit_leads" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "company_error_leads" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "leads_run_company_idx" ON "leads" USING btree ("run_id","company_fit","company_key");