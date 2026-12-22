ALTER TABLE "document_type" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "document_type" ADD COLUMN "tags" text[] DEFAULT '{}' NOT NULL;