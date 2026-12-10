const { ensureDefaultSettings } = require('./onedrive/onedriveGraph.client');
const oauthService = require('./onedrive/onedriveOAuth.service');
const folderService = require('./onedrive/onedriveFolder.service');
const uploadService = require('./onedrive/onedriveUpload.service');
const shareService = require('./onedrive/onedriveShare.service');

/**
 * Facade for Admin's Microsoft OneDrive Delegated OAuth 2.0 & Microsoft Graph API v1.0.
 * Delegates to focused modules under `src/services/onedrive/` while preserving
 * all existing method signatures for controllers, services, and tests.
 */
class OneDriveAdminService {
  ensureDefaultSettings() {
    return ensureDefaultSettings();
  }

  getAuthorizationUrl(state) {
    return oauthService.getAuthorizationUrl(state);
  }

  exchangeCodeForTokens(code, customRedirectUri = null) {
    return oauthService.exchangeCodeForTokens(code, customRedirectUri);
  }

  refreshAccessToken(encryptedRefreshToken) {
    return oauthService.refreshAccessToken(encryptedRefreshToken);
  }

  getValidAccessToken() {
    return oauthService.getValidAccessToken();
  }

  clearCachedToken() {
    return oauthService.clearCachedToken();
  }

  saveConnection(params) {
    return oauthService.saveConnection(params);
  }

  disconnect(updatedBy = null) {
    return oauthService.disconnect(updatedBy);
  }

  getConnectionStatus() {
    return oauthService.getConnectionStatus();
  }

  autoDiscoverExistingMainFolder(accessToken) {
    return folderService.autoDiscoverExistingMainFolder(accessToken);
  }

  ensureRthFolder(accessToken) {
    return folderService.ensureRthFolder(accessToken);
  }

  ensureTrsFolderHierarchy(accessToken, documentDate) {
    return folderService.ensureTrsFolderHierarchy(accessToken, documentDate);
  }

  uploadFileToFolder(params) {
    return uploadService.uploadFileToFolder(params);
  }

  ensureFolderSharedWithCa(params) {
    return shareService.ensureFolderSharedWithCa(params);
  }

  getSavedCaFolder(params = {}) {
    return folderService.getSavedCaFolder({
      ...params,
      getTokenFn: () => this.getValidAccessToken(),
      getStatusFn: () => this.getConnectionStatus(),
    });
  }

  listFolders(params = {}) {
    return folderService.listFolders({
      ...params,
      getTokenFn: () => this.getValidAccessToken(),
      getStatusFn: () => this.getConnectionStatus(),
    });
  }

  saveCaFolder(params = {}) {
    return folderService.saveCaFolder({
      ...params,
      getTokenFn: () => this.getValidAccessToken(),
      getStatusFn: () => this.getConnectionStatus(),
      shareFn: (shareParams) => this.ensureFolderSharedWithCa(shareParams),
    });
  }
}

module.exports = new OneDriveAdminService();
