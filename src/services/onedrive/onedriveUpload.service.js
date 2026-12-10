const axios = require('axios');
const { GRAPH_BASE_URL, withRetry } = require('./onedriveGraph.client');

const SIMPLE_UPLOAD_LIMIT_BYTES = 4 * 1024 * 1024; // 4 MB Microsoft Graph limit for PUT .../content
const UPLOAD_CHUNK_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB (multiple of 320 KiB) for createUploadSession

/**
 * Handles small (<= 4 MB) and large (> 4 MB) chunked file uploads to Admin OneDrive.
 */
class OneDriveUploadService {
  async uploadFileToFolder({ accessToken, folderId, fileName, mimeType, buffer }) {
    if (!buffer || !Buffer.isBuffer(buffer)) {
      const err = new Error('File buffer is required for OneDrive upload.');
      err.statusCode = 400;
      throw err;
    }

    const sanitizedFileName = (fileName || 'invoice.pdf').replace(/[/\\?%*:|"<>]/g, '_');
    const encodedFileName = encodeURIComponent(sanitizedFileName);

    if (buffer.length <= SIMPLE_UPLOAD_LIMIT_BYTES) {
      const uploadUrl = `${GRAPH_BASE_URL}/me/drive/items/${folderId}:/${encodedFileName}:/content`;
      try {
        const response = await withRetry(() =>
          axios.put(uploadUrl, buffer, {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': mimeType || 'application/octet-stream',
            },
            maxBodyLength: Infinity,
            maxContentLength: Infinity,
          })
        );
        const item = response.data;
        return {
          id: item.id,
          name: item.name,
          webUrl: item.webUrl || null,
          downloadUrl: item['@microsoft.graph.downloadUrl'] || null,
        };
      } catch (err) {
        throw new Error(
          err.response?.data?.error?.message || 'Failed to upload invoice to Microsoft OneDrive.'
        );
      }
    }

    const sessionUrl = `${GRAPH_BASE_URL}/me/drive/items/${folderId}:/${encodedFileName}:/createUploadSession`;
    let uploadUrl;
    try {
      const sessionRes = await withRetry(() =>
        axios.post(
          sessionUrl,
          { item: { '@microsoft.graph.conflictBehavior': 'rename', name: sanitizedFileName } },
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
          }
        )
      );
      uploadUrl = sessionRes.data.uploadUrl;
    } catch (err) {
      throw new Error(
        err.response?.data?.error?.message || 'Failed to create OneDrive upload session.'
      );
    }

    const totalSize = buffer.length;
    let offset = 0;
    let finalItem = null;

    while (offset < totalSize) {
      const end = Math.min(offset + UPLOAD_CHUNK_SIZE_BYTES, totalSize);
      const chunk = buffer.subarray(offset, end);
      const contentRange = `bytes ${offset}-${end - 1}/${totalSize}`;

      const chunkRes = await withRetry(() =>
        axios.put(uploadUrl, chunk, {
          headers: {
            'Content-Length': chunk.length,
            'Content-Range': contentRange,
          },
          maxBodyLength: Infinity,
          maxContentLength: Infinity,
        })
      );

      if (chunkRes.data?.id) {
        finalItem = chunkRes.data;
      }
      offset = end;
    }

    if (!finalItem) {
      throw new Error('OneDrive chunked upload completed without returning item metadata.');
    }

    return {
      id: finalItem.id,
      name: finalItem.name,
      webUrl: finalItem.webUrl || null,
      downloadUrl: finalItem['@microsoft.graph.downloadUrl'] || null,
    };
  }
}

module.exports = new OneDriveUploadService();
