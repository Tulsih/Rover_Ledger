const express = require('express');
const router = express.Router();
const onedriveAuthController = require('../controllers/onedriveAuth.controller');
const { authenticateToken } = require('../middlewares/auth.middleware');
const { requireAdmin } = require('../middlewares/role.middleware');

/**
 * Microsoft OneDrive Admin OAuth & Status Routes
 * Base mount point: /auth/onedrive (and /api/onedrive)
 */

// 1. Initiate Microsoft OneDrive OAuth connection flow (Admin Only)
router.get('/connect', authenticateToken, requireAdmin, onedriveAuthController.connect);

// 2. Microsoft OAuth callback handler
router.get('/callback', onedriveAuthController.callback);

// 3. Connection status
router.get('/status', onedriveAuthController.getStatus);

// 4. Disconnect Microsoft OneDrive (Admin Only)
router.post('/disconnect', authenticateToken, requireAdmin, onedriveAuthController.disconnect);

module.exports = router;
