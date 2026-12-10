CREATE TABLE "Rover_ledgers" (
	"UserId" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"FirstName" varchar(255),
	"LastName" varchar(255),
	"Email" varchar(255) NOT NULL,
	"Gender" varchar(50),
	"Role" varchar(100) DEFAULT 'User' NOT NULL,
	"CreatedAt" timestamp DEFAULT now() NOT NULL,
	"UpdatedAt" timestamp DEFAULT now() NOT NULL,
	"Designation" varchar(255),
	"FullName" varchar(255),
	"isActive" boolean DEFAULT true NOT NULL,
	"SoftDelete" boolean DEFAULT false NOT NULL,
	CONSTRAINT "Rover_ledgers_Email_unique" UNIQUE("Email")
);
--> statement-breakpoint
CREATE TABLE "document_details" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"documentName" varchar(255) NOT NULL,
	"documentType" varchar(50),
	"documentCategory" varchar(50),
	"fileSize" bigint NOT NULL,
	"fileType" varchar(100) NOT NULL,
	"documentDate" timestamp NOT NULL,
	"softDelete" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL,
	"oneDriveItemId" varchar(255) NOT NULL,
	"oneDriveWebUrl" text,
	"oneDriveDownloadUrl" text,
	"originalFileName" varchar(255) NOT NULL,
	"uploadedBy" uuid
);
--> statement-breakpoint
CREATE TABLE "refresh_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" uuid NOT NULL,
	"tokenHash" varchar(255) NOT NULL,
	"deviceInfo" varchar(255),
	"ipAddress" varchar(100),
	"isRevoked" boolean DEFAULT false NOT NULL,
	"expiresAt" timestamp NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "refresh_tokens_tokenHash_unique" UNIQUE("tokenHash")
);
--> statement-breakpoint
CREATE TABLE "company_google_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"googleEmail" varchar(255) NOT NULL,
	"encryptedRefreshToken" text NOT NULL,
	"targetFolderId" varchar(255),
	"caEmail" varchar(255) NOT NULL,
	"isConnected" boolean DEFAULT true NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_ca_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"documentId" uuid NOT NULL,
	"oneDriveItemId" varchar(255),
	"oneDriveWebUrl" text,
	"folderPath" varchar(255),
	"googleDriveFileId" varchar(255),
	"googleDriveWebViewLink" text,
	"caEmail" varchar(255) NOT NULL,
	"sharedByUserId" uuid,
	"sharedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" varchar(150) NOT NULL,
	"value" text,
	"category" varchar(50) DEFAULT 'general' NOT NULL,
	"description" text,
	"isSecret" boolean DEFAULT false NOT NULL,
	"updatedBy" uuid,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "app_settings_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "document_details" ADD CONSTRAINT "document_details_uploadedBy_Rover_ledgers_UserId_fk" FOREIGN KEY ("uploadedBy") REFERENCES "public"."Rover_ledgers"("UserId") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_userId_Rover_ledgers_UserId_fk" FOREIGN KEY ("userId") REFERENCES "public"."Rover_ledgers"("UserId") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_ca_shares" ADD CONSTRAINT "document_ca_shares_documentId_document_details_id_fk" FOREIGN KEY ("documentId") REFERENCES "public"."document_details"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_document_details_uploaded_by" ON "document_details" USING btree ("uploadedBy");--> statement-breakpoint
CREATE INDEX "idx_document_details_soft_delete_uploaded_by" ON "document_details" USING btree ("softDelete","uploadedBy");--> statement-breakpoint
CREATE INDEX "idx_document_details_soft_delete_created_at" ON "document_details" USING btree ("softDelete","createdAt");--> statement-breakpoint
CREATE INDEX "idx_document_details_document_date" ON "document_details" USING btree ("documentDate");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_document_ca_shares_unique_doc" ON "document_ca_shares" USING btree ("documentId");--> statement-breakpoint
CREATE INDEX "idx_app_settings_category" ON "app_settings" USING btree ("category");