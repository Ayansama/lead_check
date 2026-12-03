CREATE TABLE "import_errors" (
	"campaign_id" uuid NOT NULL,
	"source_record" integer NOT NULL,
	"diagnostic" text NOT NULL,
	CONSTRAINT "import_errors_campaign_id_source_record_pk" PRIMARY KEY("campaign_id","source_record")
);
--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "import_status" text DEFAULT 'empty' NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "import_filename" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "import_sha256" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "import_headers" jsonb;--> statement-breakpoint
ALTER TABLE "import_errors" ADD CONSTRAINT "import_errors_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leads_email_idx" ON "leads" USING btree ("campaign_id","email_norm");