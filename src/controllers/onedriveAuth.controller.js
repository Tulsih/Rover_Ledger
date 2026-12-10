const onedriveAdminService = require('../services/onedriveAdmin.service');
const cryptoUtil = require('../utils/crypto.util');
const { env } = require('../configs/env');
const { sendSuccess, sendError, handleControllerError } = require('../utils/response.util');
const logger = require('../utils/logger.util');

/**
 * Controller for Microsoft OneDrive OAuth & Admin CA Connection Management
 */
class OneDriveAuthController {
  /**
   * API: Start Microsoft OneDrive OAuth Connection (Admin Only)
   * GET /auth/onedrive/connect
   */
  async connect(req, res) {
    try {
      const caEmail = req.query?.caEmail || env.caEmailDefault;
      const stateObj = {
        caEmail,
        adminUserId: req.user?.UserId || null,
        adminEmail: req.user?.Email || null,
        timestamp: Date.now(),
      };
      
      const authUrl = onedriveAdminService.getAuthorizationUrl(stateObj);

      if (req.query?.redirect === 'false' || req.headers.accept === 'application/json') {
        return sendSuccess(res, 200, 'Microsoft OneDrive authorization URL generated', { authUrl });
      }

      return res.redirect(authUrl);
    } catch (error) {
      return handleControllerError(res, 'OneDriveAuthController.connect', error, 500);
    }
  }

  /**
   * API: Handle Microsoft OneDrive OAuth Callback
   * GET /auth/onedrive/callback
   */
  async callback(req, res) {
    try {
      const code = req.query?.code || req.body?.code;
      const error = req.query?.error || req.body?.error;
      const errorDescription = req.query?.error_description || req.body?.error_description;

      if (error) {
        return sendError(
          res,
          400,
          `Microsoft OneDrive authorization was denied or failed: ${errorDescription || error}`
        );
      }

      if (!code) {
        return sendError(res, 400, 'Missing authorization code from Microsoft.');
      }

      let caEmail = env.caEmailDefault;
      let adminUserId = null;
      if (req.query?.state) {
        try {
          const parsed = JSON.parse(req.query.state);
          if (parsed?.caEmail) caEmail = parsed.caEmail;
          if (parsed?.adminUserId) adminUserId = parsed.adminUserId;
        } catch {
          // Plain string state, ignore
        }
      }
      if (req.query?.caEmail || req.body?.caEmail) {
        caEmail = req.query.caEmail || req.body.caEmail;
      }

      const { accessToken, refreshToken, email, driveId } =
        await onedriveAdminService.exchangeCodeForTokens(code);

      if (!refreshToken) {
        return sendError(
          res,
          400,
          'Microsoft did not return a refresh token. Ensure offline_access scope is granted.'
        );
      }

      const encryptedRefreshToken = cryptoUtil.encryptToken(refreshToken);
      await onedriveAdminService.saveConnection({
        email,
        driveId,
        encryptedRefreshToken,
        caEmail,
        updatedBy: adminUserId,
      });

      // Auto-discover existing main CA folder (read-only) without creating folders at Root
      try {
        await onedriveAdminService.autoDiscoverExistingMainFolder(accessToken);
      } catch (discoverErr) {
        logger.warn(`[OneDrive Auto-Discovery Warning]: ${discoverErr.message}`);
      }

      const isBrowser = (req.headers.accept && req.headers.accept.includes('text/html')) || !req.headers.accept;
      if (isBrowser) {
        return res.status(200).send(`
          <!DOCTYPE html>
          <html>
            <head>
              <meta charset="utf-8" />
              <title>Microsoft OneDrive Connected - Rover Ledger</title>
              <meta name="viewport" content="width=device-width, initial-scale=1.0" />
              <style>
                body {
                  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
                  background-color: #f8fafc;
                  display: flex;
                  align-items: center;
                  justify-content: center;
                  min-height: 100vh;
                  margin: 0;
                  padding: 20px;
                }
                .card {
                  background: white;
                  padding: 40px;
                  border-radius: 12px;
                  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);
                  max-width: 480px;
                  text-align: center;
                }
                h1 { color: #0f172a; font-size: 24px; margin-bottom: 12px; }
                p { color: #475569; font-size: 16px; line-height: 1.5; margin-bottom: 24px; }
                .email { font-weight: 600; color: #2563eb; }
                .badge {
                  display: inline-block;
                  background-color: #dcfce7;
                  color: #15803d;
                  padding: 6px 12px;
                  border-radius: 9999px;
                  font-weight: 600;
                  font-size: 14px;
                  margin-bottom: 16px;
                }
              </style>
            </head>
            <body>
              <div class="card">
                <div class="badge">✓ Connected</div>
                <h1>Microsoft OneDrive Connected</h1>
                <p>
                  Rover Ledger is now connected to <span class="email">${email}</span>.<br />
                  Invoices will be shared with CA (<span class="email">${caEmail}</span>).
                </p>
                <p style="font-size: 14px; color: #94a3b8;">
                  You may close this tab and return to the Rover Ledger app.
                </p>
              </div>
            </body>
          </html>
        `);
      }

      return sendSuccess(res, 200, 'Company Microsoft OneDrive connected successfully', {
        microsoftEmail: email,
        driveId,
        caEmail,
        isConnected: true,
      });
    } catch (error) {
      return handleControllerError(res, 'OneDriveAuthController.callback', error, 500);
    }
  }

  /**
   * API: Get Microsoft OneDrive Connection Status
   * GET /auth/onedrive/status
   */
  async getStatus(req, res) {
    try {
      const status = await onedriveAdminService.getConnectionStatus();
      return sendSuccess(res, 200, 'Microsoft OneDrive connection status retrieved', status);
    } catch (error) {
      return handleControllerError(res, 'OneDriveAuthController.getStatus', error, 500);
    }
  }

  /**
   * API: Disconnect Microsoft OneDrive (Admin Only)
   * POST /auth/onedrive/disconnect
   */
  async disconnect(req, res) {
    try {
      await onedriveAdminService.disconnect(req.user?.UserId || null);
      return sendSuccess(res, 200, 'Microsoft OneDrive disconnected successfully');
    } catch (error) {
      return handleControllerError(res, 'OneDriveAuthController.disconnect', error, 500);
    }
  }
}

module.exports = new OneDriveAuthController();
