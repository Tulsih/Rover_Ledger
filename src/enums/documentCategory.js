const DocumentCategory = Object.freeze({
  RTH: 'RTH_invoice',
  TRS: 'TRS_invoice',
});

const DOCUMENT_CATEGORY = Object.freeze(Object.values(DocumentCategory));

/**
 * Normalizes and validates a document category ('RTH' / 'RTH_invoice' / 'TRS' / 'TRS_invoice').
 * @param {string} category
 * @returns {string|null} Canonical DocumentCategory value or null if invalid
 */
const normalizeDocumentCategory = (category) => {
  if (!category || typeof category !== 'string') return null;
  const normalized = category.trim().toLowerCase();
  if (normalized === 'rth' || normalized === 'rth_invoice' || normalized === 'rth_invoices') {
    return DocumentCategory.RTH;
  }
  if (normalized === 'trs' || normalized === 'trs_invoice' || normalized === 'trs_invoices') {
    return DocumentCategory.TRS;
  }
  return null;
};

const isValidDocumentCategory = (category) => normalizeDocumentCategory(category) !== null;

module.exports = {
  DocumentCategory,
  DOCUMENT_CATEGORY,
  normalizeDocumentCategory,
  isValidDocumentCategory,
};