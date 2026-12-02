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

  // Image/Video generation endpoints honestly enforce unavailability
  const imgGen = await api('/api/v1/images/generate', {
    method: 'POST',
    bearer: rawApiKey,
    body: JSON.stringify({ prompt: 'a moon' }),
  });
  assert.equal(imgGen.status, 503);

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
});
