const onedriveAdminService = require('../services/onedriveAdmin.service');
const { sendSuccess, handleControllerError } = require('../utils/response.util');

/**
 * Controller for Admin Microsoft OneDrive Folder Navigation & Picker Proxy
 */
class OneDriveFolderController {
  /**
   * API: Get Saved (or Resolved RTH/TRS) OneDrive CA Folder & webUrl (Admin Only)
   * GET /onedrive/ca-folder
   */
  async getCaFolder(req, res) {
    try {
      const category = req.query?.category || null;
      const documentDate = req.query?.documentDate || null;
      const result = await onedriveAdminService.getSavedCaFolder({ category, documentDate });
      return sendSuccess(res, 200, 'OneDrive CA folder retrieved successfully', result);
    } catch (error) {
      return handleControllerError(res, 'OneDriveFolderController.getCaFolder', error, 500);
    }
  }

  /**
   * API: Save Selected CA OneDrive Folder (Admin Only)
   * PUT /onedrive/ca-folder
   */
  async saveCaFolder(req, res) {
    try {
      const { driveId, folderId, shareWithCa = true } = req.body || {};
      const result = await onedriveAdminService.saveCaFolder({
        driveId,
        folderId,
        shareWithCa: shareWithCa !== false,
        updatedBy: req.user?.UserId || null,
      });
      return sendSuccess(res, 200, 'OneDrive CA folder saved successfully', result);
    } catch (error) {
      return handleControllerError(res, 'OneDriveFolderController.saveCaFolder', error, 500);
    }
  }

  /**
   * API: List Root OneDrive Folders (Admin Only)
   * GET /onedrive/folders
   */
  async listRootFolders(req, res) {
    try {
      const result = await onedriveAdminService.listFolders({
        folderId: 'root',
        cursor: req.query?.cursor || null,
      });
      return sendSuccess(res, 200, 'OneDrive root folders retrieved successfully', result);
    } catch (error) {
      return handleControllerError(res, 'OneDriveFolderController.listRootFolders', error, 500);
    }
  }

  /**
   * API: List Child OneDrive Folders (Admin Only)
   * GET /onedrive/folders/:folderId/children
   */
  async listChildFolders(req, res) {
    try {
      const result = await onedriveAdminService.listFolders({
        folderId: req.params.folderId,
        cursor: req.query?.cursor || null,
      });
      return sendSuccess(res, 200, 'OneDrive child folders retrieved successfully', result);
    } catch (error) {
      return handleControllerError(res, 'OneDriveFolderController.listChildFolders', error, 500);
    }
  }
}

module.exports = new OneDriveFolderController();
