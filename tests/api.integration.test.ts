import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeDatabase } from '../backend/database/db.ts';
import { createApp } from '../server.ts';

let server: http.Server;
let baseUrl: string;
let tmpDbPath: string;

async function api(
  pathname: string,
  options: RequestInit & { cookie?: string; bearer?: string } = {}
): Promise<{ status: number; headers: Headers; json: Record<string, unknown>; rawText: string }> {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'MoonPro');
  if (options.cookie) headers.set('Cookie', options.cookie);
  if (options.bearer) headers.set('Authorization', `Bearer ${options.bearer}`);
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(`${baseUrl}${pathname}`, { ...options, headers });
  const rawText = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(rawText);
  } catch {
    json = {};
  }
  return { status: res.status, headers: res.headers, json, rawText };
}

function extractCookie(headers: Headers): string {
  const setCookie = headers.get('set-cookie') || '';
  return setCookie.split(';')[0] || '';
}

test.before(async () => {
  tmpDbPath = path.join(os.tmpdir(), `moonpro_test_${Date.now()}.db`);
  const app = createApp({ dbPath: tmpDbPath });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDatabase();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${tmpDbPath}${suffix}`;
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
});

test('full MoonPro backend integration workflow', async () => {
  // 1. Health & Capability Registry before login
  const health = await api('/api/v1/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.service, 'MoonPro');

  const authStatus0 = await api('/api/auth/status');
  assert.equal(authStatus0.status, 200);
  assert.equal(authStatus0.json.requiresAdminSetup, true);

  // 2. First-run admin setup
  const setup = await api('/api/auth/setup-admin', {
    method: 'POST',
    body: JSON.stringify({
      email: 'admin@moonstudio.local',
      username: 'moonadmin',
      displayName: 'Moon Admin',
      password: 'AdminPassword123!',
    }),
  });
  assert.equal(setup.status, 201);
  const adminCookie = extractCookie(setup.headers);
  assert.ok(adminCookie.includes('moonpro_session='));

  // Second setup-admin call must be blocked (409)
  const setup2 = await api('/api/auth/setup-admin', {
    method: 'POST',
    body: JSON.stringify({ email: 'hacker@evil.com', password: 'Password123!' }),
  });
  assert.equal(setup2.status, 409);

  // 3. Register regular user & verify RBAC blocks admin route
  const regUser = await api('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: 'user@moonstudio.local',
      username: 'regularuser',
      password: 'UserPassword123!',
    }),
  });
  assert.equal(regUser.status, 201);
  const userCookie = extractCookie(regUser.headers);

  const forbiddenAdmin = await api('/api/admin/overview', { cookie: userCookie });
  assert.equal(forbiddenAdmin.status, 403);

  const allowedAdmin = await api('/api/admin/overview', { cookie: adminCookie });
  assert.equal(allowedAdmin.status, 200);
  assert.ok((allowedAdmin.json.prompt as { content: string }).content.includes('MoonPro'));

  // 4. Version lock enforcement on backend (MoonPro+ and MoonPro++ locked)
  const lockedStream = await api('/api/chat/stream', {
    method: 'POST',
    cookie: adminCookie,
    body: JSON.stringify({ message: 'Hello', versionTier: 'moonpro_plus' }),
  });
  assert.equal(lockedStream.status, 403);
  assert.equal(lockedStream.json.code, 'VERSION_LOCKED');

  // 5. Honest model unavailability via SSE stream when no local model is running
  const chatStream = await api('/api/chat/stream', {
    method: 'POST',
    cookie: adminCookie,
    body: JSON.stringify({ message: 'Test local chat', versionTier: 'moonpro' }),
  });
  assert.equal(chatStream.status, 200);
  assert.ok(chatStream.rawText.includes('event: error'));
  assert.ok(chatStream.rawText.includes('MODEL_UNAVAILABLE') || chatStream.rawText.includes('SERVICE_OFFLINE'));

  // 6. Conversation persistence, ownership isolation, and export
  const convRes = await api('/api/conversations', {
    method: 'POST',
    cookie: adminCookie,
    body: JSON.stringify({ title: 'Admin Secret Chat' }),
  });
  assert.equal(convRes.status, 201);
  const convId = (convRes.json.conversation as { id: string }).id;

  const otherUserRead = await api(`/api/conversations/${convId}`, { cookie: userCookie });
  assert.equal(otherUserRead.status, 404);

  const exportRes = await api(`/api/conversations/${convId}/export?format=md`, { cookie: adminCookie });
  assert.equal(exportRes.status, 200);
  assert.ok(exportRes.rawText.includes('# Admin Secret Chat'));

  // 7. File upload, document extraction, file validation, and downloadable file generation
  const form = new FormData();
  form.append('files', new Blob(['name,score\nAlice,95\nBob,87\n'], { type: 'text/csv' }), 'scores.csv');
  const uploadRes = await api('/api/files/upload', {
    method: 'POST',
    cookie: adminCookie,
    body: form,
  });
  assert.equal(uploadRes.status, 201);
  const uploadedId = ((uploadRes.json.files as Array<{ id: string }>)[0]).id;

  // Reject disallowed executable extension
  const badForm = new FormData();
  badForm.append('files', new Blob(['#!/bin/sh'], { type: 'application/x-sh' }), 'bad.exe');
  const badUpload = await api('/api/files/upload', {
    method: 'POST',
    cookie: adminCookie,
    body: badForm,
  });
  assert.equal(badUpload.status, 400);

  // Dataset analysis on uploaded CSV
  const dataAnalysis = await api('/api/data/analyze', {
    method: 'POST',
    cookie: adminCookie,
    body: JSON.stringify({ fileId: uploadedId }),
  });
  assert.equal(dataAnalysis.status, 200);
  assert.equal((dataAnalysis.json.analysis as { rowCount: number }).rowCount, 2);

  // Generate downloadable PDF & verify download
  const genRes = await api('/api/files/generate', {
    method: 'POST',
    cookie: adminCookie,
    body: JSON.stringify({ fileName: 'test-summary', format: 'pdf', content: 'MoonPro Test PDF' }),
  });
  assert.equal(genRes.status, 201);
  const dlUrl = (genRes.json.asset as { downloadUrl: string }).downloadUrl;
  const dlRes = await api(dlUrl, { cookie: adminCookie });
  assert.equal(dlRes.status, 200);
  assert.ok(dlRes.rawText.startsWith('%PDF'));

  // 8. Projects, Memories, Custom Assistants & Workspace
  const proj = await api('/api/projects', {
    method: 'POST',
    cookie: adminCookie,
    body: JSON.stringify({ name: 'Moon Engine', instructions: 'Be concise.' }),
  });
  assert.equal(proj.status, 201);

  const mem = await api('/api/memories', {
    method: 'POST',
    cookie: adminCookie,
    body: JSON.stringify({ content: 'Prefers TypeScript strict mode', category: 'coding' }),
  });
  assert.equal(mem.status, 201);

  const ast = await api('/api/assistants', {
    method: 'POST',
    cookie: adminCookie,
    body: JSON.stringify({ name: 'Reviewer', instructions: 'Audit code', tools: ['document_processing'] }),
  });
  assert.equal(ast.status, 201);

  const ws = await api('/api/workspace', {
    method: 'POST',
    cookie: adminCookie,
    body: JSON.stringify({ name: 'hello.ts', language: 'typescript', mode: 'code', content: 'const x = 1;' }),
  });
  assert.equal(ws.status, 201);

  // 9. Developer API key authentication & /api/v1 endpoints
  const keyRes = await api('/api/settings/api-keys', {
    method: 'POST',
    cookie: adminCookie,
    body: JSON.stringify({ name: 'Integration Test Key' }),
  });
  assert.equal(keyRes.status, 201);
  const rawApiKey = (keyRes.json.apiKey as { rawKey: string }).rawKey;

  const unauthV1 = await api('/api/v1/conversations');
  assert.equal(unauthV1.status, 401);

  const authV1 = await api('/api/v1/conversations', { bearer: rawApiKey });
  assert.equal(authV1.status, 200);
  assert.ok(Array.isArray(authV1.json.conversations));

  // Image generation requires MoonPro 1.0.1 (1.0.0 rejected cleanly with 403 VERSION_NOT_SUPPORTED; 1.0.1 queues job 202)
  const imgGen100 = await api('/api/v1/images/generate', {
    method: 'POST',
    bearer: rawApiKey,
    body: JSON.stringify({ prompt: 'a moon', aiVersion: 'moonpro-1.0.0' }),
  });
  assert.equal(imgGen100.status, 403);
  assert.equal(imgGen100.json.code, 'VERSION_NOT_SUPPORTED');

  // 10. Paired session Bearer + cookie auth, reload token rotation, CSRF & expired session checks
  const unauthChat = await api('/api/chat/stream', {
    method: 'POST',
    body: JSON.stringify({ message: 'No auth' }),
  });
  assert.equal(unauthChat.status, 401);
  assert.equal(unauthChat.json.code, 'AUTHENTICATION_REQUIRED');

  const invalidTokenChat = await api('/api/chat/stream', {
    method: 'POST',
    bearer: 'invalid-session-token-xyz',
    body: JSON.stringify({ message: 'Bad token' }),
  });
  assert.equal(invalidTokenChat.status, 401);
  assert.equal(invalidTokenChat.json.code, 'INVALID_SESSION');

  // Login returns both cookie and paired sessionToken
  const loginRes = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: 'admin@moonstudio.local', password: 'AdminPassword123!' }),
  });
  assert.equal(loginRes.status, 200);
  const loginBearer = String(loginRes.json.sessionToken || '');
  const loginCookie = extractCookie(loginRes.headers);
  assert.ok(loginBearer.length > 20);
  assert.ok(loginCookie.includes('moonpro_session='));

  // Page reload (/api/auth/status with cookie) restores & rotates a fresh Bearer token
  const reloadStatus = await api('/api/auth/status', { cookie: loginCookie });
  assert.equal(reloadStatus.status, 200);
  assert.equal(reloadStatus.json.authenticated, true);
  const rotatedBearer = String(reloadStatus.json.sessionToken || '');
  assert.ok(rotatedBearer.length > 20);
  assert.notEqual(rotatedBearer, loginBearer);

  // Chat endpoint accepts the rotated in-memory Bearer token even without cookies (cross-origin iframe resilience)
  const bearerOnlyChat = await api('/api/chat/stream', {
    method: 'POST',
    bearer: rotatedBearer,
    body: JSON.stringify({ message: 'Authenticated via Bearer fallback' }),
  });
  assert.equal(bearerOnlyChat.status, 200);
  assert.ok(bearerOnlyChat.rawText.includes('event: meta'));

  // HTTPS reverse proxy sets Partitioned + SameSite=None + Secure cookie attributes
  const httpsProxyLogin = await api('/api/auth/login', {
    method: 'POST',
    headers: { 'x-forwarded-proto': 'https, http' },
    body: JSON.stringify({ identifier: 'admin@moonstudio.local', password: 'AdminPassword123!' }),
  });
  assert.equal(httpsProxyLogin.status, 200);
  const setCookieHeader = httpsProxyLogin.headers.get('set-cookie') || '';
  assert.ok(setCookieHeader.includes('SameSite=None'));
  assert.ok(setCookieHeader.includes('Secure'));
  assert.ok(setCookieHeader.includes('Partitioned'));

  // Cookie mutation without CSRF header or matching Origin is blocked (403)
  const rawNoCsrfRes = await fetch(`${baseUrl}/api/conversations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: loginCookie,
      Origin: 'https://evil.example',
    },
    body: JSON.stringify({ title: 'Cross-Origin Attack' }),
  });
  assert.equal(rawNoCsrfRes.status, 403);
  const csrfJson = (await rawNoCsrfRes.json()) as { code?: string };
  assert.equal(csrfJson.code, 'CSRF_VALIDATION_FAILED');

  // Expired session produces explicit SESSION_EXPIRED (401)
  const { getDb } = await import('../backend/database/db.ts');
  const db = getDb();
  db.prepare("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run();
  const expiredChat = await api('/api/chat/stream', {
    method: 'POST',
    bearer: rotatedBearer,
    body: JSON.stringify({ message: 'Expired test' }),
  });
  assert.equal(expiredChat.status, 401);
  assert.equal(expiredChat.json.code, 'SESSION_EXPIRED');

  // Admin bootstrap status & config endpoint works cleanly
  const adminReLogin = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: 'admin@moonstudio.local', password: 'AdminPassword123!' }),
  });
  const freshAdminBearer = String(adminReLogin.json.sessionToken || '');
  const bootstrapStatus = await api('/api/admin/models/bootstrap/status', { bearer: freshAdminBearer });
  assert.equal(bootstrapStatus.status, 200);
  assert.ok((bootstrapStatus.json.bootstrap as { defaultModelUrl: string }).defaultModelUrl.includes('Qwen3-0.6B-Q8_0.gguf'));

  // 11. Expanded Tool Ecosystem (/api/tools, calculator, OCR, admin controls, SSE event: tool)
  const freshUserLogin = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: 'user@moonstudio.local', password: 'UserPassword123!' }),
  });
  const userBearer = String(freshUserLogin.json.sessionToken || '');

  const userToolsRes = await api('/api/tools', { bearer: userBearer });
  assert.equal(userToolsRes.status, 200);
  const userToolsList = userToolsRes.json.tools as Array<Record<string, unknown>>;
  assert.ok(userToolsList.some((t) => t.id === 'calculator' && t.runtimeStatus === 'available'));
  assert.ok(userToolsList.some((t) => t.id === 'ocr' && t.runtimeStatus === 'available'));
  // Technical installation source stays hidden from normal users
  assert.equal('installationSource' in userToolsList[0], false);

  const calcRes = await api('/api/tools/calculate', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ expression: '15% of 240' }),
  });
  assert.equal(calcRes.status, 200);
  assert.equal((calcRes.json.result as { result: number }).result, 36);

  // Real PNG OCR upload + /api/tools/ocr
  const tmpPngPath = path.join(os.tmpdir(), `moonpro_api_ocr_${Date.now()}.png`);
  try {
    execFileSync('python3', [
      '-c',
      `from PIL import Image, ImageDraw, ImageFont; f = ImageFont.truetype("/usr/share/fonts/truetype/lyx/cmr10.ttf", 48); img = Image.new("RGB", (540, 140), "white"); d = ImageDraw.Draw(img); d.text((25, 35), "MOONPRO TEST", fill="black", font=f); img.save(${JSON.stringify(tmpPngPath)})`,
    ]);
    const pngBuffer = fs.readFileSync(tmpPngPath);
    const ocrForm = new FormData();
    ocrForm.append('files', new Blob([pngBuffer], { type: 'image/png' }), 'sample-ocr.png');
    const ocrUpload = await api('/api/files/upload', {
      method: 'POST',
      bearer: userBearer,
      body: ocrForm,
    });
    assert.equal(ocrUpload.status, 201);
    const ocrFileId = ((ocrUpload.json.files as Array<{ id: string }>)[0]).id;

    const ocrApiRes = await api('/api/tools/ocr', {
      method: 'POST',
      bearer: userBearer,
      body: JSON.stringify({ fileId: ocrFileId }),
    });
    assert.equal(ocrApiRes.status, 200);
    assert.ok(String((ocrApiRes.json.result as { text: string }).text).toUpperCase().includes('MOONPRO'));
  } finally {
    fs.rmSync(tmpPngPath, { force: true });
  }

  // SSE tool progress event emitted during math chat turn
  const calcChatStream = await api('/api/chat/stream', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ message: 'What is 15% of 240?', versionTier: 'moonpro' }),
  });
  assert.equal(calcChatStream.status, 200);
  assert.ok(calcChatStream.rawText.includes('event: tool'));
  assert.ok(calcChatStream.rawText.includes('Calculated: 36'));

  // Admin tool health check & toggle enforcement
  const adminToolsRes = await api('/api/admin/tools', { bearer: freshAdminBearer });
  assert.equal(adminToolsRes.status, 200);
  const adminToolsList = adminToolsRes.json.tools as Array<Record<string, unknown>>;
  assert.ok(adminToolsList.some((t) => 'installationSource' in t));

  const disableCalc = await api('/api/admin/tools/calculator/toggle', {
    method: 'PATCH',
    bearer: freshAdminBearer,
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(disableCalc.status, 200);
  assert.equal((disableCalc.json.tool as { runtimeStatus: string }).runtimeStatus, 'disabled');

  const disabledCalcCall = await api('/api/tools/calculate', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ expression: '2 + 2' }),
  });
  assert.equal(disabledCalcCall.status, 403);

  const reenableCalc = await api('/api/admin/tools/calculator/toggle', {
    method: 'PATCH',
    bearer: freshAdminBearer,
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(reenableCalc.status, 200);
  assert.equal((reenableCalc.json.tool as { runtimeStatus: string }).runtimeStatus, 'available');

  // 12. Advanced Expansion: Version labels, Multi-file ZIP generation + Preview + Ownership isolation
  const capsRes = await api('/api/v1/capabilities');
  assert.equal(capsRes.status, 200);
  const vers = capsRes.json.versions as Array<{ versionId: string; badgeLabel: string; description: string }>;
  assert.equal(vers.find((v) => v.versionId === 'moonpro')?.badgeLabel, 'Available');
  assert.equal(vers.find((v) => v.versionId === 'moonpro_plus')?.badgeLabel, 'Coming Soon / Locked');
  assert.equal(vers.find((v) => v.versionId === 'moonpro_plusplus')?.badgeLabel, 'Coming Soon / Locked');

  const dateCalcRes = await api('/api/tools/date-calculate', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ expression: 'days between 2026-01-01 and 2026-02-01' }),
  });
  assert.equal(dateCalcRes.status, 200);
  assert.equal((dateCalcRes.json.result as { result: number }).result, 31);

  const projBundleRes = await api('/api/files/generate-project', {
    method: 'POST',
    bearer: freshAdminBearer,
    body: JSON.stringify({
      projectName: 'calc-bundle',
      files: [
        { relativePath: 'calc.py', format: 'py', content: 'print(2 + 2)\n' },
        { relativePath: 'README.md', format: 'md', content: '# Calculator\n' },
      ],
    }),
  });
  assert.equal(projBundleRes.status, 201);
  const archiveAsset = projBundleRes.json.archive as { id: string; previewUrl: string; downloadUrl: string };
  assert.ok(archiveAsset.id);

  // Admin can preview their generated ZIP archive
  const previewOwn = await api(archiveAsset.previewUrl, { bearer: freshAdminBearer });
  assert.equal(previewOwn.status, 200);
  assert.equal((previewOwn.json.preview as { previewKind: string }).previewKind, 'archive');

  // Regular user cannot preview or download admin's generated file
  const previewOther = await api(archiveAsset.previewUrl, { bearer: userBearer });
  assert.equal(previewOther.status, 404);
  const dlOther = await api(archiveAsset.downloadUrl, { bearer: userBearer });
  assert.equal(dlOther.status, 404);

  // Multimodal capabilities route returns structured status (MoonPro 1.0.1 enables image & video generation)
  const mmCaps = await api('/api/multimodal/capabilities', { bearer: userBearer });
  assert.equal(mmCaps.status, 200);
  assert.equal((mmCaps.json.image as { available: boolean }).available, true);
  assert.equal((mmCaps.json.video as { available: boolean }).available, true);

  // Version enforcement on multimodal endpoints (1.0.0 blocked 403; 1.0.1 accepts; invalid video duration rejected 400)
  const mmImg100 = await api('/api/multimodal/image/generate', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ prompt: 'neon city', aiVersion: 'moonpro-1.0.0' }),
  });
  assert.equal(mmImg100.status, 403);
  assert.equal(mmImg100.json.code, 'VERSION_NOT_SUPPORTED');

  const mmVidBadZero = await api('/api/multimodal/video/generate', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ prompt: 'ocean waves', durationSeconds: 0, aiVersion: 'moonpro-1.0.1' }),
  });
  assert.equal(mmVidBadZero.status, 400);
  assert.equal(mmVidBadZero.json.code, 'INVALID_VIDEO_DURATION');

  const mmVidBadOver = await api('/api/multimodal/video/generate', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ prompt: 'ocean waves', durationSeconds: 3601, aiVersion: 'moonpro-1.0.1' }),
  });
  assert.equal(mmVidBadOver.status, 400);
  assert.equal(mmVidBadOver.json.code, 'INVALID_VIDEO_DURATION');

  const mmVidQueued = await api('/api/multimodal/video/generate', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ prompt: 'ocean waves', durationSeconds: 30, aiVersion: 'moonpro-1.0.1' }),
  });
  assert.equal(mmVidQueued.status, 202);
  const queuedVidJobId = (mmVidQueued.json.job as { id: string }).id;
  assert.ok(queuedVidJobId);
  await api(`/api/multimodal/jobs/${queuedVidJobId}/cancel`, {
    method: 'POST',
    bearer: userBearer,
  });

  // 13. API Key 20-key transactional quota, Revoke, Delete frees slot, Immediate 401
  const createdUserKeys: Array<{ id: string; rawKey: string }> = [];
  for (let i = 1; i <= 20; i++) {
    const k = await api('/api/settings/api-keys', {
      method: 'POST',
      bearer: userBearer,
      body: JSON.stringify({ name: `User Key ${i}` }),
    });
    assert.equal(k.status, 201, `Key ${i} creation should succeed`);
    const keyObj = k.json.apiKey as { id: string; rawKey: string };
    createdUserKeys.push(keyObj);
    const quota = k.json.quota as { used: number; max: number; remaining: number };
    assert.equal(quota.used, i);
    assert.equal(quota.max, 20);
  }

  // 21st key must be rejected with 409 API_KEY_LIMIT_REACHED
  const key21 = await api('/api/settings/api-keys', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ name: 'Key 21 Blocked' }),
  });
  assert.equal(key21.status, 409);
  assert.equal(key21.json.code, 'API_KEY_LIMIT_REACHED');

  // Authenticate with Key #1 -> 200, revoke Key #1 -> immediate 401
  const key1Check = await api('/api/v1/conversations', { bearer: createdUserKeys[0].rawKey });
  assert.equal(key1Check.status, 200);
  const revokeRes = await api(`/api/settings/api-keys/${createdUserKeys[0].id}/revoke`, {
    method: 'POST',
    bearer: userBearer,
  });
  assert.equal(revokeRes.status, 200);
  const key1AfterRevoke = await api('/api/v1/conversations', { bearer: createdUserKeys[0].rawKey });
  assert.equal(key1AfterRevoke.status, 401);

  // Revoked key still counts toward 20-key quota until deleted
  const listBeforeDel = await api('/api/settings/api-keys', { bearer: userBearer });
  assert.equal((listBeforeDel.json.quota as { used: number }).used, 20);

  // Deleting the revoked key frees 1 slot -> 19/20, and creating replacement succeeds!
  const delRes = await api(`/api/settings/api-keys/${createdUserKeys[0].id}`, {
    method: 'DELETE',
    bearer: userBearer,
  });
  assert.equal(delRes.status, 200);
  assert.equal((delRes.json.quota as { used: number }).used, 19);

  const replacementKey = await api('/api/settings/api-keys', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ name: 'Replacement Key 20' }),
  });
  assert.equal(replacementKey.status, 201);
  assert.equal((replacementKey.json.quota as { used: number }).used, 20);

  // Admin backup & storage overview
  const adminOverview = await api('/api/admin/overview', { bearer: freshAdminBearer });
  assert.equal(adminOverview.status, 200);
  assert.ok(typeof (adminOverview.json.storage as { databaseBytes: number }).databaseBytes === 'number');

  // 14. AI Mode persistence (settings & conversation) + Research routes + SSRF enforcement
  const initialSettings = await api('/api/settings', { bearer: userBearer });
  assert.equal(initialSettings.status, 200);
  assert.equal((initialSettings.json.settings as { aiMode: string }).aiMode, 'fast');

  const updateMode = await api('/api/settings', {
    method: 'PATCH',
    bearer: userBearer,
    body: JSON.stringify({ aiMode: 'thinking' }),
  });
  assert.equal(updateMode.status, 200);
  assert.equal(updateMode.json.aiMode, 'thinking');

  const reloadedSettings = await api('/api/settings', { bearer: userBearer });
  assert.equal(reloadedSettings.status, 200);
  assert.equal((reloadedSettings.json.settings as { aiMode: string }).aiMode, 'thinking');

  const modeConv = await api('/api/conversations', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ title: 'Thinking Mode Chat', aiMode: 'thinking' }),
  });
  assert.equal(modeConv.status, 201);
  const modeConvObj = modeConv.json.conversation as { id: string; aiMode: string };
  assert.equal(modeConvObj.aiMode, 'thinking');

  const ssrfBlocked = await api('/api/research/fetch', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ url: 'http://127.0.0.1:8080/health' }),
  });
  assert.equal(ssrfBlocked.status, 400);

  const webSearchApi = await api('/api/research/search', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ query: 'Python programming language' }),
  });
  assert.ok(webSearchApi.status === 200 || webSearchApi.status === 503);
  if (webSearchApi.status === 200) {
    assert.ok(Array.isArray(webSearchApi.json.results));
  }

  // 15. 34-Entry AI Version Registry, Persistence & Backend 403 Enforcement
  const vCaps = await api('/api/v1/capabilities');
  assert.equal(vCaps.status, 200);
  const aiVersions = vCaps.json.aiVersions as Array<{
    id: string;
    availability: string;
    availability_label: string;
    selectable: boolean;
  }>;
  assert.equal(aiVersions.length, 34);
  assert.equal(aiVersions.find((v) => v.id === 'moonpro-1.0.0')?.availability_label, 'AVAILABLE');
  assert.equal(aiVersions.find((v) => v.id === 'moonpro-1.0.1')?.availability_label, 'AVAILABLE');
  assert.equal(aiVersions.filter((v) => v.selectable).length, 2);

  // Settings & Conversations accept moonpro-1.0.1 and reject locked/disabled versions with 403
  const set101 = await api('/api/settings', {
    method: 'PATCH',
    bearer: userBearer,
    body: JSON.stringify({ aiVersion: 'moonpro-1.0.1' }),
  });
  assert.equal(set101.status, 200);
  assert.equal(set101.json.aiVersion, 'moonpro-1.0.1');

  const reloadedAfter101 = await api('/api/settings', { bearer: userBearer });
  assert.equal((reloadedAfter101.json.settings as { aiVersion: string }).aiVersion, 'moonpro-1.0.1');

  for (const blockedVersion of ['moonpro-1.0.2', 'moonpro-1.1.5', 'moonpro-1.3.0', 'heading-moonpro']) {
    const blockedSettings = await api('/api/settings', {
      method: 'PATCH',
      bearer: userBearer,
      body: JSON.stringify({ aiVersion: blockedVersion }),
    });
    assert.equal(blockedSettings.status, 403);

    const blockedConv = await api('/api/conversations', {
      method: 'POST',
      bearer: userBearer,
      body: JSON.stringify({ title: 'Blocked', aiVersion: blockedVersion }),
    });
    assert.equal(blockedConv.status, 403);

    const blockedStream = await api('/api/chat/stream', {
      method: 'POST',
      bearer: userBearer,
      body: JSON.stringify({ message: 'Hi', aiVersion: blockedVersion }),
    });
    assert.equal(blockedStream.status, 403);

    const blockedV1 = await api('/api/v1/chat', {
      method: 'POST',
      bearer: createdUserKeys[1].rawKey,
      body: JSON.stringify({ message: 'Hi', aiVersion: blockedVersion }),
    });
    assert.equal(blockedV1.status, 403);

    const blockedV1ModelAlias = await api('/api/v1/chat', {
      method: 'POST',
      bearer: createdUserKeys[1].rawKey,
      body: JSON.stringify({ message: 'Hi', modelId: blockedVersion }),
    });
    assert.equal(blockedV1ModelAlias.status, 403);
  }

  // Create conversation explicitly with moonpro-1.0.1 and verify tool chip intent_analysis
  const conv101 = await api('/api/conversations', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ title: 'MoonPro 1.0.1 Thread', aiVersion: 'moonpro-1.0.1' }),
  });
  assert.equal(conv101.status, 201);
  assert.equal((conv101.json.conversation as { aiVersion: string }).aiVersion, 'moonpro-1.0.1');

  const stream101 = await api('/api/chat/stream', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({
      conversationId: (conv101.json.conversation as { id: string }).id,
      message: 'What is 15% of 240?',
      aiVersion: 'moonpro-1.0.1',
    }),
  });
  assert.equal(stream101.status, 200);
  assert.ok(stream101.rawText.includes('intent_analysis'));
  assert.ok(stream101.rawText.includes('Calculated: 36'));

  // 16. Admin Web + File Prompt Editing for MoonPro 1.0.1
  const nonAdminPromptGet = await api('/api/admin/prompt?aiVersion=moonpro-1.0.1', { bearer: userBearer });
  assert.equal(nonAdminPromptGet.status, 403);

  const nonAdminPromptPut = await api('/api/admin/prompt', {
    method: 'PUT',
    bearer: userBearer,
    body: JSON.stringify({ aiVersion: 'moonpro-1.0.1', content: 'Unauthorized update attempt with sufficient length.' }),
  });
  assert.equal(nonAdminPromptPut.status, 403);

  const overviewWithPrompts = await api('/api/admin/overview', { bearer: freshAdminBearer });
  assert.equal(overviewWithPrompts.status, 200);
  const promptsMap = overviewWithPrompts.json.prompts as Record<string, { relativePath: string; content: string; versionHash: string }>;
  assert.equal(promptsMap['moonpro-1.0.0']?.relativePath, 'ai/prompt.txt');
  assert.equal(promptsMap['moonpro-1.0.1']?.relativePath, 'ai/prompt-1.0.1.txt');

  const prompt101Path = path.join(process.cwd(), 'ai', 'prompt-1.0.1.txt');
  const canonical101 = fs.readFileSync(prompt101Path, 'utf8');
  try {
    const get101 = await api('/api/admin/prompt?aiVersion=moonpro-1.0.1', { bearer: freshAdminBearer });
    assert.equal(get101.status, 200);
    assert.equal((get101.json.prompt as { relativePath: string }).relativePath, 'ai/prompt-1.0.1.txt');

    const edited101 = `${canonical101.trimEnd()}\n\n# Integration Test Marker\nVerified 1.0.1 web edit.\n`;
    const put101 = await api('/api/admin/prompt', {
      method: 'PUT',
      bearer: freshAdminBearer,
      body: JSON.stringify({ aiVersion: 'moonpro-1.0.1', content: edited101 }),
    });
    assert.equal(put101.status, 200);
    assert.ok(fs.readFileSync(prompt101Path, 'utf8').includes('Verified 1.0.1 web edit.'));

    const { getSystemPromptForAiVersion } = await import('../backend/services/promptService.ts');
    assert.ok(getSystemPromptForAiVersion('moonpro-1.0.1').content.includes('Verified 1.0.1 web edit.'));

    // Unsupported version rejected
    const badVerPut = await api('/api/admin/prompt', {
      method: 'PUT',
      bearer: freshAdminBearer,
      body: JSON.stringify({ aiVersion: 'moonpro-1.0.2', content: edited101 }),
    });
    assert.equal(badVerPut.status, 400);

    // Direct disk edit hot-reloads on reload endpoint & runtime getter
    const diskEdited101 = `${canonical101.trimEnd()}\n\n# Direct File Marker\nEdited directly on disk.\n`;
    fs.writeFileSync(prompt101Path, diskEdited101, 'utf8');
    const reload101 = await api('/api/admin/prompt/reload', {
      method: 'POST',
      bearer: freshAdminBearer,
      body: JSON.stringify({ aiVersion: 'moonpro-1.0.1' }),
    });
    assert.equal(reload101.status, 200);
    assert.ok((reload101.json.prompt as { content: string }).content.includes('Edited directly on disk.'));
  } finally {
    fs.writeFileSync(prompt101Path, canonical101, 'utf8');
    await api('/api/admin/prompt/reload', {
      method: 'POST',
      bearer: freshAdminBearer,
      body: JSON.stringify({ aiVersion: 'moonpro-1.0.1' }),
    });
  }

  // 17. Stream stop endpoint + ChatGPT-style Edit & Regenerate conversation branching
  const missingStopId = await api('/api/chat/stop', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({}),
  });
  assert.equal(missingStopId.status, 400);

  const idleStop = await api('/api/chat/stop', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ streamId: 'non-existent-stream-id' }),
  });
  assert.equal(idleStop.status, 200);
  assert.equal(idleStop.json.stopped, false);

  const branchConvRes = await api('/api/conversations', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ title: 'Branch Test', aiVersion: 'moonpro-1.0.1' }),
  });
  assert.equal(branchConvRes.status, 201);
  const branchConvId = (branchConvRes.json.conversation as { id: string }).id;

  db.prepare(
    `INSERT INTO messages (id, conversation_id, role, content, is_active) VALUES
      ('b-u1', ?, 'user', 'First prompt', 1),
      ('b-a1', ?, 'assistant', 'First reply', 1),
      ('b-u2', ?, 'user', 'Second prompt', 1),
      ('b-a2', ?, 'assistant', 'Second reply', 1)`
  ).run(branchConvId, branchConvId, branchConvId, branchConvId);

  const editBranchRes = await api(`/api/conversations/${branchConvId}/messages/b-u2/edit-branch`, {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({ content: 'Edited second prompt' }),
  });
  assert.equal(editBranchRes.status, 200);
  assert.equal(editBranchRes.json.editedMessageId, 'b-u2');
  assert.equal(editBranchRes.json.archivedCount, 2);

  const activeConvAfterBranch = await api(`/api/conversations/${branchConvId}`, { bearer: userBearer });
  assert.equal(activeConvAfterBranch.status, 200);
  const activeMsgs = activeConvAfterBranch.json.messages as Array<{ id: string; content: string }>;
  assert.deepEqual(
    activeMsgs.map((m) => [m.id, m.content]),
    [
      ['b-u1', 'First prompt'],
      ['b-a1', 'First reply'],
      ['b-u2', 'Edited second prompt'],
    ]
  );

  const branchesRes = await api(`/api/conversations/${branchConvId}/branches`, { bearer: userBearer });
  assert.equal(branchesRes.status, 200);
  const branchList = branchesRes.json.branches as Array<{ archivedMessages: Array<{ id: string }> }>;
  assert.equal(branchList.length, 1);
  assert.deepEqual(
    branchList[0].archivedMessages.map((m) => m.id),
    ['b-u2', 'b-a2']
  );

  // Verify MoonPro 1.0.0 chat prompt on image request returns explicit version guidance cleanly
  const imgGate100 = await api('/api/chat/stream', {
    method: 'POST',
    bearer: userBearer,
    body: JSON.stringify({
      conversationId: branchConvId,
      message: 'Create Roblox images',
      aiVersion: 'moonpro-1.0.0',
    }),
  });
  assert.equal(imgGate100.status, 200);
  assert.ok(imgGate100.rawText.includes('MoonPro 1.0.1'));
});
