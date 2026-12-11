const crypto = require('crypto');
const githubReleaseService = require('../services/githubRelease.service');
const { handleControllerError } = require('../utils/response.util');
const logger = require('../utils/logger.util');

/**
 * Controller for Mobile App Auto-Update Check & APK Streaming
 */
class MobileUpdateController {
  /**
   * GET /api/mobile/updates/latest
   * Query: platform, currentVersion, currentBuildNumber, refresh (optional)
   */
  async getLatestUpdate(req, res) {
    try {
      const { platform, currentVersion, currentBuildNumber, refresh } = req.query || {};
      const forceRefresh = String(refresh || '').toLowerCase() === 'true';

      const result = await githubReleaseService.checkForUpdate({
        platform,
        currentVersion,
        currentBuildNumber,
        forceRefresh,
      });

      return res.status(200).json(result);
    } catch (error) {
      return handleControllerError(res, 'MobileUpdateController.getLatestUpdate', error, 500);
    }
  }

  /**
   * GET /api/mobile/updates/download
   * Query: platform=android
   */
  async downloadLatestApk(req, res) {
    let upstreamStream = null;

    try {
      const { platform, refresh } = req.query || {};
      const forceRefresh = String(refresh || '').toLowerCase() === 'true';

      const { stream, contentLength, version, buildNumber, expectedSha256 } =
        await githubReleaseService.getApkDownloadStream(platform, forceRefresh);

      upstreamStream = stream;

      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', 'attachment; filename="Rover-Ledger.apk"');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-App-Version', String(version));
      res.setHeader('X-App-Build-Number', String(buildNumber));
      if (contentLength) {
        res.setHeader('Content-Length', String(contentLength));
      }
      if (expectedSha256) {
        res.setHeader('X-Checksum-SHA256', expectedSha256);
      }

      const hash = expectedSha256 ? crypto.createHash('sha256') : null;
      let streamAborted = false;

      // Clean up upstream GitHub stream if the mobile client disconnects mid-download
      res.on('close', () => {
        if (!res.writableEnded && upstreamStream && !upstreamStream.destroyed) {
          streamAborted = true;
          upstreamStream.destroy();
          logger.warn('[MobileUpdateController.downloadLatestApk] Client disconnected mid-download; destroyed upstream stream.');
        }
      });

      if (hash) {
        upstreamStream.on('data', (chunk) => {
          hash.update(chunk);
        });
      }

      upstreamStream.on('error', (streamErr) => {
        logger.error(`[MobileUpdateController.downloadLatestApk] Stream error: ${streamErr.message}`);
        if (!res.headersSent) {
          return handleControllerError(res, 'MobileUpdateController.downloadLatestApk', streamErr, 502);
        }
        res.destroy(streamErr);
      });

      upstreamStream.on('end', () => {
        if (hash && !streamAborted) {
          const actualSha256 = hash.digest('hex');
          if (actualSha256 !== expectedSha256) {
            logger.error(
              `[MobileUpdateController.downloadLatestApk] SHA-256 mismatch! expected=${expectedSha256} actual=${actualSha256}`
            );
            if (!res.writableEnded) {
              res.destroy(new Error('APK integrity verification failed.'));
            }
          }
        }
      });

      return upstreamStream.pipe(res);
    } catch (error) {
      if (upstreamStream && !upstreamStream.destroyed) {
        upstreamStream.destroy();
      }
      if (!res.headersSent) {
        return handleControllerError(res, 'MobileUpdateController.downloadLatestApk', error, 500);
      }
      return res.destroy(error);
    }
  }
}

module.exports = new MobileUpdateController();
