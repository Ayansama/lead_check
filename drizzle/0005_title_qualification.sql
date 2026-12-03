ALTER TABLE "leads" ADD COLUMN "title_error" text;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "title_evaluations" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_runs" ADD COLUMN "title_attempts" integer DEFAULT 0 NOT NULL;