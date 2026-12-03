CREATE TYPE "public"."fit_result" AS ENUM('fit', 'no_fit', 'error');--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"source_record" integer NOT NULL,
	"raw" jsonb NOT NULL,
	"email_norm" text,
	"company_key" text,
	"title_key" text,
	"clean_first_name" text,
	"clean_company_name" text,
	"preprocessed" boolean DEFAULT false NOT NULL,
	"drop_reason" text,
	"company_fit" "fit_result",
	"title_fit" "fit_result",
	"post_check" text,
	"qualified" boolean,
	CONSTRAINT "leads_campaign_record" UNIQUE("campaign_id","source_record")
);
--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leads_preprocess_idx" ON "leads" USING btree ("campaign_id","preprocessed","source_record");--> statement-breakpoint
CREATE INDEX "leads_company_idx" ON "leads" USING btree ("campaign_id","company_fit","company_key");--> statement-breakpoint
CREATE INDEX "leads_title_idx" ON "leads" USING btree ("campaign_id","title_fit","title_key");--> statement-breakpoint
CREATE INDEX "leads_post_check_idx" ON "leads" USING btree ("campaign_id","post_check");--> statement-breakpoint
CREATE INDEX "leads_qualified_idx" ON "leads" USING btree ("campaign_id","qualified");