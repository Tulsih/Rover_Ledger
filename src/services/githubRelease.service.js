const axios = require('axios');
const { env } = require('../configs/env');
const logger = require('../utils/logger.util');
const { BadRequestException, AppError } = require('../exceptions/appError');

const GITHUB_API_BASE = 'https://api.github.com';
const SUPPORTED_PLATFORMS = Object.freeze(['android']);
const METADATA_ASSET_NAME = 'release.json';
const APK_ASSET_NAME = 'Rover-Ledger.apk';
const SEMVER_REGEX = /^\d+\.\d+\.\d+$/;

/**
 * Service for retrieving, validating, caching, and streaming Android releases
 * from a private GitHub repository without exposing credentials or URLs.
 */
class GitHubReleaseService {
  constructor() {
    this._cache = null;
    this._inFlightFetch = null;
  }

  /**
   * Auth provider seam — isolates PAT authentication so migrating to a
   * GitHub App installation token later only requires updating this method.
   * @returns {Promise<Record<string, string>>}
   */
  async _getGitHubHeaders(accept = 'application/vnd.github+json') {
    if (!env.githubReleaseToken) {
      throw new AppError('App update service is not configured.', 503, 'UPDATE_SERVICE_UNCONFIGURED');
    }
    return {
      Authorization: `Bearer ${env.githubReleaseToken}`,
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Rover-Ledger-Backend',
    };
  }

  /**
   * Maps upstream GitHub HTTP errors into safe, non-leaking AppError instances.
   */
  _mapGitHubError(error, contextTag) {
    if (error instanceof AppError) {
      return error;
    }

    const status = error.response?.status;
    const remaining = error.response?.headers?.['x-ratelimit-remaining'];
    logger.error({ status, context: contextTag }, `[GitHubReleaseService] Upstream error: ${error.message}`);

    if (status === 404) {
      return new AppError('No eligible application release found.', 404, 'NO_ELIGIBLE_RELEASE');
    }
    if (status === 401) {
      return new AppError('Update provider authentication failed.', 502, 'GITHUB_AUTH_FAILED');
    }
    if (status === 403 && remaining === '0') {
      return new AppError('Update service is temporarily rate-limited. Please try again later.', 503, 'GITHUB_RATE_LIMITED');
    }
    if (status === 429) {
      return new AppError('Update service is temporarily rate-limited. Please try again later.', 503, 'GITHUB_RATE_LIMITED');
    }
    if (status === 403) {
      return new AppError('Update provider authorization failed.', 502, 'GITHUB_AUTH_FAILED');
    }

    return new AppError('Update service is temporarily unavailable.', 503, 'GITHUB_UNAVAILABLE');
  }

  /**
   * Validates query parameters for update check.
   */
  validateCheckParams({ platform, currentVersion, currentBuildNumber }) {
    const normalizedPlatform = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
    if (!normalizedPlatform || !SUPPORTED_PLATFORMS.includes(normalizedPlatform)) {
      throw new BadRequestException(
        `Unsupported or missing platform. Supported platforms: ${SUPPORTED_PLATFORMS.join(', ')}.`,
        'UNSUPPORTED_PLATFORM'
      );
    }

    const cleanVersion = typeof currentVersion === 'string' ? currentVersion.trim() : '';
    if (!cleanVersion || !SEMVER_REGEX.test(cleanVersion)) {
      throw new BadRequestException(
        'Invalid or missing currentVersion. Expected semantic version format (e.g. 1.0.0).',
        'INVALID_CURRENT_VERSION'
      );
    }

    const parsedBuild = Number(currentBuildNumber);
    if (
      currentBuildNumber === undefined ||
      currentBuildNumber === null ||
      currentBuildNumber === '' ||
      !Number.isInteger(parsedBuild) ||
      parsedBuild <= 0
    ) {
      throw new BadRequestException(
        'Invalid or missing currentBuildNumber. Must be a positive integer.',
        'INVALID_BUILD_NUMBER'
      );
    }

    return {
      platform: normalizedPlatform,
      currentVersion: cleanVersion,
      currentBuildNumber: parsedBuild,
    };
  }

  /**
   * Validates platform parameter for download endpoint.
   */
  validatePlatformParam(platform) {
    const normalized = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
    if (!normalized || !SUPPORTED_PLATFORMS.includes(normalized)) {
      throw new BadRequestException(
        `Unsupported or missing platform. Supported platforms: ${SUPPORTED_PLATFORMS.join(', ')}.`,
        'UNSUPPORTED_PLATFORM'
      );
    }
    return normalized;
  }

  /**
   * Parses and validates `release.json` metadata.
   */
  parseAndValidateMetadata(rawMetadata) {
    let data = rawMetadata;
    if (typeof rawMetadata === 'string') {
      try {
        data = JSON.parse(rawMetadata);
      } catch {
        throw new AppError('Release metadata is malformed JSON.', 502, 'INVALID_RELEASE_METADATA');
      }
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new AppError('Release metadata must be a JSON object.', 502, 'INVALID_RELEASE_METADATA');
    }

    const platform = typeof data.platform === 'string' ? data.platform.trim().toLowerCase() : '';
    if (!SUPPORTED_PLATFORMS.includes(platform)) {
      throw new AppError('Release metadata has unsupported platform.', 502, 'INVALID_RELEASE_METADATA');
    }

    const version = typeof data.version === 'string' ? data.version.trim() : '';
    if (!version || !SEMVER_REGEX.test(version)) {
      throw new AppError('Release metadata has invalid version format.', 502, 'INVALID_RELEASE_METADATA');
    }

    const buildNumber = Number(data.buildNumber);
    if (!Number.isInteger(buildNumber) || buildNumber <= 0) {
      throw new AppError('Release metadata has invalid buildNumber.', 502, 'INVALID_RELEASE_METADATA');
    }

    if (typeof data.mandatory !== 'boolean') {
      throw new AppError('Release metadata mandatory flag must be a boolean.', 502, 'INVALID_RELEASE_METADATA');
    }

    const releaseNotes = typeof data.releaseNotes === 'string' ? data.releaseNotes : '';

    return {
      platform,
      version,
      buildNumber,
      mandatory: data.mandatory,
      releaseNotes,
    };
  }

  /**
   * Extracts trusted SHA-256 hex digest from GitHub release asset metadata if present.
   */
  extractTrustedSha256(apkAsset) {
    const digest = apkAsset?.digest;
    if (typeof digest !== 'string') return null;
    const match = digest.trim().match(/^sha256:([0-9a-f]{64})$/i);
    return match ? match[1].toLowerCase() : null;
  }

  /**
   * Clears in-memory release metadata cache (useful for tests or manual refresh).
   */
  clearCache() {
    this._cache = null;
    this._inFlightFetch = null;
  }

  /**
   * Retrieves and caches the latest eligible published GitHub release,
   * including parsed `release.json` and `Rover-Ledger.apk` asset reference.
   */
  async getLatestEligibleRelease(forceRefresh = false) {
    const ttlMs = Math.max(5, env.githubReleaseCacheTtlSeconds || 60) * 1000;
    const now = Date.now();

    if (!forceRefresh && this._cache && now - this._cache.fetchedAt < ttlMs) {
      return this._cache;
    }

    if (this._inFlightFetch) {
      return this._inFlightFetch;
    }

    this._inFlightFetch = this._fetchLatestReleaseFromGitHub()
      .then((entry) => {
        this._cache = entry;
        return entry;
      })
      .finally(() => {
        this._inFlightFetch = null;
      });

    return this._inFlightFetch;
  }

  async _fetchLatestReleaseFromGitHub() {
    const owner = env.githubOwner;
    const repo = env.githubRepository;
    const releaseUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;

    let release;
    try {
      const headers = await this._getGitHubHeaders('application/vnd.github+json');
      const res = await axios.get(releaseUrl, { headers, timeout: 15000 });
      release = res.data;
    } catch (error) {
      throw this._mapGitHubError(error, 'fetchLatestRelease');
    }

    if (!release || release.draft || release.prerelease) {
      throw new AppError('No eligible published release found.', 404, 'NO_ELIGIBLE_RELEASE');
    }

    const assets = Array.isArray(release.assets) ? release.assets : [];
    const metadataAsset = assets.find((asset) => asset?.name === METADATA_ASSET_NAME);
    if (!metadataAsset || !metadataAsset.url) {
      throw new AppError('Release metadata asset (release.json) is missing.', 502, 'MISSING_METADATA_ASSET');
    }

    const apkAsset = assets.find((asset) => asset?.name === APK_ASSET_NAME);
    if (!apkAsset || !apkAsset.url) {
      throw new AppError('Release APK asset (Rover-Ledger.apk) is missing.', 502, 'MISSING_APK_ASSET');
    }

    // Download release.json via authenticated GitHub asset API
    let rawMetadata;
    try {
      const assetHeaders = await this._getGitHubHeaders('application/octet-stream');
      const metaRes = await axios.get(metadataAsset.url, {
        headers: assetHeaders,
        maxRedirects: 5,
        timeout: 15000,
        responseType: 'text',
        transformResponse: [(data) => data],
      });
      rawMetadata = metaRes.data;
    } catch (error) {
      throw this._mapGitHubError(error, 'fetchReleaseMetadata');
    }

    const metadata = this.parseAndValidateMetadata(rawMetadata);

    return {
      releaseId: release.id,
      tagName: release.tag_name,
      metadata,
      apkAsset: {
        id: apkAsset.id,
        name: apkAsset.name,
        size: apkAsset.size || null,
        url: apkAsset.url,
        sha256: this.extractTrustedSha256(apkAsset),
      },
      fetchedAt: Date.now(),
    };
  }

  /**
   * Evaluates whether an installed Android build requires or has an available update.
   */
  async checkForUpdate({ platform, currentVersion, currentBuildNumber, forceRefresh = false }) {
    const validated = this.validateCheckParams({ platform, currentVersion, currentBuildNumber });
    const release = await this.getLatestEligibleRelease(forceRefresh);
    const { metadata } = release;

    if (metadata.platform !== validated.platform) {
      throw new AppError('No eligible release found for the requested platform.', 404, 'NO_ELIGIBLE_RELEASE');
    }

    // Primary comparison uses numeric Android buildNumber / versionCode
    const updateAvailable = metadata.buildNumber > validated.currentBuildNumber;
    const mandatory = updateAvailable ? metadata.mandatory : false;

    return {
      success: true,
      updateAvailable,
      mandatory,
      currentVersion: validated.currentVersion,
      currentBuildNumber: validated.currentBuildNumber,
      latestVersion: metadata.version,
      latestBuildNumber: metadata.buildNumber,
      releaseNotes: updateAvailable ? metadata.releaseNotes : '',
      downloadUrl: updateAvailable ? `/api/mobile/updates/download?platform=${validated.platform}` : null,
    };
  }

  /**
   * Opens a streaming download for `Rover-Ledger.apk` from the latest eligible GitHub release.
   */
  async getApkDownloadStream(platform, forceRefresh = false) {
    const validatedPlatform = this.validatePlatformParam(platform);
    const release = await this.getLatestEligibleRelease(forceRefresh);

    if (release.metadata.platform !== validatedPlatform) {
      throw new AppError('No eligible APK release found for the requested platform.', 404, 'NO_ELIGIBLE_RELEASE');
    }

    try {
      const headers = await this._getGitHubHeaders('application/octet-stream');
      const response = await axios.get(release.apkAsset.url, {
        headers,
        responseType: 'stream',
        maxRedirects: 5,
        timeout: 60000,
      });

      return {
        stream: response.data,
        contentLength: response.headers['content-length'] || release.apkAsset.size || null,
        version: release.metadata.version,
        buildNumber: release.metadata.buildNumber,
        expectedSha256: release.apkAsset.sha256,
      };
    } catch (error) {
      throw this._mapGitHubError(error, 'streamApkAsset');
    }
  }
}

module.exports = new GitHubReleaseService();
