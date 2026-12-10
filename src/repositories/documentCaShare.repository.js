const { eq, inArray } = require('drizzle-orm');
const { db } = require('../db');
const { DocumentCaShares } = require('../models');

/**
 * Repository for managing document_ca_shares table
 */
class DocumentCaShareRepository {
  async findByDocumentId(documentId) {
    if (!documentId) return null;
    const results = await db
      .select()
      .from(DocumentCaShares)
      .where(eq(DocumentCaShares.documentId, documentId))
      .limit(1);

    return results[0] || null;
  }
  async findByDocumentIds(documentIds) {
    if (!documentIds || documentIds.length === 0) return new Map();

    const results = await db
      .select()
      .from(DocumentCaShares)
      .where(inArray(DocumentCaShares.documentId, documentIds));

    const map = new Map();
    for (const r of results) {
      map.set(r.documentId, r);
    }
    return map;
  }
  async createShare({
    documentId,
    oneDriveItemId = null,
    oneDriveWebUrl = null,
    folderPath = null,
    googleDriveFileId = null,
    googleDriveWebViewLink = null,
    caEmail,
    sharedByUserId,
  }) {
    const inserted = await db
      .insert(DocumentCaShares)
      .values({
        documentId,
        oneDriveItemId,
        oneDriveWebUrl,
        folderPath,
        googleDriveFileId,
        googleDriveWebViewLink,
        caEmail,
        sharedByUserId,
        sharedAt: new Date(),
      })
      .returning();

    return inserted[0];
  }
}

module.exports = new DocumentCaShareRepository();

