const express = require('express');
const router = express.Router();
const onedriveFolderController = require('../controllers/onedriveFolder.controller');
const { authenticateToken } = require('../middlewares/auth.middleware');
const { requireAdmin } = require('../middlewares/role.middleware');

/**
 * Microsoft OneDrive Folder Navigation & Picker Proxy Routes (Admin Only)
 * Base mount point: /onedrive
 */

// 1. Get saved (or resolved RTH/TRS) CA folder webUrl
router.get('/ca-folder', authenticateToken, requireAdmin, onedriveFolderController.getCaFolder);

// 2. Save dynamically selected CA folder
router.put('/ca-folder', authenticateToken, requireAdmin, onedriveFolderController.saveCaFolder);

// 3. List root OneDrive folders
router.get('/folders', authenticateToken, requireAdmin, onedriveFolderController.listRootFolders);

// 4. List child OneDrive folders (supports ?cursor= pagination)
router.get('/folders/:folderId/children', authenticateToken, requireAdmin, onedriveFolderController.listChildFolders);

module.exports = router;
