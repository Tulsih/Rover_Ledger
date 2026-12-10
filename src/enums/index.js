const {
  Role,
  ROLES,
  isValidRole,
  DEFAULT_ADMIN_EMAILS,
  determineUserRole,
} = require('./role.enum');
const { DocumentType, DOCUMENT_TYPES, isValidDocumentType } = require('./documentType.enum');
const {
  DocumentCategory,
  DOCUMENT_CATEGORY,
  normalizeDocumentCategory,
  isValidDocumentCategory,
} = require('./documentCategory');

module.exports = {
  Role,
  ROLES,
  isValidRole,
  DEFAULT_ADMIN_EMAILS,
  determineUserRole,
  DocumentType,
  DOCUMENT_TYPES,
  isValidDocumentType,
  DocumentCategory,
  DOCUMENT_CATEGORY,
  normalizeDocumentCategory,
  isValidDocumentCategory,
};
