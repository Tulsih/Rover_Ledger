const { env } = require('../../configs/env');
const settingRepository = require('../../repositories/setting.repository');
const logger = require('../../utils/logger.util');

const GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0';

const SETTING_KEYS = Object.freeze({
  IS_CONNECTED: 'onedrive.is_connected',
  MICROSOFT_EMAIL: 'onedrive.microsoft_email',
  DRIVE_ID: 'onedrive.drive_id',
  ENCRYPTED_REFRESH_TOKEN: 'onedrive.encrypted_refresh_token',
  RTH_FOLDER_NAME: 'onedrive.rth_folder_name',
  TRS_YEAR_PREFIX: 'onedrive.trs_year_prefix',
  CA_EMAIL: 'ca.email',
  SAVED_FOLDER_DRIVE_ID: 'onedrive.saved_ca_folder.drive_id',
  SAVED_FOLDER_ID: 'onedrive.saved_ca_folder.folder_id',
  SAVED_FOLDER_NAME: 'onedrive.saved_ca_folder.name',
  SAVED_FOLDER_WEB_URL: 'onedrive.saved_ca_folder.web_url',
});

/**
 * Execute a Microsoft Graph request with exponential backoff on 429/503/504.
 */
const withRetry = async (requestFn, maxRetries = 3) => {
  let attempt = 0;
  while (true) {
    try {
      return await requestFn();
    } catch (error) {
      const status = error.response?.status;
      if ((status === 429 || status === 503 || status === 504) && attempt < maxRetries) {
        attempt += 1;
        const retryAfterSec = parseInt(error.response?.headers?.['retry-after'] || '0', 10);
        const delayMs = retryAfterSec > 0 ? retryAfterSec * 1000 : 1000 * Math.pow(2, attempt - 1);
        logger.warn(`[OneDrive Graph Retry] HTTP ${status}, retrying in ${delayMs}ms (attempt ${attempt}/${maxRetries})`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw error;
    }
  }
};

/**
 * Validates that a returned OneDrive webUrl uses HTTPS before returning to clients.
 */
const assertSafeWebUrl = (webUrl) => {
  if (!webUrl || typeof webUrl !== 'string' || !webUrl.startsWith('https://')) {
    const err = new Error('Invalid or unsafe OneDrive webUrl returned by Microsoft Graph.');
    err.statusCode = 502;
    throw err;
  }
  return webUrl;
};

/**
 * Seed default folder-structure and CA settings in `app_settings` if missing.
 */
const ensureDefaultSettings = async () => {
  await settingRepository.ensureDefaults([
    {
      key: SETTING_KEYS.RTH_FOLDER_NAME,
      value: 'RTH_invoices',
      category: 'onedrive_folders',
      description: 'Existing root folder name in Admin OneDrive for RTH invoices',
    },
    {
      key: SETTING_KEYS.TRS_YEAR_PREFIX,
      value: 'TRS_',
      category: 'onedrive_folders',
      description: 'Prefix for TRS yearly folders (e.g., TRS_2026)',
    },
    {
      key: SETTING_KEYS.CA_EMAIL,
      value: env.caEmailDefault,
      category: 'ca_sharing',
      description: 'Chartered Accountant Outlook/Microsoft email for automatic OneDrive sharing',
    },
  ]);
};

module.exports = {
  GRAPH_BASE_URL,
  SETTING_KEYS,
  withRetry,
  assertSafeWebUrl,
  ensureDefaultSettings,
};
