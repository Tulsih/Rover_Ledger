const express = require('express');
const router = express.Router();
const mobileUpdateController = require('../controllers/mobileUpdate.controller');
const { authenticateToken } = require('../middlewares/auth.middleware');
const { requireRole } = require('../middlewares/role.middleware');
const { Role } = require('../enums');

/**
 * Mobile App Auto-Update Routes
 * Base mount point: /api/mobile/updates
 */

// 1. Check latest eligible Android release & compare build numbers
router.get(
  '/latest',
  authenticateToken,
  requireRole(Role.ADMIN, Role.USER),
  mobileUpdateController.getLatestUpdate.bind(mobileUpdateController)
);

// 2. Stream latest Rover-Ledger.apk binary directly to authorized employee
router.get(
  '/download',
  authenticateToken,
  requireRole(Role.ADMIN, Role.USER),
  mobileUpdateController.downloadLatestApk.bind(mobileUpdateController)
);

module.exports = router;
