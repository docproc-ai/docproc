ALTER TABLE "document" ADD COLUMN "processing_run_id" uuid;--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "processing_started_at" timestamp with time zone;