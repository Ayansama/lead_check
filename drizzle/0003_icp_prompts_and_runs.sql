CREATE TABLE "processing_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"stage" text DEFAULT 'company_fit' NOT NULL,
	"company_prompt" text NOT NULL,
	"company_hash" text NOT NULL,
	"title_prompt" text NOT NULL,
	"title_hash" text NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processing_runs_campaign_id_unique" UNIQUE("campaign_id")
);
--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "icp_filename" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "icp_text" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "company_prompt" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "title_prompt" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "prompt_model" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "prompt_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD CONSTRAINT "processing_runs_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_run_id_processing_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."processing_runs"("id") ON DELETE no action ON UPDATE no action;