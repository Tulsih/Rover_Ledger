const http = require('http');
const axios = require('axios');
const app = require('../../src/app');
const cryptoUtil = require('../../src/utils/crypto.util');
const settingRepository = require('../../src/repositories/setting.repository');
const onedriveAdminService = require('../../src/services/onedriveAdmin.service');
const documentCaShareRepository = require('../../src/repositories/documentCaShare.repository');
const documentRepository = require('../../src/repositories/document.repository');
const userRepository = require('../../src/repositories/user.repository');
const { Role, DocumentCategory } = require('../../src/enums');
const { generateAccessToken } = require('../../src/utils/jwt.util');
const { RoverLedgers } = require('../../src/models');
const { inArray } = require('drizzle-orm');
const { pool, testConnection, db } = require('../../src/db');

async function runOneDriveShareTests() {
  console.log('🧪 Starting Rover Ledger OneDrive CA Integration Test Suite...\n');
  await testConnection();

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(5007, resolve));
  const baseUrl = 'http://localhost:5007';

  const makeRequest = (path, method = 'GET', body = null, token = null) => {
    return new Promise((resolve, reject) => {
      const url = new URL(path, baseUrl);
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const req = http.request(url, { method, headers }, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: JSON.parse(data) });
          } catch {
            resolve({ status: res.statusCode, raw: data });
          }
        });
      });
      req.on('error', reject);
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  };

  const createdUserIds = [];

  try {
    const testAdmin = await userRepository.createUser({
      FirstName: 'OneDriveAdmin',
      LastName: 'Tester',
      Email: `onedriveadmin.${Date.now()}@roverledger.com`,
      Role: Role.ADMIN,
      isActive: true,
    });
    createdUserIds.push(testAdmin.UserId);

    const testUser = await userRepository.createUser({
      FirstName: 'OneDriveUser',
      LastName: 'Tester',
      Email: `onedriveuser.${Date.now()}@roverledger.com`,
      Role: Role.USER,
      isActive: true,
    });
    createdUserIds.push(testUser.UserId);

    const adminToken = generateAccessToken({
      UserId: testAdmin.UserId,
      Email: testAdmin.Email,
      Role: testAdmin.Role,
    });
    const userToken = generateAccessToken({
      UserId: testUser.UserId,
      Email: testUser.Email,
      Role: testUser.Role,
    });

    // 1. Crypto round-trip
    console.log('1️⃣ Testing AES-256-GCM Token Encryption & Decryption...');
    const sampleToken = '0.AXoA_sample_microsoft_refresh_token_xyz';
    const encrypted = cryptoUtil.encryptToken(sampleToken);
    if (cryptoUtil.decryptToken(encrypted) !== sampleToken) {
      throw new Error('Crypto round-trip mismatch');
    }
    console.log('   ✅ Crypto Util test passed.\n');

    // 2. AppSettings key-value repository
    console.log('2️⃣ Testing AppSettings Key-Value Repository...');
    await settingRepository.set('test.secret_key', 'super_secret', {
      category: 'test_cat',
      isSecret: true,
    });
    await settingRepository.set('test.public_key', 'RTH_invoices', {
      category: 'test_cat',
      isSecret: false,
    });
    const catRows = await settingRepository.getByCategory('test_cat', false);
    const secretRow = catRows.find((r) => r.key === 'test.secret_key');
    if (!secretRow || secretRow.value !== '***REDACTED***') {
      throw new Error('Expected secret setting to be redacted');
    }
    await settingRepository.deleteKey('test.secret_key');
    await settingRepository.deleteKey('test.public_key');
    console.log('   ✅ AppSettings repository test passed.\n');

    // 3. Access Control on GET /auth/onedrive/connect
    console.log('3️⃣ Testing GET /auth/onedrive/connect Access Control (Admin Only)...');
    const unauthRes = await makeRequest('/auth/onedrive/connect?redirect=false');
    if (unauthRes.status !== 401) throw new Error(`Expected 401, got ${unauthRes.status}`);
    const userForbiddenRes = await makeRequest('/auth/onedrive/connect?redirect=false', 'GET', null, userToken);
    if (userForbiddenRes.status !== 403) throw new Error(`Expected 403, got ${userForbiddenRes.status}`);
    const adminConnectRes = await makeRequest('/auth/onedrive/connect?redirect=false', 'GET', null, adminToken);
    const authUrl = adminConnectRes.data?.data?.authUrl || '';
    if (
      adminConnectRes.status !== 200 ||
      !authUrl.includes('login.microsoftonline.com') ||
      !authUrl.includes('Files.ReadWrite') ||
      !authUrl.includes('offline_access')
    ) {
      throw new Error('Invalid Microsoft OneDrive OAuth URL generated');
    }
    console.log('   ✅ /auth/onedrive/connect verified.\n');

    // 4. GET /auth/onedrive/status
    console.log('4️⃣ Testing GET /auth/onedrive/status...');
    const statusRes = await makeRequest('/auth/onedrive/status');
    if (statusRes.status !== 200 || !statusRes.data?.success) {
      throw new Error('Failed to retrieve OneDrive status');
    }
    console.log('   ✅ /auth/onedrive/status passed.\n');

    // 5. TRS Document Date Routing & Year Transition (mocked Graph HTTP)
    console.log('5️⃣ Testing TRS Folder Routing by documentDate (Nov 2026 & Jan 2027)...');
    const origGet = axios.get;
    const origPost = axios.post;
    const createdFolders = [];
    const createUrls = [];
    axios.get = async (url) => {
      if (url.includes('/me/drive/root:/') || url.includes(':/')) {
        const err = new Error('Not Found');
        err.response = { status: 404 };
        throw err;
      }
      return { data: {} };
    };
    axios.post = async (url, body) => {
      createdFolders.push(body.name);
      createUrls.push(url);
      return { data: { id: `mock_id_${body.name}` } };
    };

    try {
      await settingRepository.deleteKey('onedrive.saved_ca_folder.folder_id');
      await settingRepository.deleteKey('onedrive.saved_ca_folder.name');

      const nov2026 = await onedriveAdminService.ensureTrsFolderHierarchy('mock_token', '2026-11-25T00:00:00Z');
      if (nov2026.shareFolderPath !== 'TRS_2026' || nov2026.targetFolderPath !== 'TRS_2026/Nov_2026') {
        throw new Error(`Unexpected Nov 2026 routing: ${JSON.stringify(nov2026)}`);
      }
      const jan2027 = await onedriveAdminService.ensureTrsFolderHierarchy('mock_token', '2027-01-05T00:00:00Z');
      if (jan2027.shareFolderPath !== 'TRS_2027' || jan2027.targetFolderPath !== 'TRS_2027/Jan_2027') {
        throw new Error(`Unexpected Jan 2027 routing: ${JSON.stringify(jan2027)}`);
      }

      // Verify nested resolution when a main CA folder is saved
      await settingRepository.set('onedrive.saved_ca_folder.folder_id', 'main_ca_folder_id', { category: 'onedrive_folders' });
      await settingRepository.set('onedrive.saved_ca_folder.name', 'CA_Main', { category: 'onedrive_folders' });

      const nestedRth = await onedriveAdminService.ensureRthFolder('mock_token');
      if (nestedRth.targetFolderPath !== 'CA_Main/RTH_invoices') {
        throw new Error(`Unexpected nested RTH path: ${JSON.stringify(nestedRth)}`);
      }
      const nestedTrs = await onedriveAdminService.ensureTrsFolderHierarchy('mock_token', '2026-11-25T00:00:00Z');
      if (nestedTrs.targetFolderPath !== 'CA_Main/TRS_2026/Nov_2026') {
        throw new Error(`Unexpected nested TRS path: ${JSON.stringify(nestedTrs)}`);
      }
      if (!createUrls.some((u) => u.includes('/items/main_ca_folder_id/children'))) {
        throw new Error('Expected RTH/TRS folders to resolve inside main_ca_folder_id');
      }
    } finally {
      axios.get = origGet;
      axios.post = origPost;
      await settingRepository.deleteKey('onedrive.saved_ca_folder.folder_id');
      await settingRepository.deleteKey('onedrive.saved_ca_folder.name');
      await settingRepository.deleteKey('onedrive.folder_id.root.TRS_2026');
      await settingRepository.deleteKey('onedrive.folder_id.mock_id_TRS_2026.Nov_2026');
      await settingRepository.deleteKey('onedrive.folder_id.root.TRS_2027');
      await settingRepository.deleteKey('onedrive.folder_id.mock_id_TRS_2027.Jan_2027');
      await settingRepository.deleteKey('onedrive.folder_id.main_ca_folder_id.RTH_invoices');
      await settingRepository.deleteKey('onedrive.folder_id.main_ca_folder_id.TRS_2026');
    }
    console.log('   Created hierarchy:', createdFolders.join(' -> '));
    console.log('   ✅ TRS documentDate routing & year transition passed.\n');

    // 6. Share-to-CA Access Control, Disconnected Guard & Idempotency
    console.log('6️⃣ Testing POST /documents/:id/share-to-ca Access Control & Idempotency...');
    await onedriveAdminService.disconnect(testAdmin.UserId);

    const tempDoc = await documentRepository.createDocument({
      documentName: 'Test TRS Invoice',
      documentType: 'Expense',
      documentCategory: DocumentCategory.TRS,
      fileSize: 2048,
      fileType: 'application/pdf',
      documentDate: new Date('2026-11-25T00:00:00Z'),
      oneDriveItemId: '01TESTPRIMARYITEM',
      originalFileName: 'test_trs_nov2026.pdf',
    });

    const unauthShare = await makeRequest(`/documents/${tempDoc.id}/share-to-ca`, 'POST');
    if (unauthShare.status !== 401) throw new Error(`Expected 401, got ${unauthShare.status}`);

    const userShare = await makeRequest(`/documents/${tempDoc.id}/share-to-ca`, 'POST', null, userToken);
    if (userShare.status !== 403) throw new Error(`Expected 403 for User role, got ${userShare.status}`);

    const disconnectedShare = await makeRequest(`/documents/${tempDoc.id}/share-to-ca`, 'POST', null, adminToken);
    if (disconnectedShare.status !== 400) {
      throw new Error(`Expected 400 when OneDrive disconnected, got ${disconnectedShare.status}`);
    }

    // Seed share record and verify idempotency + enrichment
    await documentCaShareRepository.createShare({
      documentId: tempDoc.id,
      oneDriveItemId: 'mock_ca_od_item_1',
      oneDriveWebUrl: 'https://onedrive.live.com/mock_ca_od_item_1',
      folderPath: 'TRS_2026/Nov_2026',
      caEmail: 'ca@outlook.com',
      sharedByUserId: testAdmin.UserId,
    });

    const idempotentRes = await makeRequest(`/documents/${tempDoc.id}/share-to-ca`, 'POST', null, adminToken);
    if (idempotentRes.status !== 200 || idempotentRes.data?.data?.alreadyShared !== true) {
      throw new Error('Expected idempotent 200 response with alreadyShared=true');
    }

    const docRes = await makeRequest(`/documents/${tempDoc.id}`);
    if (
      docRes.data?.data?.isSharedWithCa !== true ||
      docRes.data?.data?.caFolderPath !== 'TRS_2026/Nov_2026'
    ) {
      throw new Error('Expected document enrichment with OneDrive CA share metadata');
    }

    await documentRepository.softDelete(tempDoc.id);
    console.log('   ✅ Share-to-CA access control, disconnected guard & idempotency passed.\n');

    // 7. Disconnect endpoint access control
    console.log('7️⃣ Testing POST /auth/onedrive/disconnect Access Control (Admin Only)...');
    const unauthDisc = await makeRequest('/auth/onedrive/disconnect', 'POST');
    if (unauthDisc.status !== 401) throw new Error(`Expected 401, got ${unauthDisc.status}`);
    const userDisc = await makeRequest('/auth/onedrive/disconnect', 'POST', null, userToken);
    if (userDisc.status !== 403) throw new Error(`Expected 403, got ${userDisc.status}`);
    const adminDisc = await makeRequest('/auth/onedrive/disconnect', 'POST', null, adminToken);
    if (adminDisc.status !== 200) throw new Error(`Expected 200, got ${adminDisc.status}`);
    console.log('   ✅ /auth/onedrive/disconnect passed.\n');

    // 8. OneDrive Folder Navigation & Picker Proxy Endpoints
    console.log('8️⃣ Testing OneDrive Folder Navigation (/onedrive/ca-folder, /onedrive/folders)...');
    // 8a. RBAC checks
    const unauthFolder = await makeRequest('/onedrive/ca-folder');
    if (unauthFolder.status !== 401) throw new Error(`Expected 401, got ${unauthFolder.status}`);
    const userFolder = await makeRequest('/onedrive/ca-folder', 'GET', null, userToken);
    if (userFolder.status !== 403) throw new Error(`Expected 403 for User, got ${userFolder.status}`);

    // 8b. Mock valid OneDrive connection & Graph responses
    const origGetToken = onedriveAdminService.getValidAccessToken.bind(onedriveAdminService);
    const origAxiosGet = axios.get;
    const origAxiosPost = axios.post;
    let simulateDeletedFolder = false;

    onedriveAdminService.getValidAccessToken = async () => 'mock_valid_access_token';
    await settingRepository.set('onedrive.drive_id', 'mock_drive_123', { category: 'onedrive_auth' });
    await settingRepository.deleteKey('onedrive.saved_ca_folder.folder_id');
    await settingRepository.deleteKey('onedrive.saved_ca_folder.drive_id');

    axios.get = async (url) => {
      if (url.includes('/root/children')) {
        return {
          data: {
            value: [
              { id: 'fld_rth', name: 'RTH_invoices', webUrl: 'https://onedrive.live.com/?id=fld_rth', folder: { childCount: 3 }, parentReference: { driveId: 'mock_drive_123' } },
              { id: 'fld_trs', name: 'TRS_2026', webUrl: 'https://onedrive.live.com/?id=fld_trs', folder: { childCount: 2 }, parentReference: { driveId: 'mock_drive_123' } },
            ],
            '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/drive/root/children?$skiptoken=page2',
          },
        };
      }
      if (url.includes('/items/fld_trs/children')) {
        return {
          data: {
            value: [
              { id: 'fld_nov', name: 'Nov_2026', webUrl: 'https://onedrive.live.com/?id=fld_nov', folder: { childCount: 5 }, parentReference: { driveId: 'mock_drive_123' } },
            ],
          },
        };
      }
      if (url.includes('/items/fld_trs/permissions')) {
        return { data: { value: [] } };
      }
      if (url.includes('/items/fld_trs')) {
        if (simulateDeletedFolder) {
          const err = new Error('Not Found');
          err.response = { status: 404 };
          throw err;
        }
        return {
          data: {
            id: 'fld_trs',
            name: 'TRS_2026',
            webUrl: 'https://onedrive.live.com/?id=fld_trs',
            folder: { childCount: 2 },
            parentReference: { driveId: 'mock_drive_123' },
          },
        };
      }
      return { data: {} };
    };
    axios.post = async () => ({ data: { value: [{ id: 'perm_1' }] } });

    try {
      // Unconfigured saved folder
      const unconfRes = await makeRequest('/onedrive/ca-folder', 'GET', null, adminToken);
      if (unconfRes.status !== 200 || unconfRes.data?.data?.isConfigured !== false) {
        throw new Error(`Expected isConfigured=false, got ${JSON.stringify(unconfRes.data)}`);
      }

      // List root folders & check pagination cursor
      const rootFoldersRes = await makeRequest('/onedrive/folders', 'GET', null, adminToken);
      if (
        rootFoldersRes.status !== 200 ||
        rootFoldersRes.data?.data?.folders?.length !== 2 ||
        !rootFoldersRes.data?.data?.nextCursor
      ) {
        throw new Error(`Unexpected root folders response: ${JSON.stringify(rootFoldersRes.data)}`);
      }

      // Reject SSRF / invalid cursor
      const badCursor = Buffer.from('https://evil.example.com/steal', 'utf8').toString('base64');
      const badCursorRes = await makeRequest(`/onedrive/folders?cursor=${encodeURIComponent(badCursor)}`, 'GET', null, adminToken);
      if (badCursorRes.status !== 400) {
        throw new Error(`Expected 400 for invalid cursor target, got ${badCursorRes.status}`);
      }

      // List child folders
      const childFoldersRes = await makeRequest('/onedrive/folders/fld_trs/children', 'GET', null, adminToken);
      if (childFoldersRes.status !== 200 || childFoldersRes.data?.data?.folders?.[0]?.name !== 'Nov_2026') {
        throw new Error(`Unexpected child folders response: ${JSON.stringify(childFoldersRes.data)}`);
      }

      // Save selected CA folder
      const saveRes = await makeRequest(
        '/onedrive/ca-folder',
        'PUT',
        { driveId: 'mock_drive_123', folderId: 'fld_trs', shareWithCa: true },
        adminToken
      );
      if (
        saveRes.status !== 200 ||
        saveRes.data?.data?.webUrl !== 'https://onedrive.live.com/?id=fld_trs' ||
        saveRes.data?.data?.isSharedWithCa !== true
      ) {
        throw new Error(`Unexpected saveCaFolder response: ${JSON.stringify(saveRes.data)}`);
      }

      // Retrieve saved CA folder
      const savedRes = await makeRequest('/onedrive/ca-folder', 'GET', null, adminToken);
      if (
        savedRes.status !== 200 ||
        savedRes.data?.data?.isConfigured !== true ||
        savedRes.data?.data?.folderId !== 'fld_trs'
      ) {
        throw new Error(`Unexpected getCaFolder response: ${JSON.stringify(savedRes.data)}`);
      }

      // Simulate deleted folder in OneDrive -> 404 FOLDER_NOT_FOUND + stale cache cleanup
      simulateDeletedFolder = true;
      const deletedRes = await makeRequest('/onedrive/ca-folder', 'GET', null, adminToken);
      if (deletedRes.status !== 404 || deletedRes.data?.error?.code !== 'FOLDER_NOT_FOUND') {
        throw new Error(`Expected 404 FOLDER_NOT_FOUND, got ${JSON.stringify(deletedRes.data)}`);
      }
      const afterCleanupRes = await makeRequest('/onedrive/ca-folder', 'GET', null, adminToken);
      if (afterCleanupRes.status !== 200 || afterCleanupRes.data?.data?.isConfigured !== false) {
        throw new Error('Expected stale saved folder keys to be cleared after 404');
      }
    } finally {
      onedriveAdminService.getValidAccessToken = origGetToken;
      axios.get = origAxiosGet;
      axios.post = origAxiosPost;
      await settingRepository.deleteKey('onedrive.saved_ca_folder.folder_id');
      await settingRepository.deleteKey('onedrive.saved_ca_folder.drive_id');
      await settingRepository.deleteKey('onedrive.saved_ca_folder.name');
      await settingRepository.deleteKey('onedrive.saved_ca_folder.web_url');
      await settingRepository.deleteKey('onedrive.drive_id');
    }
    console.log('   ✅ OneDrive Folder Navigation & Picker Proxy endpoints passed.\n');

    console.log('🎉 ALL ONEDRIVE CA INTEGRATION TESTS PASSED SUCCESSFULLY! 🚀\n');
  } catch (err) {
    console.error('❌ OneDrive CA test failed:', err);
    process.exit(1);
  } finally {
    if (createdUserIds.length > 0) {
      await db.delete(RoverLedgers).where(inArray(RoverLedgers.UserId, createdUserIds));
    }
    server.close();
    await pool.end();
  }
}

runOneDriveShareTests();
