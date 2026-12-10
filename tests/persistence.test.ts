import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';

function waitForServer(url: string, timeoutMs = 15000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = async () => {
      try {
        const res = await fetch(url);
        if (res.ok) {
          resolve();
          return;
        }
      } catch {
        // retry
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`Server failed to respond at ${url} within ${timeoutMs}ms`));
        return;
      }
      setTimeout(check, 200);
    };
    void check();
  });
}

function spawnMoonProServer(dbPath: string, port: number): { child: ChildProcess; logs: string[] } {
  const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
  const logs: string[] = [];
  const child = spawn(tsxBin, ['server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      MOONPRO_DB_PATH: dbPath,
      MOONPRO_DISABLE_AUTO_MODEL_INIT: 'true',
      MOONPRO_DISABLE_AUTO_BACKUP: 'true',
      NODE_ENV: 'production',
    },
    stdio: 'pipe',
  });
  child.stderr?.on('data', (chunk) => logs.push(String(chunk)));
  child.stdout?.on('data', (chunk) => logs.push(String(chunk)));
  return { child, logs };
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 4000);
    child.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

test('API keys, users, and verified backups persist across real server process restart', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonpro_persist_e2e_'));
  const dbPath = path.join(tmpDir, 'moonpro.db');
  const port = 3491;
  const baseUrl = `http://127.0.0.1:${port}`;
  let createdBackupFile: string | null = null;

  const p1 = spawnMoonProServer(dbPath, port);
  try {
    try {
      await waitForServer(`${baseUrl}/api/v1/health`);
    } catch (err) {
      throw new Error(`${(err as Error).message}\nChild logs:\n${p1.logs.join('')}`);
    }

    // 1. Setup admin & create API key
    const setupRes = await fetch(`${baseUrl}/api/auth/setup-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MoonPro' },
      body: JSON.stringify({
        email: 'persist@moonstudio.local',
        username: 'persistadmin',
        password: 'PersistPassword123!',
      }),
    });
    assert.equal(setupRes.status, 201);
    const setupData = (await setupRes.json()) as { sessionToken: string };
    const token = setupData.sessionToken;

    const createKeyRes = await fetch(`${baseUrl}/api/settings/api-keys`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'MoonPro',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ name: 'Persistent Restart Key' }),
    });
    assert.equal(createKeyRes.status, 201);
    const keyPayload = (await createKeyRes.json()) as {
      apiKey: { id: string; rawKey: string };
      quota: { used: number };
    };
    assert.equal(keyPayload.quota.used, 1);

    // Trigger manual verified SQLite backup
    const backupRes = await fetch(`${baseUrl}/api/admin/backups`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'MoonPro',
        Authorization: `Bearer ${token}`,
      },
    });
    assert.equal(backupRes.status, 201);
    const backupData = (await backupRes.json()) as {
      backup: { fileName: string; verified: boolean; sizeBytes: number };
    };
    const backupFilePath = path.join(process.cwd(), 'storage', 'backups', backupData.backup.fileName);
    createdBackupFile = backupFilePath;
    assert.equal(backupData.backup.verified, true);
    assert.ok(backupData.backup.sizeBytes > 0);
    assert.ok(fs.existsSync(backupFilePath));

    // Confirm backup SQLite DB independently passes quick_check & contains API key row
    const backupDb = new Database(backupFilePath, { readonly: true });
    const qc = backupDb.pragma('quick_check') as Array<{ quick_check: string }>;
    assert.equal(qc[0]?.quick_check, 'ok');
    const backedKeyCount = (
      backupDb.prepare('SELECT COUNT(*) as cnt FROM api_keys WHERE id = ?').get(keyPayload.apiKey.id) as {
        cnt: number;
      }
    ).cnt;
    backupDb.close();
    assert.equal(backedKeyCount, 1);

    // 2. Kill server process completely
    await stopChild(p1.child);

    // 3. Respawn fresh server process using same SQLite DB
    const p2 = spawnMoonProServer(dbPath, port);
    try {
      try {
        await waitForServer(`${baseUrl}/api/v1/health`);
      } catch (err) {
        throw new Error(`${(err as Error).message}\nChild2 logs:\n${p2.logs.join('')}`);
      }

      // Key must still work immediately after restart
      const v1Res = await fetch(`${baseUrl}/api/v1/conversations`, {
        headers: { Authorization: `Bearer ${keyPayload.apiKey.rawKey}` },
      });
      assert.equal(v1Res.status, 200);

      // Key list & quota must reflect persisted key after login
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MoonPro' },
        body: JSON.stringify({
          identifier: 'persist@moonstudio.local',
          password: 'PersistPassword123!',
        }),
      });
      assert.equal(loginRes.status, 200);
      const loginData = (await loginRes.json()) as { sessionToken: string };

      const listRes = await fetch(`${baseUrl}/api/settings/api-keys`, {
        headers: { Authorization: `Bearer ${loginData.sessionToken}` },
      });
      assert.equal(listRes.status, 200);
      const listData = (await listRes.json()) as {
        apiKeys: Array<{ id: string; name: string; status: string }>;
        quota: { used: number };
      };
      assert.equal(listData.quota.used, 1);
      assert.equal(listData.apiKeys[0]?.id, keyPayload.apiKey.id);
      assert.equal(listData.apiKeys[0]?.status, 'active');

      // Revoke and verify immediate rejection
      const revRes = await fetch(`${baseUrl}/api/settings/api-keys/${keyPayload.apiKey.id}/revoke`, {
        method: 'POST',
        headers: {
          'X-Requested-With': 'MoonPro',
          Authorization: `Bearer ${loginData.sessionToken}`,
        },
      });
      assert.equal(revRes.status, 200);

      const rejectedV1 = await fetch(`${baseUrl}/api/v1/conversations`, {
        headers: { Authorization: `Bearer ${keyPayload.apiKey.rawKey}` },
      });
      assert.equal(rejectedV1.status, 401);
    } finally {
      await stopChild(p2.child);
    }
  } finally {
    await stopChild(p1.child);
    if (createdBackupFile) {
      fs.rmSync(createdBackupFile, { force: true });
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
