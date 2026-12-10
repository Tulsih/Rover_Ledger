const axios = require('axios');
const settingRepository = require('../../repositories/setting.repository');
const { DocumentCategory, normalizeDocumentCategory } = require('../../enums');
const logger = require('../../utils/logger.util');
const {
  GRAPH_BASE_URL,
  SETTING_KEYS,
  withRetry,
  assertSafeWebUrl,
  ensureDefaultSettings,
} = require('./onedriveGraph.client');

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Handles OneDrive RTH/TRS folder routing, auto-discovery, saved CA folder validation,
 * and folder browsing proxy operations.
 */
class OneDriveFolderService {
  async autoDiscoverExistingMainFolder(accessToken) {
    const existingSavedId = await settingRepository.get(SETTING_KEYS.SAVED_FOLDER_ID, null);
    if (existingSavedId) return existingSavedId;

    await ensureDefaultSettings();
    const rthFolderName = await settingRepository.get(SETTING_KEYS.RTH_FOLDER_NAME, 'RTH_invoices');

    try {
      const searchUrl = `${GRAPH_BASE_URL}/me/drive/root/search(q='${encodeURIComponent(rthFolderName)}')?$select=id,name,folder,parentReference`;
      const res = await withRetry(() =>
        axios.get(searchUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })
      );

      const match = (res.data?.value || []).find(
        (item) => item.folder && item.name && item.name.toLowerCase() === rthFolderName.toLowerCase()
      );

      if (match?.parentReference?.id && !String(match.parentReference.path || '').endsWith('/drive/root:')) {
        const parentId = match.parentReference.id;
        const parentDriveId = match.parentReference.driveId || null;
        const parentName =
          String(match.parentReference.path || '').split('/').filter(Boolean).pop() || 'CA_Folder';

        const validated = await this._fetchAndValidateFolder(accessToken, parentDriveId, parentId);
        await settingRepository.setMany([
          { key: SETTING_KEYS.SAVED_FOLDER_DRIVE_ID, value: validated.driveId || parentDriveId || '', category: 'onedrive_folders' },
          { key: SETTING_KEYS.SAVED_FOLDER_ID, value: validated.folderId, category: 'onedrive_folders' },
          { key: SETTING_KEYS.SAVED_FOLDER_NAME, value: validated.folderName || parentName, category: 'onedrive_folders' },
          { key: SETTING_KEYS.SAVED_FOLDER_WEB_URL, value: validated.webUrl, category: 'onedrive_folders' },
        ]);
        logger.info(`🔍 Auto-discovered existing CA main folder '${validated.folderName}' (${validated.folderId})`);
        return validated.folderId;
      }
    } catch (err) {
      logger.warn(`[OneDrive Auto-Discovery Warning]: ${err.message}`);
    }
    return null;
  }

  async _getBaseParentContext(accessToken = null) {
    let savedId = await settingRepository.get(SETTING_KEYS.SAVED_FOLDER_ID, null);
    if (!savedId && accessToken) {
      savedId = await this.autoDiscoverExistingMainFolder(accessToken);
    }
    const savedName = savedId
      ? await settingRepository.get(SETTING_KEYS.SAVED_FOLDER_NAME, '')
      : '';
    if (savedId) {
      return {
        baseParentId: savedId,
        basePathPrefix: savedName || '',
      };
    }
    return {
      baseParentId: 'root',
      basePathPrefix: '',
    };
  }

  async _ensureFolder({ accessToken, parentId = 'root', folderName, fullPath }) {
    const cacheKey = `onedrive.folder_id.${parentId}.${folderName}`;
    const cachedId = await settingRepository.get(cacheKey, null);

    if (cachedId) {
      try {
        const res = await withRetry(() =>
          axios.get(`${GRAPH_BASE_URL}/me/drive/items/${cachedId}?$select=id,name,deleted`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          })
        );
        if (res.data?.id && !res.data?.deleted) {
          return res.data.id;
        }
      } catch (err) {
        if (err.response?.status !== 404) {
          logger.warn(`[OneDrive Folder Cache Check Warning] ${fullPath}: ${err.message}`);
        }
      }
    }

    const encodedName = encodeURIComponent(folderName);
    const lookupUrl =
      parentId === 'root'
        ? `${GRAPH_BASE_URL}/me/drive/root:/${encodedName}?$select=id,name`
        : `${GRAPH_BASE_URL}/me/drive/items/${encodeURIComponent(parentId)}:/${encodedName}?$select=id,name`;

    try {
      const pathRes = await withRetry(() =>
        axios.get(lookupUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })
      );
      if (pathRes.data?.id) {
        await settingRepository.set(cacheKey, pathRes.data.id, { category: 'onedrive_cache' });
        return pathRes.data.id;
      }
    } catch (err) {
      if (err.response?.status !== 404) {
        throw new Error(
          err.response?.data?.error?.message || `Failed to check OneDrive folder '${fullPath}'.`
        );
      }
    }

    const createUrl =
      parentId === 'root'
        ? `${GRAPH_BASE_URL}/me/drive/root/children`
        : `${GRAPH_BASE_URL}/me/drive/items/${encodeURIComponent(parentId)}/children`;

    try {
      const createRes = await withRetry(() =>
        axios.post(
          createUrl,
          {
            name: folderName,
            folder: {},
            '@microsoft.graph.conflictBehavior': 'fail',
          },
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
          }
        )
      );
      const folderId = createRes.data.id;
      await settingRepository.set(cacheKey, folderId, { category: 'onedrive_cache' });
      logger.info(`📁 Created OneDrive folder '${fullPath}' (ID: ${folderId})`);
      return folderId;
    } catch (createErr) {
      if (createErr.response?.status === 409) {
        const retryRes = await withRetry(() =>
          axios.get(lookupUrl, {
            headers: { Authorization: `Bearer ${accessToken}` },
          })
        );
        await settingRepository.set(cacheKey, retryRes.data.id, { category: 'onedrive_cache' });
        return retryRes.data.id;
      }
      throw new Error(
        createErr.response?.data?.error?.message || `Failed to create OneDrive folder '${fullPath}'.`
      );
    }
  }

  async ensureRthFolder(accessToken) {
    await ensureDefaultSettings();
    const { baseParentId, basePathPrefix } = await this._getBaseParentContext(accessToken);
    const rthFolderName = await settingRepository.get(SETTING_KEYS.RTH_FOLDER_NAME, 'RTH_invoices');
    const displayPath = basePathPrefix ? `${basePathPrefix}/${rthFolderName}` : rthFolderName;

    const folderId = await this._ensureFolder({
      accessToken,
      parentId: baseParentId,
      folderName: rthFolderName,
      fullPath: displayPath,
    });
    return {
      shareFolderId: folderId,
      shareFolderPath: rthFolderName,
      targetFolderId: folderId,
      targetFolderPath: displayPath,
    };
  }

  async ensureTrsFolderHierarchy(accessToken, documentDate) {
    await ensureDefaultSettings();
    const parsedDate = new Date(documentDate);
    if (isNaN(parsedDate.getTime())) {
      const err = new Error('Valid documentDate is required to resolve TRS folder.');
      err.statusCode = 400;
      throw err;
    }

    const { baseParentId, basePathPrefix } = await this._getBaseParentContext(accessToken);
    const year = parsedDate.getUTCFullYear();
    const monthAbbr = MONTH_NAMES[parsedDate.getUTCMonth()];
    const trsPrefix = await settingRepository.get(SETTING_KEYS.TRS_YEAR_PREFIX, 'TRS_');

    const yearFolderName = `${trsPrefix}${year}`;
    const monthFolderName = `${monthAbbr}_${year}`;
    const yearDisplayPath = basePathPrefix ? `${basePathPrefix}/${yearFolderName}` : yearFolderName;
    const fullMonthPath = `${yearDisplayPath}/${monthFolderName}`;

    const yearFolderId = await this._ensureFolder({
      accessToken,
      parentId: baseParentId,
      folderName: yearFolderName,
      fullPath: yearDisplayPath,
    });

    const monthFolderId = await this._ensureFolder({
      accessToken,
      parentId: yearFolderId,
      folderName: monthFolderName,
      fullPath: fullMonthPath,
    });

    return {
      shareFolderId: yearFolderId,
      shareFolderPath: yearFolderName,
      targetFolderId: monthFolderId,
      targetFolderPath: fullMonthPath,
    };
  }

  async _fetchAndValidateFolder(accessToken, driveId, folderId) {
    const itemUrl = driveId
      ? `${GRAPH_BASE_URL}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(folderId)}?$select=id,name,webUrl,folder,deleted,parentReference`
      : `${GRAPH_BASE_URL}/me/drive/items/${encodeURIComponent(folderId)}?$select=id,name,webUrl,folder,deleted,parentReference`;

    try {
      const res = await withRetry(() =>
        axios.get(itemUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })
      );
      const item = res.data;
      if (!item || item.deleted || !item.folder) {
        const err = new Error('Target OneDrive item is not an active folder.');
        err.statusCode = 404;
        err.code = 'FOLDER_NOT_FOUND';
        throw err;
      }
      return {
        driveId: item.parentReference?.driveId || driveId || null,
        folderId: item.id,
        folderName: item.name,
        webUrl: assertSafeWebUrl(item.webUrl),
      };
    } catch (error) {
      if (error.code === 'FOLDER_NOT_FOUND') throw error;
      const status = error.response?.status;
      if (status === 404) {
        const err = new Error('Configured OneDrive folder was not found or has been deleted.');
        err.statusCode = 404;
        err.code = 'FOLDER_NOT_FOUND';
        throw err;
      }
      if (status === 403) {
        const err = new Error('Access denied to OneDrive folder. Please verify permissions.');
        err.statusCode = 403;
        err.code = 'ONEDRIVE_CONSENT_REQUIRED';
        throw err;
      }
      throw new Error(error.response?.data?.error?.message || 'Failed to validate OneDrive folder.');
    }
  }

  async getSavedCaFolder({ category = null, documentDate = null, getTokenFn, getStatusFn } = {}) {
    const accessToken = await getTokenFn();
    const status = await getStatusFn();

    if (category) {
      const normalized = normalizeDocumentCategory(category);
      if (!normalized) {
        const err = new Error(
          `Invalid document category '${category}'. Allowed values are '${DocumentCategory.RTH}' or '${DocumentCategory.TRS}'.`
        );
        err.statusCode = 400;
        throw err;
      }

      const folderInfo =
        normalized === DocumentCategory.RTH
          ? await this.ensureRthFolder(accessToken)
          : await this.ensureTrsFolderHierarchy(
              accessToken,
              documentDate || new Date().toISOString()
            );

      const validated = await this._fetchAndValidateFolder(
        accessToken,
        status.driveId,
        folderInfo.targetFolderId
      );

      const shareKey = `onedrive.shared.${folderInfo.shareFolderPath}.${status.caEmail.toLowerCase()}`;
      const isSharedWithCa = await settingRepository.getBoolean(shareKey, false);

      return {
        isConfigured: true,
        ...validated,
        folderPath: folderInfo.targetFolderPath,
        caEmail: status.caEmail,
        isSharedWithCa,
      };
    }

    const map = await settingRepository.getMany([
      SETTING_KEYS.SAVED_FOLDER_DRIVE_ID,
      SETTING_KEYS.SAVED_FOLDER_ID,
      SETTING_KEYS.SAVED_FOLDER_NAME,
    ]);

    const savedFolderId = map.get(SETTING_KEYS.SAVED_FOLDER_ID);
    const savedDriveId = map.get(SETTING_KEYS.SAVED_FOLDER_DRIVE_ID) || status.driveId;

    if (!savedFolderId) {
      return { isConfigured: false };
    }

    try {
      const validated = await this._fetchAndValidateFolder(accessToken, savedDriveId, savedFolderId);
      const shareKey = `onedrive.shared.${validated.folderName}.${status.caEmail.toLowerCase()}`;
      const isSharedWithCa = await settingRepository.getBoolean(shareKey, false);

      return {
        isConfigured: true,
        ...validated,
        folderPath: validated.folderName,
        caEmail: status.caEmail,
        isSharedWithCa,
      };
    } catch (err) {
      if (err.code === 'FOLDER_NOT_FOUND') {
        await Promise.all([
          settingRepository.deleteKey(SETTING_KEYS.SAVED_FOLDER_DRIVE_ID),
          settingRepository.deleteKey(SETTING_KEYS.SAVED_FOLDER_ID),
          settingRepository.deleteKey(SETTING_KEYS.SAVED_FOLDER_NAME),
          settingRepository.deleteKey(SETTING_KEYS.SAVED_FOLDER_WEB_URL),
        ]);
      }
      throw err;
    }
  }

  async listFolders({ folderId = 'root', cursor = null, getTokenFn, getStatusFn } = {}) {
    const accessToken = await getTokenFn();
    const status = await getStatusFn();

    let requestUrl;
    if (cursor) {
      let decodedUrl;
      try {
        decodedUrl = Buffer.from(cursor, 'base64').toString('utf8');
      } catch {
        const err = new Error('Invalid pagination cursor.');
        err.statusCode = 400;
        throw err;
      }
      if (!decodedUrl.startsWith(`${GRAPH_BASE_URL}/`)) {
        const err = new Error('Invalid pagination cursor target.');
        err.statusCode = 400;
        throw err;
      }
      requestUrl = decodedUrl;
    } else if (!folderId || folderId === 'root') {
      requestUrl = `${GRAPH_BASE_URL}/me/drive/root/children?$filter=folder ne null&$select=id,name,webUrl,folder,parentReference&$top=50`;
    } else {
      const drivePart = status.driveId ? `drives/${encodeURIComponent(status.driveId)}` : 'me/drive';
      requestUrl = `${GRAPH_BASE_URL}/${drivePart}/items/${encodeURIComponent(folderId)}/children?$filter=folder ne null&$select=id,name,webUrl,folder,parentReference&$top=50`;
    }

    try {
      const res = await withRetry(() =>
        axios.get(requestUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })
      );

      const items = res.data?.value || [];
      const folders = items
        .filter((item) => item.folder)
        .map((item) => ({
          folderId: item.id,
          name: item.name,
          webUrl: item.webUrl,
          childCount: item.folder?.childCount || 0,
        }));

      const nextLink = res.data?.['@odata.nextLink'] || null;
      const nextCursor = nextLink ? Buffer.from(nextLink, 'utf8').toString('base64') : null;

      return {
        driveId: status.driveId || items[0]?.parentReference?.driveId || null,
        parentId: folderId || 'root',
        folders,
        nextCursor,
      };
    } catch (error) {
      if (error.response?.status === 404) {
        const err = new Error(`OneDrive folder '${folderId}' not found.`);
        err.statusCode = 404;
        err.code = 'FOLDER_NOT_FOUND';
        throw err;
      }
      throw new Error(error.response?.data?.error?.message || 'Failed to list OneDrive folders.');
    }
  }

  async saveCaFolder({ driveId = null, folderId, shareWithCa = true, updatedBy = null, getTokenFn, getStatusFn, shareFn }) {
    if (!folderId || typeof folderId !== 'string' || !folderId.trim()) {
      const err = new Error('folderId is required.');
      err.statusCode = 400;
      throw err;
    }

    const accessToken = await getTokenFn();
    const status = await getStatusFn();
    const resolvedDriveId = driveId || status.driveId;

    const validated = await this._fetchAndValidateFolder(
      accessToken,
      resolvedDriveId,
      folderId.trim()
    );

    await settingRepository.setMany([
      {
        key: SETTING_KEYS.SAVED_FOLDER_DRIVE_ID,
        value: validated.driveId || resolvedDriveId || '',
        category: 'onedrive_folders',
        updatedBy,
      },
      {
        key: SETTING_KEYS.SAVED_FOLDER_ID,
        value: validated.folderId,
        category: 'onedrive_folders',
        updatedBy,
      },
      {
        key: SETTING_KEYS.SAVED_FOLDER_NAME,
        value: validated.folderName,
        category: 'onedrive_folders',
        updatedBy,
      },
      {
        key: SETTING_KEYS.SAVED_FOLDER_WEB_URL,
        value: validated.webUrl,
        category: 'onedrive_folders',
        updatedBy,
      },
    ]);

    let isSharedWithCa = false;
    if (shareWithCa) {
      await shareFn({
        accessToken,
        folderId: validated.folderId,
        folderPath: validated.folderName,
        caEmail: status.caEmail,
      });
      isSharedWithCa = true;
    }

    return {
      isConfigured: true,
      ...validated,
      caEmail: status.caEmail,
      isSharedWithCa,
    };
  }
}

module.exports = new OneDriveFolderService();
