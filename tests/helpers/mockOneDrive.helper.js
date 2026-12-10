const { Readable } = require('stream');
const onedriveService = require('../../src/services/onedrive.service');

/**
 * Installs an in-memory mock on the CommonJS `onedrive.service.js` singleton
 * so CI tests execute full Express/Service/Repository/PostgreSQL flows
 * without calling external Microsoft Graph APIs.
 */
function installOneDriveMock() {
  const originals = {
    getGraphAccessToken: onedriveService.getGraphAccessToken,
    uploadFileToOneDrive: onedriveService.uploadFileToOneDrive,
    getFileMetadataFromOneDrive: onedriveService.getFileMetadataFromOneDrive,
    getFileStreamFromOneDrive: onedriveService.getFileStreamFromOneDrive,
    deleteFileFromOneDrive: onedriveService.deleteFileFromOneDrive,
  };

  const items = new Map();
  let counter = 0;

  const createNotFoundError = (itemId) => {
    const err = new Error(`Item not found: ${itemId}`);
    err.statusCode = 404;
    err.code = 'itemNotFound';
    return err;
  };

  onedriveService.getGraphAccessToken = async () => 'mock_onedrive_graph_token';

  onedriveService.uploadFileToOneDrive = async ({ fileName, buffer, mimeType }) => {
    counter += 1;
    const id = `mock_od_item_${counter}_${Date.now()}`;
    const sanitizedName = (fileName || 'file.bin').replace(/[/\\?%*:|"<>]/g, '_');
    const nowIso = new Date().toISOString();
    const record = {
      id,
      name: sanitizedName,
      size: buffer ? buffer.length : 0,
      buffer: Buffer.isBuffer(buffer) ? Buffer.from(buffer) : Buffer.from(buffer || ''),
      mimeType: mimeType || 'application/octet-stream',
      webUrl: `https://onedrive.mock.local/items/${id}`,
      downloadUrl: `https://onedrive.mock.local/items/${id}/content`,
      createdDateTime: nowIso,
      lastModifiedDateTime: nowIso,
    };
    items.set(id, record);
    return {
      id: record.id,
      name: record.name,
      size: record.size,
      webUrl: record.webUrl,
      downloadUrl: record.downloadUrl,
      createdDateTime: record.createdDateTime,
      lastModifiedDateTime: record.lastModifiedDateTime,
    };
  };

  onedriveService.getFileMetadataFromOneDrive = async (itemId) => {
    const record = items.get(itemId);
    if (!record) {
      throw createNotFoundError(itemId);
    }
    return {
      id: record.id,
      name: record.name,
      size: record.size,
      webUrl: record.webUrl,
      downloadUrl: record.downloadUrl,
      mimeType: record.mimeType,
    };
  };

  onedriveService.getFileStreamFromOneDrive = async (itemId) => {
    const record = items.get(itemId);
    if (!record) {
      throw createNotFoundError(itemId);
    }
    return {
      stream: Readable.from([record.buffer]),
      contentType: record.mimeType,
      contentLength: String(record.size),
    };
  };

  onedriveService.deleteFileFromOneDrive = async (itemId) => {
    if (!items.has(itemId)) {
      throw createNotFoundError(itemId);
    }
    items.delete(itemId);
    return true;
  };

  return {
    reset() {
      items.clear();
      counter = 0;
    },
    getStore() {
      return items;
    },
    restore() {
      Object.assign(onedriveService, originals);
      items.clear();
    },
  };
}

module.exports = {
  installOneDriveMock,
};
