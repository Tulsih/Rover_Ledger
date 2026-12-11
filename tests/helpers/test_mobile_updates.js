const http = require('http');
const crypto = require('crypto');
const { Readable } = require('stream');
const axios = require('axios');
const app = require('../../src/app');
const { env } = require('../../src/configs/env');
const { Role } = require('../../src/enums');
const { generateAccessToken } = require('../../src/utils/jwt.util');
const githubReleaseService = require('../../src/services/githubRelease.service');

async function runMobileUpdateTests() {
  console.log('🧪 Starting Rover Ledger Mobile Auto-Update API Test Suite...\n');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(5009, resolve));
  const baseUrl = 'http://localhost:5009';

  const makeRequest = (path, token = null, asBuffer = false) => {
    return new Promise((resolve, reject) => {
      const url = new URL(path, baseUrl);
      const headers = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const req = http.request(url, { method: 'GET', headers }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (asBuffer) {
            resolve({ status: res.statusCode, headers: res.headers, buffer: buf });
            return;
          }
          try {
            resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(buf.toString('utf8')) });
          } catch {
            resolve({ status: res.statusCode, headers: res.headers, raw: buf.toString('utf8') });
          }
        });
      });
      req.on('error', reject);
      req.end();
    });
  };

  const origAxiosGet = axios.get;
  const origToken = env.githubReleaseToken;

  try {
    env.githubReleaseToken = 'test_pat_secret_never_leak';

    const employeeToken = generateAccessToken({
      UserId: '11111111-2222-3333-4444-555555555555',
      Email: 'employee@roverledger.com',
      Role: Role.USER,
    });

    // 1. Unit tests: metadata parser & SHA-256 extractor
    console.log('1️⃣ Testing release.json parser & SHA-256 digest extraction...');
    const validMeta = githubReleaseService.parseAndValidateMetadata(
      JSON.stringify({
        platform: 'android',
        version: '1.0.1',
        buildNumber: 3,
        mandatory: true,
        releaseNotes: 'Bug fixes.',
      })
    );
    if (validMeta.version !== '1.0.1' || validMeta.buildNumber !== 3 || validMeta.mandatory !== true) {
      throw new Error('Failed to parse valid release.json');
    }

    let invalidMetaCaught = false;
    try {
      githubReleaseService.parseAndValidateMetadata('{bad json');
    } catch (e) {
      invalidMetaCaught = e.code === 'INVALID_RELEASE_METADATA';
    }
    if (!invalidMetaCaught) throw new Error('Expected INVALID_RELEASE_METADATA for malformed JSON');

    const sampleApkPayload = Buffer.from('FAKE_ANDROID_APK_BINARY_CONTENT_1234567890');
    const sampleSha256 = crypto.createHash('sha256').update(sampleApkPayload).digest('hex');
    if (githubReleaseService.extractTrustedSha256({ digest: `sha256:${sampleSha256}` }) !== sampleSha256) {
      throw new Error('Failed to extract trusted sha256 digest');
    }
    console.log('   ✅ Metadata parser & SHA-256 extractor passed.\n');

    // 2. Authentication & Query Validation
    console.log('2️⃣ Testing Authentication & Parameter Validation...');
    const unauthLatest = await makeRequest('/api/mobile/updates/latest?platform=android&currentVersion=1.0.0&currentBuildNumber=2');
    if (unauthLatest.status !== 401) throw new Error(`Expected 401, got ${unauthLatest.status}`);

    const unauthDownload = await makeRequest('/api/mobile/updates/download?platform=android');
    if (unauthDownload.status !== 401) throw new Error(`Expected 401 on download, got ${unauthDownload.status}`);

    const badPlatform = await makeRequest('/api/mobile/updates/latest?platform=ios&currentVersion=1.0.0&currentBuildNumber=2', employeeToken);
    if (badPlatform.status !== 400) throw new Error(`Expected 400 for unsupported platform, got ${badPlatform.status}`);

    const badBuild = await makeRequest('/api/mobile/updates/latest?platform=android&currentVersion=1.0.0&currentBuildNumber=abc', employeeToken);
    if (badBuild.status !== 400) throw new Error(`Expected 400 for invalid buildNumber, got ${badBuild.status}`);
    console.log('   ✅ Authentication & query validation passed.\n');

    // 3. Mock GitHub Release & Test Update Available / Up-to-Date / Caching
    console.log('3️⃣ Testing Update Check (Available, Up-to-Date, and Cache Hit)...');
    let githubApiCalls = 0;
    githubReleaseService.clearCache();

    axios.get = async (url, config) => {
      githubApiCalls += 1;
      if (url.endsWith('/releases/latest')) {
        return {
          data: {
            id: 9001,
            tag_name: 'PROD-1.0.1',
            draft: false,
            prerelease: false,
            assets: [
              { id: 10, name: 'other.txt', url: 'https://api.github.com/repos/vedant-techrover/Rover-Ledger/releases/assets/10' },
              {
                id: 11,
                name: 'Rover-Ledger.apk',
                size: sampleApkPayload.length,
                digest: `sha256:${sampleSha256}`,
                url: 'https://api.github.com/repos/vedant-techrover/Rover-Ledger/releases/assets/11',
              },
              {
                id: 12,
                name: 'release.json',
                url: 'https://api.github.com/repos/vedant-techrover/Rover-Ledger/releases/assets/12',
              },
            ],
          },
        };
      }
      if (url.endsWith('/assets/12')) {
        return {
          data: JSON.stringify({
            platform: 'android',
            version: '1.0.1',
            buildNumber: 3,
            mandatory: true,
            releaseNotes: 'Bug fixes and performance improvements.',
          }),
        };
      }
      if (url.endsWith('/assets/11') && config?.responseType === 'stream') {
        return {
          headers: { 'content-length': String(sampleApkPayload.length) },
          data: Readable.from([sampleApkPayload.subarray(0, 15), sampleApkPayload.subarray(15)]),
        };
      }
      throw new Error(`Unexpected URL in mock: ${url}`);
    };

    const updateAvailableRes = await makeRequest(
      '/api/mobile/updates/latest?platform=android&currentVersion=1.0.0&currentBuildNumber=2',
      employeeToken
    );
    if (
      updateAvailableRes.status !== 200 ||
      updateAvailableRes.data.updateAvailable !== true ||
      updateAvailableRes.data.mandatory !== true ||
      updateAvailableRes.data.latestBuildNumber !== 3 ||
      updateAvailableRes.data.downloadUrl !== '/api/mobile/updates/download?platform=android'
    ) {
      throw new Error(`Unexpected updateAvailable response: ${JSON.stringify(updateAvailableRes.data)}`);
    }

    // Second call should hit cache (no extra GitHub calls)
    const upToDateRes = await makeRequest(
      '/api/mobile/updates/latest?platform=android&currentVersion=1.0.1&currentBuildNumber=3',
      employeeToken
    );
    if (
      upToDateRes.status !== 200 ||
      upToDateRes.data.updateAvailable !== false ||
      upToDateRes.data.mandatory !== false ||
      upToDateRes.data.downloadUrl !== null ||
      upToDateRes.data.releaseNotes !== ''
    ) {
      throw new Error(`Unexpected upToDate response: ${JSON.stringify(upToDateRes.data)}`);
    }
    if (githubApiCalls !== 2) {
      throw new Error(`Expected 2 cached GitHub calls (release + metadata), got ${githubApiCalls}`);
    }
    console.log('   ✅ Update check (available, up-to-date, and cache) passed.\n');

    // 4. Test APK Binary Streaming & Headers
    console.log('4️⃣ Testing APK Binary Streaming & Checksum Headers...');
    const downloadRes = await makeRequest('/api/mobile/updates/download?platform=android', employeeToken, true);
    if (downloadRes.status !== 200) {
      throw new Error(`Expected 200 on APK download, got ${downloadRes.status}`);
    }
    if (downloadRes.headers['content-type'] !== 'application/vnd.android.package-archive') {
      throw new Error(`Unexpected Content-Type: ${downloadRes.headers['content-type']}`);
    }
    if (downloadRes.headers['content-disposition'] !== 'attachment; filename="Rover-Ledger.apk"') {
      throw new Error(`Unexpected Content-Disposition: ${downloadRes.headers['content-disposition']}`);
    }
    if (downloadRes.headers['cache-control'] !== 'no-store') {
      throw new Error(`Unexpected Cache-Control: ${downloadRes.headers['cache-control']}`);
    }
    if (downloadRes.headers['x-checksum-sha256'] !== sampleSha256) {
      throw new Error(`Unexpected X-Checksum-SHA256: ${downloadRes.headers['x-checksum-sha256']}`);
    }
    if (!downloadRes.buffer.equals(sampleApkPayload)) {
      throw new Error('Streamed APK bytes do not match expected payload');
    }
    console.log('   ✅ APK streaming & integrity headers passed.\n');

    // 5. Test Upstream Error Handling (401 auth failure must NOT leak token/repo)
    console.log('5️⃣ Testing Upstream Error Handling (No Credential Leakage)...');
    githubReleaseService.clearCache();
    axios.get = async () => {
      const err = new Error('Bad credentials for vedant-techrover/Rover-Ledger');
      err.response = { status: 401 };
      throw err;
    };
    const ghAuthErr = await makeRequest(
      '/api/mobile/updates/latest?platform=android&currentVersion=1.0.0&currentBuildNumber=2',
      employeeToken
    );
    const errBody = JSON.stringify(ghAuthErr.data);
    if (ghAuthErr.status !== 502 || errBody.includes('test_pat_secret_never_leak') || errBody.includes('vedant-techrover')) {
      throw new Error(`Unexpected upstream error handling: ${errBody}`);
    }
    console.log('   ✅ Upstream error handling & secret protection passed.\n');

    console.log('🎉 ALL MOBILE AUTO-UPDATE API TESTS PASSED SUCCESSFULLY! 🚀\n');
  } catch (err) {
    console.error('❌ Mobile update test failed:', err);
    process.exitCode = 1;
  } finally {
    axios.get = origAxiosGet;
    env.githubReleaseToken = origToken;
    githubReleaseService.clearCache();
    await new Promise((resolve) => server.close(resolve));
  }
}

runMobileUpdateTests();
