const path = require("path");
const documentRepository = require("../repositories/document.repository");
const documentCaShareRepository = require("../repositories/documentCaShare.repository");
// const googleConfigRepository = require("../repositories/googleConfig.repository"); // Commented out after OneDrive migration
const onedriveService = require("./onedrive.service");
const onedriveAdminService = require("./onedriveAdmin.service");
// const googledriveService = require("./googledrive.service"); // Commented out after OneDrive migration
const {
  Role,
  DocumentCategory,
  normalizeDocumentCategory,
} = require("../enums");
const {
  UUID_REGEX,
  parseDocumentType,
  parseOptionalDocumentCategory,
  parseDocumentDate,
  assertValidDocumentUuid,
} = require("../utils/documentValidation.util");
const { streamToBuffer } = require("../utils/stream.util");
const logger = require("../utils/logger.util");

/**
 * Document Service
 * Orchestrates business logic, validations, Microsoft OneDrive interactions, and database persistence.
 */
class DocumentService {
  /**
   * Helper to validate and normalize documentType ('Income', 'Expense', or 'Combined')
   * Null, undefined, empty, or unlisted values are strictly rejected with 400 Bad Request.
   */
  _parseDocumentType(type) {
    return parseDocumentType(type);
  }

  async uploadDocument({
    file,
    documentName,
    documentType,
    documentCategory,
    documentDate,
    user,
  }) {
    // 1. Validation: File presence
    if (!file || !file.buffer) {
      const err = new Error(
        "No file provided. Please attach a document or image file.",
      );
      err.statusCode = 400;
      throw err;
    }
    // 2. Validation: documentName
    if (
      !documentName ||
      typeof documentName !== "string" ||
      !documentName.trim()
    ) {
      const err = new Error("Document name is required.");
      err.statusCode = 400;
      throw err;
    }
    // 3. Validation & normalization: documentType & optional documentCategory
    const finalDocumentType = this._parseDocumentType(documentType);
    const finalDocumentCategory = parseOptionalDocumentCategory(documentCategory);

    // 4. Validation: Date of document
    const parsedDate = parseDocumentDate(documentDate);

    // 5. Generate collision-resistant unique filename for OneDrive storage
    const timestampPrefix = Date.now();
    const sanitizedOriginalName = (file.originalname || "document.bin").replace(
      /\s+/g,
      "_",
    );
    const oneDriveTargetFileName = `${timestampPrefix}_${sanitizedOriginalName}`;

    logger.info(
      `📤 Uploading '${file.originalname}' (${file.size} bytes) to Microsoft OneDrive folder...`
    );

    // 7. Upload to Microsoft OneDrive
    const onedriveResult = await onedriveService.uploadFileToOneDrive({
      fileName: oneDriveTargetFileName,
      buffer: file.buffer,
      mimeType: file.mimetype,
    });

    logger.info(
      `✅ File uploaded to OneDrive with item ID: ${onedriveResult.id}`
    );

    // 8. Persist metadata to PostgreSQL document_details table
    const documentRecord = await documentRepository.createDocument({
      documentName: documentName.trim(),
      documentType: finalDocumentType,
      documentCategory: finalDocumentCategory,
      fileSize: file.size,
      fileType: file.mimetype || "application/octet-stream",
      documentDate: parsedDate,
      oneDriveItemId: onedriveResult.id,
      oneDriveWebUrl: onedriveResult.webUrl,
      oneDriveDownloadUrl: onedriveResult.downloadUrl,
      originalFileName: file.originalname,
      uploadedBy: user?.UserId || null,
    });

    return documentRecord;
  }
  async getAllDocuments(options = {}) {
    return documentRepository.getAllActiveDocuments(options);
  }
  async getDocumentCounts(userId) {
    return documentRepository.getDocumentCounts({ uploadedBy: userId });
  }
  async filterDocuments(query = {}) {
    return documentRepository.findWithFilters(query);
  }
  async getDocumentById(id, userId = null, userRole = null) {
    const doc = await documentRepository.findById(id);
    if (!doc) {
      const err = new Error(`Document with ID '${id}' not found.`);
      err.statusCode = 404;
      throw err;
    }

    // If user is Admin, they have full access to view any active document
    // If user is regular User, ensure they can only view documents they uploaded
    if (userRole !== Role.ADMIN && userId && doc.uploadedBy && doc.uploadedBy !== userId) {
      const err = new Error(
        "Access denied. You do not have permission to view this document.",
      );
      err.statusCode = 403;
      throw err;
    }

    return doc;
  }
  async getDocumentFileStream(id, userId = null, userRole = null) {
    const doc = await this.getDocumentById(id, userId, userRole);

    try {
      const { stream, contentType, contentLength } =
        await onedriveService.getFileStreamFromOneDrive(doc.oneDriveItemId);

      return {
        stream,
        doc,
        contentType: contentType || doc.fileType,
        contentLength: contentLength || doc.fileSize,
      };
    } catch (error) {
      if (error.statusCode) throw error;
      logger.error(
        `Failed to fetch file stream from OneDrive for document ${id}: ${error.message}`
      );
      const err = new Error(
        "Unable to retrieve file content from Microsoft OneDrive.",
      );
      err.statusCode = 502;
      throw err;
    }
  }

  /**
   * Soft delete a document and remove its physical file from Microsoft OneDrive
   * @param {string} id - Document UUID
   * @param {string|null} userId - Optional authenticated user ID to verify ownership
   * @param {string|null} userRole - Optional role (Admin can delete any document)
   * @returns {Promise<object>} Soft-deleted document record
   */
  async softDeleteDocument(id, userId = null, userRole = null) {
    // 1. Fetch document to verify existence and user ownership (Admin bypasses ownership restriction)
    const doc = await this.getDocumentById(id, userId, userRole);

    // 2. Permanently remove physical file from Microsoft OneDrive
    if (doc.oneDriveItemId) {
      try {
        await onedriveService.deleteFileFromOneDrive(doc.oneDriveItemId);
        logger.info(
          `🗑️ Deleted file from OneDrive: ${doc.oneDriveItemId} (${doc.originalFileName || doc.documentName})`
        );
      } catch (oneDriveErr) {
        logger.warn(
          `[OneDrive Warning]: Could not delete file ${doc.oneDriveItemId}: ${oneDriveErr.message}`
        );
      }
    }

    // 3. Mark document as soft-deleted in database
    const deleted = await documentRepository.softDelete(id);
    if (!deleted) {
      const err = new Error(
        `Document with ID '${id}' not found or already deleted.`,
      );
      err.statusCode = 404;
      throw err;
    }
    return deleted;
  }

  /**
   * Bulk soft delete documents by array of IDs.
   * If an ID exists in DB and softDelete is false, updates softDelete to true.
   *
   * @param {string[]} inputIds - Array of document UUIDs
   * @param {string|null} userId - Optional authenticated user ID to verify ownership
   * @param {string|null} userRole - Optional authenticated user role
   * @returns {Promise<object>} Summary of bulk soft deletion
   */
  async bulkSoftDeleteDocuments(inputIds, userId = null, userRole = null) {
    if (!inputIds || !Array.isArray(inputIds) || inputIds.length === 0) {
      const err = new Error(
        'Please provide a non-empty array of document IDs to delete (e.g. { "ids": ["id1", "id2"] }).',
      );
      err.statusCode = 400;
      throw err;
    }

    // Clean, trim, and deduplicate IDs
    const cleanedIds = [
      ...new Set(
        inputIds
          .map((id) => (typeof id === "string" ? id.trim() : ""))
          .filter((id) => Boolean(id)),
      ),
    ];

    if (cleanedIds.length === 0) {
      const err = new Error("No valid document IDs provided in array.");
      err.statusCode = 400;
      throw err;
    }

    // Separate valid UUIDs to prevent database syntax errors
    const validUuidIds = [];
    for (const id of cleanedIds) {
      if (UUID_REGEX.test(id)) {
        validUuidIds.push(id);
      }
    }

    let updatedDocuments = [];
    if (validUuidIds.length > 0) {
      // If user is Admin, allow deleting across any document by passing null as owner filter
      const targetOwnerId = userRole === Role.ADMIN ? null : userId;
      updatedDocuments = await documentRepository.bulkSoftDelete(
        validUuidIds,
        targetOwnerId,
      );

      // Permanently remove physical files from Microsoft OneDrive for successfully soft-deleted documents
      if (updatedDocuments.length > 0) {
        await Promise.allSettled(
          updatedDocuments.map(async (doc) => {
            console.log("DOCUMENT DATA===", doc);

            if (doc.oneDriveItemId) {
              try {
                await onedriveService.deleteFileFromOneDrive(
                  doc.oneDriveItemId,
                );
                logger.info(
                  `🗑️ Deleted OneDrive file in bulk: ${doc.oneDriveItemId}`
                );
              } catch (err) {
                logger.warn(
                  `[OneDrive Warning]: Could not delete OneDrive item ${doc.oneDriveItemId}: ${err.message}`
                );
              }
            }
          }),
        );
      }
    }

    const deletedIds = updatedDocuments.map((doc) => doc.id);
    const deletedIdSet = new Set(deletedIds);

    // Any ID that was requested but not returned in updated records was either:
    // 1) Not in DB, 2) Already soft-deleted (softDelete = true), or 3) Invalid UUID format
    const notFoundOrAlreadyDeleted = cleanedIds.filter(
      (id) => !deletedIdSet.has(id),
    );

    return {
      totalRequested: cleanedIds.length,
      deletedCount: deletedIds.length,
      deletedIds,
      notFoundOrAlreadyDeleted,
      documents: updatedDocuments,
    };
  }

  /**
   * Share an individual document with the CA via Admin's Microsoft OneDrive
   *
   * 1. Validates document exists and requesting user has access
   * 2. Checks if document is already shared with CA (idempotent)
   * 3. Validates documentCategory ('RTH_invoice' | 'TRS_invoice')
   * 4. Obtains valid delegated Microsoft Graph access token for Admin OneDrive
   * 5. Resolves destination folder (RTH_invoices or TRS_YYYY/MMM_YYYY using doc.documentDate)
   * 6. Shares main folder (RTH_invoices or TRS_YYYY) with CA (Read-only, requireSignIn=true)
   * 7. Streams file from primary OneDrive & uploads to Admin OneDrive destination folder
   * 8. Records share event in document_ca_shares
   */
  async shareDocumentWithCa(documentId, userId = null, userRole = null, options = {}) {
    assertValidDocumentUuid(documentId);

    // 1. Fetch document and verify access
    const doc = await this.getDocumentById(documentId, userId, userRole);

    // 2. Check if already shared with CA (Idempotent return)
    const existingShare = await documentCaShareRepository.findByDocumentId(documentId);
    if (existingShare) {
      return {
        alreadyShared: true,
        message: "This document has already been shared with the CA.",
        share: existingShare,
        document: {
          ...doc,
          isSharedWithCa: true,
          sharedWithCaAt: existingShare.sharedAt,
          caOneDriveItemId: existingShare.oneDriveItemId,
          caOneDriveWebUrl: existingShare.oneDriveWebUrl,
          caFolderPath: existingShare.folderPath,
          googleDriveFileId: existingShare.googleDriveFileId,
          googleDriveViewUrl: existingShare.googleDriveWebViewLink,
        },
      };
    }

    // 3. Resolve & validate documentCategory (RTH vs TRS)
    const rawCategory = options.documentCategory || doc.documentCategory;
    const resolvedCategory = normalizeDocumentCategory(rawCategory);
    if (!resolvedCategory) {
      const err = new Error(
        `Document category is required for CA OneDrive routing. Provide '${DocumentCategory.RTH}' (or 'RTH') or '${DocumentCategory.TRS}' (or 'TRS').`
      );
      err.statusCode = 400;
      throw err;
    }

    // 4. Obtain valid delegated Microsoft Graph access token for Admin OneDrive
    const accessToken = await onedriveAdminService.getValidAccessToken();
    const connectionStatus = await onedriveAdminService.getConnectionStatus();

    // 5. Resolve destination folder based on documentCategory and doc.documentDate (NOT upload date)
    const folderInfo =
      resolvedCategory === DocumentCategory.RTH
        ? await onedriveAdminService.ensureRthFolder(accessToken)
        : await onedriveAdminService.ensureTrsFolderHierarchy(accessToken, doc.documentDate);

    // 6. Ensure main folder (RTH_invoices or TRS_YYYY) is shared with CA (Read-only)
    const shareResult = await onedriveAdminService.ensureFolderSharedWithCa({
      accessToken,
      folderId: folderInfo.shareFolderId,
      folderPath: folderInfo.shareFolderPath,
      caEmail: connectionStatus.caEmail,
    });

    // 7. Fetch file stream from primary OneDrive storage
    const { stream, contentType } = await this.getDocumentFileStream(documentId, userId, userRole);
    const fileBuffer = await streamToBuffer(stream);

    // 8. Sanitize and prepare file name
    let targetFileName = doc.originalFileName || `${doc.documentName || 'invoice'}.pdf`;
    if (
      !targetFileName.toLowerCase().endsWith('.pdf') &&
      (contentType === 'application/pdf' || (doc.fileType && doc.fileType.includes('pdf')))
    ) {
      targetFileName = `${targetFileName}.pdf`;
    }

    // 9. Upload invoice to Admin OneDrive destination folder
    const uploadedFile = await onedriveAdminService.uploadFileToFolder({
      accessToken,
      folderId: folderInfo.targetFolderId,
      fileName: targetFileName,
      mimeType: contentType || 'application/pdf',
      buffer: fileBuffer,
    });

    logger.info(
      `📤 Uploaded invoice '${targetFileName}' to Admin OneDrive '${folderInfo.targetFolderPath}' (ID: ${uploadedFile.id})`
    );

    // 10. Record share in database
    const shareRecord = await documentCaShareRepository.createShare({
      documentId: doc.id,
      oneDriveItemId: uploadedFile.id,
      oneDriveWebUrl: uploadedFile.webUrl,
      folderPath: folderInfo.targetFolderPath,
      caEmail: shareResult.caEmail,
      sharedByUserId: userId || null,
    });

    return {
      alreadyShared: false,
      message: "Document shared with CA via Microsoft OneDrive successfully.",
      share: shareRecord,
      document: {
        ...doc,
        isSharedWithCa: true,
        sharedWithCaAt: shareRecord.sharedAt,
        caOneDriveItemId: shareRecord.oneDriveItemId,
        caOneDriveWebUrl: shareRecord.oneDriveWebUrl,
        caFolderPath: shareRecord.folderPath,
      },
    };
  }

  /* ============================================================================
   * LEGACY GOOGLE DRIVE CA SHARE FLOW (Commented out after OneDrive migration)
   * ============================================================================
  async shareDocumentWithCaGoogleDrive(documentId, userId = null, userRole = null) {
    ...
    const googleConfig = await googleConfigRepository.getActiveConfig();
    const accessToken = await googledriveService.getValidAccessToken();
    const folderId = await googledriveService.ensureCaFolderExists(...);
    const uploadedFile = await googledriveService.uploadFileToFolder(...);
  }
  ============================================================================ */
}

module.exports = new DocumentService();
