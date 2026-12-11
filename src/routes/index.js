const express = require('express');
const router = express.Router();

const authRoutes = require('./auth.routes');
// const googleAuthRoutes = require('./googleAuth.routes'); // Commented out after OneDrive migration
const onedriveAuthRoutes = require('./onedriveAuth.routes');
const onedriveFolderRoutes = require('./onedriveFolder.routes');
const mobileUpdateRoutes = require('./mobileUpdate.routes');
const userRoutes = require('./user.routes');
const documentRoutes = require('./document.routes');

/**
 * Main API Router
 */

// Mount Auth routes under /auth
router.use('/auth', authRoutes);

// Legacy Google Auth & Drive routes (Commented out after OneDrive migration)
// router.use('/auth/google', googleAuthRoutes);
// router.use('/api/google', googleAuthRoutes);

// Mount Microsoft OneDrive Admin OAuth & Status routes under /auth/onedrive and /api/onedrive alias
router.use('/auth/onedrive', onedriveAuthRoutes);
router.use('/api/onedrive', onedriveAuthRoutes);

// Mount Microsoft OneDrive Folder Navigation & Picker routes under /onedrive
router.use('/onedrive', onedriveFolderRoutes);

// Mount Mobile App Auto-Update routes under /api/mobile/updates
router.use('/api/mobile/updates', mobileUpdateRoutes);

// Mount User routes under /users
router.use('/users', userRoutes);

// Mount Document routes under /documents
router.use('/documents', documentRoutes);

module.exports = router;
