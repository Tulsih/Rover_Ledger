const axios = require('axios');
const { env } = require('../../configs/env');
const cryptoUtil = require('../../utils/crypto.util');
const settingRepository = require('../../repositories/setting.repository');
const logger = require('../../utils/logger.util');
const {
  GRAPH_BASE_URL,
  SETTING_KEYS,
  withRetry,
  ensureDefaultSettings,
} = require('./onedriveGraph.client');

// In-memory cache for delegated Microsoft Graph access token
let cachedAccessToken = null;
let tokenExpiresAt = 0;

/**
 * Delegated Microsoft Entra ID OAuth 2.0 & token lifecycle management for Admin OneDrive.
 */
class OneDriveOAuthService {
  getAuthorizationUrl(state = 'rover_ledger_onedrive_auth') {
    if (!env.microsoftClientId) {
      throw new Error('Microsoft Client ID is not configured in environment variables.');
    }

    const tenantId = env.microsoftOneDriveTenantId || env.microsoftTenantId || 'common';
    const stateObj = typeof state === 'object' && state !== null ? state : null;
    const stateParam = stateObj ? JSON.stringify(stateObj) : String(state);

    const params = new URLSearchParams({
      client_id: env.microsoftClientId,
      response_type: 'code',
      redirect_uri: env.microsoftOneDriveRedirectUri,
      response_mode: 'query',
      scope: 'offline_access Files.ReadWrite User.Read',
      prompt: 'select_account',
      state: stateParam,
    });

    if (stateObj?.adminEmail && !stateObj.adminEmail.endsWith('@roverledger.com')) {
      params.append('login_hint', stateObj.adminEmail);
    }

    return `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize?${params.toString()}`;
  }

  async exchangeCodeForTokens(code, customRedirectUri = null) {
    if (!code) {
      const err = new Error('Authorization code is required.');
      err.statusCode = 400;
      throw err;
    }

    const tenantId = env.microsoftOneDriveTenantId || env.microsoftTenantId || 'common';
    const redirectUri = customRedirectUri || env.microsoftOneDriveRedirectUri;
    const tokenUrl = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;

    const body = new URLSearchParams({
      client_id: env.microsoftClientId,
      client_secret: env.microsoftClientSecret,
      code: code.trim(),
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      scope: 'offline_access Files.ReadWrite User.Read',
    });

    try {
      const response = await axios.post(tokenUrl, body.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });

      const { access_token, refresh_token, expires_in } = response.data;

      let email = 'unknown@microsoft.com';
      try {
        const meRes = await withRetry(() =>
          axios.get(`${GRAPH_BASE_URL}/me`, {
            headers: { Authorization: `Bearer ${access_token}` },
          })
        );
        email = (meRes.data?.mail || meRes.data?.userPrincipalName || email).toLowerCase();
      } catch (meErr) {
        logger.warn(`[OneDrive /me Warning]: ${meErr.message}`);
      }

      let driveId = null;
      try {
        const driveRes = await withRetry(() =>
          axios.get(`${GRAPH_BASE_URL}/me/drive`, {
            headers: { Authorization: `Bearer ${access_token}` },
          })
        );
        driveId = driveRes.data?.id || null;
      } catch (driveErr) {
        logger.warn(`[OneDrive /me/drive Warning]: ${driveErr.message}`);
      }

      return {
        accessToken: access_token,
        refreshToken: refresh_token || null,
        expiresIn: expires_in || 3600,
        email,
        driveId,
      };
    } catch (error) {
      const errorData = error.response ? error.response.data : error.message;
      logger.error({ errorData }, '[OneDrive Token Exchange Error]');
      const err = new Error(
        error.response?.data?.error_description ||
          error.response?.data?.error ||
          'Failed to exchange authorization code for Microsoft OneDrive tokens.'
      );
      err.statusCode = 400;
      throw err;
    }
  }

  async refreshAccessToken(encryptedRefreshToken) {
    if (!encryptedRefreshToken) {
      const err = new Error('Encrypted OneDrive refresh token is missing.');
      err.statusCode = 400;
      throw err;
    }

    const decryptedRefreshToken = cryptoUtil.decryptToken(encryptedRefreshToken);
    const tenantId = env.microsoftOneDriveTenantId || env.microsoftTenantId || 'common';
    const tokenUrl = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;

    const body = new URLSearchParams({
      client_id: env.microsoftClientId,
      client_secret: env.microsoftClientSecret,
      refresh_token: decryptedRefreshToken,
      grant_type: 'refresh_token',
      scope: 'offline_access Files.ReadWrite User.Read',
    });

    try {
      const response = await axios.post(tokenUrl, body.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });

      const { access_token, refresh_token, expires_in } = response.data;

      if (refresh_token) {
        const newEncrypted = cryptoUtil.encryptToken(refresh_token);
        await settingRepository.set(SETTING_KEYS.ENCRYPTED_REFRESH_TOKEN, newEncrypted, {
          category: 'onedrive_auth',
          isSecret: true,
        });
      }

      return {
        accessToken: access_token,
        expiresIn: expires_in || 3600,
      };
    } catch (error) {
      const errorCode = error.response?.data?.error;
      logger.error({ errorCode }, '[OneDrive Token Refresh Error]');
      if (errorCode === 'invalid_grant') {
        await settingRepository.set(SETTING_KEYS.IS_CONNECTED, 'false', { category: 'onedrive_auth' });
        this.clearCachedToken();
      }
      const errDesc = error.response?.data?.error_description || '';
      const err = new Error(
        errDesc ||
          'Microsoft OneDrive token refresh failed. Please reconnect OneDrive in Admin settings.'
      );
      if (errDesc.includes('AADSTS65001') || error.response?.data?.suberror === 'consent_required') {
        err.statusCode = 403;
        err.code = 'ONEDRIVE_CONSENT_REQUIRED';
      } else {
        err.statusCode = 401;
        err.code = 'ONEDRIVE_REAUTH_REQUIRED';
      }
      throw err;
    }
  }

  async getValidAccessToken() {
    const now = Math.floor(Date.now() / 1000);
    if (cachedAccessToken && tokenExpiresAt > now + 300) {
      return cachedAccessToken;
    }

    const isConnected = await settingRepository.getBoolean(SETTING_KEYS.IS_CONNECTED, false);
    const encryptedRefreshToken = await settingRepository.get(SETTING_KEYS.ENCRYPTED_REFRESH_TOKEN, null);

    if (!isConnected || !encryptedRefreshToken) {
      const err = new Error(
        'Company Microsoft OneDrive is not connected. Please connect OneDrive as Admin first.'
      );
      err.statusCode = 400;
      throw err;
    }

    const { accessToken, expiresIn } = await this.refreshAccessToken(encryptedRefreshToken);
    cachedAccessToken = accessToken;
    tokenExpiresAt = now + expiresIn;
    return cachedAccessToken;
  }

  clearCachedToken() {
    cachedAccessToken = null;
    tokenExpiresAt = 0;
  }

  async saveConnection({ email, driveId, encryptedRefreshToken, caEmail, updatedBy }) {
    await ensureDefaultSettings();
    const entries = [
      { key: SETTING_KEYS.IS_CONNECTED, value: 'true', category: 'onedrive_auth', updatedBy },
      { key: SETTING_KEYS.MICROSOFT_EMAIL, value: email, category: 'onedrive_auth', updatedBy },
      { key: SETTING_KEYS.ENCRYPTED_REFRESH_TOKEN, value: encryptedRefreshToken, category: 'onedrive_auth', isSecret: true, updatedBy },
    ];
    if (driveId) {
      entries.push({ key: SETTING_KEYS.DRIVE_ID, value: driveId, category: 'onedrive_auth', updatedBy });
    }
    if (caEmail) {
      entries.push({ key: SETTING_KEYS.CA_EMAIL, value: caEmail, category: 'ca_sharing', updatedBy });
    }
    await settingRepository.setMany(entries);
    this.clearCachedToken();
  }

  async disconnect(updatedBy = null) {
    await settingRepository.set(SETTING_KEYS.IS_CONNECTED, 'false', {
      category: 'onedrive_auth',
      updatedBy,
    });
    this.clearCachedToken();
  }

  async getConnectionStatus() {
    await ensureDefaultSettings();
    const map = await settingRepository.getMany([
      SETTING_KEYS.IS_CONNECTED,
      SETTING_KEYS.MICROSOFT_EMAIL,
      SETTING_KEYS.DRIVE_ID,
      SETTING_KEYS.CA_EMAIL,
      SETTING_KEYS.RTH_FOLDER_NAME,
      SETTING_KEYS.TRS_YEAR_PREFIX,
    ]);

    return {
      isConnected: String(map.get(SETTING_KEYS.IS_CONNECTED) || 'false').toLowerCase() === 'true',
      microsoftEmail: map.get(SETTING_KEYS.MICROSOFT_EMAIL) || null,
      driveId: map.get(SETTING_KEYS.DRIVE_ID) || null,
      caEmail: map.get(SETTING_KEYS.CA_EMAIL) || env.caEmailDefault,
      rthFolderName: map.get(SETTING_KEYS.RTH_FOLDER_NAME) || 'RTH_invoices',
      trsYearPrefix: map.get(SETTING_KEYS.TRS_YEAR_PREFIX) || 'TRS_',
    };
  }
}

module.exports = new OneDriveOAuthService();
