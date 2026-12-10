const axios = require('axios');
const { env } = require('../../configs/env');
const settingRepository = require('../../repositories/setting.repository');
const logger = require('../../utils/logger.util');
const { GRAPH_BASE_URL, SETTING_KEYS, withRetry } = require('./onedriveGraph.client');

/**
 * Handles Microsoft Graph folder permission checks and Read-only CA invitations.
 */
class OneDriveShareService {
  async ensureFolderSharedWithCa({ accessToken, folderId, folderPath, caEmail }) {
    const targetCaEmail = (
      caEmail || (await settingRepository.get(SETTING_KEYS.CA_EMAIL, env.caEmailDefault))
    )
      .trim()
      .toLowerCase();

    if (!targetCaEmail) {
      throw new Error('CA Outlook email is not configured.');
    }

    const shareSettingKey = `onedrive.shared.${folderPath}.${targetCaEmail}`;
    const alreadyMarkedShared = await settingRepository.getBoolean(shareSettingKey, false);
    if (alreadyMarkedShared) {
      return { invited: false, caEmail: targetCaEmail };
    }

    try {
      const permRes = await withRetry(() =>
        axios.get(`${GRAPH_BASE_URL}/me/drive/items/${folderId}/permissions`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })
      );

      const permissions = permRes.data?.value || [];
      const hasReadPerm = permissions.some((perm) => {
        const roles = (perm.roles || []).map((r) => r.toLowerCase());
        const emails = [
          perm.grantedToV2?.user?.email,
          perm.grantedTo?.user?.email,
          perm.invitation?.email,
        ]
          .filter(Boolean)
          .map((e) => e.toLowerCase());
        return (
          emails.includes(targetCaEmail) &&
          (roles.includes('read') || roles.includes('write') || roles.includes('owner'))
        );
      });

      if (hasReadPerm) {
        await settingRepository.set(shareSettingKey, 'true', { category: 'onedrive_sharing' });
        return { invited: false, caEmail: targetCaEmail };
      }
    } catch (permErr) {
      logger.warn(`[OneDrive Permissions Check Warning] ${folderPath}: ${permErr.message}`);
    }

    try {
      await withRetry(() =>
        axios.post(
          `${GRAPH_BASE_URL}/me/drive/items/${folderId}/invite`,
          {
            requireSignIn: true,
            sendInvitation: true,
            roles: ['read'],
            recipients: [{ email: targetCaEmail }],
            message: `Rover Ledger has shared the '${folderPath}' invoice folder with you.`,
          },
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
          }
        )
      );

      await settingRepository.set(shareSettingKey, 'true', { category: 'onedrive_sharing' });
      logger.info(`🤝 Shared OneDrive folder '${folderPath}' (${folderId}) with CA: ${targetCaEmail} (read)`);
      return { invited: true, caEmail: targetCaEmail };
    } catch (inviteErr) {
      const msg = inviteErr.response?.data?.error?.message || inviteErr.message;
      logger.error({ error: inviteErr.response?.data || msg }, `[OneDrive Invite Error] ${folderPath}`);
      throw new Error(`Failed to share OneDrive folder '${folderPath}' with CA (${targetCaEmail}): ${msg}`);
    }
  }
}

module.exports = new OneDriveShareService();
