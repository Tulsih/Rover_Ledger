CREATE TABLE IF NOT EXISTS "app_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "key" varchar(150) NOT NULL UNIQUE,
  "value" text,
  "category" varchar(50) DEFAULT 'general' NOT NULL,
  "description" text,
  "isSecret" boolean DEFAULT false NOT NULL,
  "updatedBy" uuid,
  "createdAt" timestamp DEFAULT now() NOT NULL,
  "updatedAt" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_app_settings_category" ON "app_settings" ("category");

ALTER TABLE "document_details" ADD COLUMN IF NOT EXISTS "documentCategory" varchar(50);

ALTER TABLE "document_ca_shares"
  ADD COLUMN IF NOT EXISTS "oneDriveItemId" varchar(255),
  ADD COLUMN IF NOT EXISTS "oneDriveWebUrl" text,
  ADD COLUMN IF NOT EXISTS "folderPath" varchar(255);

ALTER TABLE "document_ca_shares" ALTER COLUMN "googleDriveFileId" DROP NOT NULL;
