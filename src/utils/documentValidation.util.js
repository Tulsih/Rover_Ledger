const { DocumentType, DocumentCategory, normalizeDocumentCategory } = require('../enums');

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createValidationError = (message, statusCode = 400) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

/**
 * Validate and normalize documentType ('Income', 'Expense', or 'Combined').
 */
const parseDocumentType = (type) => {
  const allowedMsg = `Allowed values are '${DocumentType.INCOME}', '${DocumentType.EXPENSE}', or '${DocumentType.COMBINED}'.`;

  if (type === undefined || type === null || type === '') {
    throw createValidationError(`Document type is required. ${allowedMsg}`);
  }
  if (typeof type !== 'string') {
    throw createValidationError(`Invalid document type. ${allowedMsg}`);
  }

  const normalized = type.trim().toLowerCase();
  if (['null', 'none', 'undefined', ''].includes(normalized)) {
    throw createValidationError(`Document type cannot be null or empty. ${allowedMsg}`);
  }

  if (normalized === 'income') return DocumentType.INCOME;
  if (normalized === 'expense' || normalized === 'expence') return DocumentType.EXPENSE;
  if (normalized === 'combined') return DocumentType.COMBINED;

  throw createValidationError(`Invalid document type '${type}'. ${allowedMsg}`);
};

/**
 * Optionally validate and normalize documentCategory ('RTH_invoice' | 'TRS_invoice').
 */
const parseOptionalDocumentCategory = (documentCategory) => {
  if (
    documentCategory === undefined ||
    documentCategory === null ||
    String(documentCategory).trim() === ''
  ) {
    return null;
  }

  const normalized = normalizeDocumentCategory(documentCategory);
  if (!normalized) {
    throw createValidationError(
      `Invalid document category '${documentCategory}'. Allowed values are '${DocumentCategory.RTH}' (or 'RTH') or '${DocumentCategory.TRS}' (or 'TRS').`
    );
  }
  return normalized;
};

/**
 * Validate and parse a required documentDate string/Date.
 */
const parseDocumentDate = (documentDate) => {
  if (!documentDate) {
    throw createValidationError('Date of document is required.');
  }
  const parsedDate = new Date(documentDate);
  if (isNaN(parsedDate.getTime())) {
    throw createValidationError(
      'Invalid Date of document format. Please provide a valid date string (e.g. YYYY-MM-DD).'
    );
  }
  return parsedDate;
};

/**
 * Validate that a document UUID is present and well-formed.
 */
const assertValidDocumentUuid = (documentId) => {
  if (!documentId) {
    throw createValidationError('Document ID is required.');
  }
  if (!UUID_REGEX.test(documentId)) {
    throw createValidationError(
      `Invalid document ID format '${documentId}'. Must be a valid UUID.`
    );
  }
};

module.exports = {
  UUID_REGEX,
  parseDocumentType,
  parseOptionalDocumentCategory,
  parseDocumentDate,
  assertValidDocumentUuid,
};
