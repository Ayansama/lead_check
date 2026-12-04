CREATE TABLE "provider_quotas" (
	"provider" text PRIMARY KEY NOT NULL,
	"retry_at" timestamp with time zone,
	"streak" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "company_decision_model" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "title_decision_model" text;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "fallback_model" text;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "waiting_provider" text;