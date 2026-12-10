const { pgTable, uuid, varchar, text, timestamp, uniqueIndex } = require('drizzle-orm/pg-core');
const { DocumentDetails } = require('./document.model');

/**
 * DocumentCaShares Table Schema
 * Tracks invoices shared to Chartered Accountant (CA) Google Drive folder,
 * preventing duplicate uploads and providing share history.
 */
const DocumentCaShares = pgTable('document_ca_shares', {
  id: uuid('id').defaultRandom().primaryKey(),
  documentId: uuid('documentId')
    .references(() => DocumentDetails.id, { onDelete: 'cascade' })
    .notNull(),
  // Microsoft OneDrive CA Share tracking fields
  oneDriveItemId: varchar('oneDriveItemId', { length: 255 }),
  oneDriveWebUrl: text('oneDriveWebUrl'),
  folderPath: varchar('folderPath', { length: 255 }),
  // Legacy Google Drive fields (nullable for OneDrive migration)
  googleDriveFileId: varchar('googleDriveFileId', { length: 255 }),
  googleDriveWebViewLink: text('googleDriveWebViewLink'),
  caEmail: varchar('caEmail', { length: 255 }).notNull(),
  sharedByUserId: uuid('sharedByUserId'),
  sharedAt: timestamp('sharedAt').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('idx_document_ca_shares_unique_doc').on(table.documentId),
]);

module.exports = {
  DocumentCaShares,
};
