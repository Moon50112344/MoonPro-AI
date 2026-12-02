import crypto from 'node:crypto';
import { Router } from 'express';
import { getConfig } from '../config/env.ts';
import { getDb } from '../database/db.ts';
import { attachAuthIfPresent, clearSessionCookie, requireAuth, setSessionCookie } from '../middleware/authMiddleware.ts';
import { generateToken, hashPassword, hashToken, verifyPassword } from '../security/auth.ts';
import { createRateLimiter } from '../security/rateLimit.ts';
import { writeLog } from '../services/logger.ts';

const router = Router();
const authLimiter = createRateLimiter({ windowMs: 60_000, max: 30, name: 'auth' });

function createSessionForUser(
  userId: string,
  reqHeaderUa?: string,
  ip?: string
): { rawCookieToken: string; rawBearerToken: string; expiresAt: string } {
  const db = getDb();
  const cfg = getConfig();
  const rawCookieToken = generateToken(32);
  const rawBearerToken = generateToken(32);
  const tokenHash = hashToken(rawCookieToken);
  const bearerHash = hashToken(rawBearerToken);
  const expiresAt = new Date(Date.now() + cfg.sessionTtlMs).toISOString();

  // Opportunistic cleanup of expired sessions
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());

  db.prepare(`
    INSERT INTO sessions (id, user_id, token_hash, bearer_hash, user_agent, ip_address, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    userId,
    tokenHash,
    bearerHash,
    (reqHeaderUa || '').slice(0, 200),
    ip || '',
    expiresAt
  );

  return { rawCookieToken, rawBearerToken, expiresAt };
}

function refreshSessionBearerToken(sessionId: string): string {
  const db = getDb();
  const rawBearerToken = generateToken(32);
  const bearerHash = hashToken(rawBearerToken);
  db.prepare('UPDATE sessions SET bearer_hash = ? WHERE id = ?').run(bearerHash, sessionId);
  return rawBearerToken;
}

router.get('/status', (req, res) => {
  const db = getDb();
  const userCount = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  const user = attachAuthIfPresent(req);

  let sessionToken: string | undefined;
  if (user?.sessionId) {
    sessionToken = refreshSessionBearerToken(user.sessionId);
  }

  res.json({
    hasUsers: userCount > 0,
    requiresAdminSetup: userCount === 0,
    authenticated: Boolean(user),
    sessionToken: sessionToken || null,
    authFailureCode: user ? null : req.authFailure?.code || null,
    user: user
      ? {
          id: user.id,
          email: user.email,
          username: user.username,
          displayName: user.displayName,
          role: user.role,
        }
      : null,
  });
});

router.post('/setup-admin', authLimiter, (req, res) => {
  const db = getDb();
  const { email, username, displayName, password } = req.body || {};

  if (!email || !password || String(password).length < 8) {
    res.status(400).json({
      error: 'Valid email and a password of at least 8 characters are required.',
      code: 'VALIDATION_ERROR',
    });
    return;
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const cleanUsername = String(username || normalizedEmail.split('@')[0])
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 40) || 'admin';
  const cleanDisplay = String(displayName || cleanUsername).trim().slice(0, 60) || 'Moon Studio Admin';
  const passwordHash = hashPassword(String(password));
  const userId = crypto.randomUUID();

  try {
    const setupTx = db.transaction(() => {
      const existingCount = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
      if (existingCount > 0) {
        throw new Error('ADMIN_ALREADY_CLAIMED');
      }
      db.prepare(`
        INSERT INTO users (id, email, username, display_name, password_hash, role)
        VALUES (?, ?, ?, ?, ?, 'admin')
      `).run(userId, normalizedEmail, cleanUsername, cleanDisplay, passwordHash);

      db.prepare('INSERT INTO user_settings (user_id) VALUES (?)').run(userId);
      db.prepare(`
        INSERT INTO admin_logs (id, admin_user_id, action, target_type, target_id, details_json)
        VALUES (?, ?, 'initial_admin_setup', 'user', ?, '{}')
      `).run(crypto.randomUUID(), userId, userId);
    });
    setupTx();
  } catch (err) {
    if (err instanceof Error && err.message === 'ADMIN_ALREADY_CLAIMED') {
      res.status(409).json({
        error: 'Initial administrator account has already been configured. Please sign in.',
        code: 'ADMIN_ALREADY_CLAIMED',
      });
      return;
    }
    res.status(400).json({ error: 'Unable to create administrator account.', code: 'SETUP_FAILED' });
    return;
  }

  const cfg = getConfig();
  const session = createSessionForUser(userId, req.headers['user-agent'], req.ip);
  setSessionCookie(req, res, session.rawCookieToken, cfg.sessionTtlMs);
  writeLog('AUDIT', 'Initial MoonPro administrator account created', { userId });

  res.status(201).json({
    sessionToken: session.rawBearerToken,
    expiresAt: session.expiresAt,
    user: {
      id: userId,
      email: normalizedEmail,
      username: cleanUsername,
      displayName: cleanDisplay,
      role: 'admin',
    },
  });
});

router.post('/register', authLimiter, (req, res) => {
  const db = getDb();
  const { email, username, displayName, password } = req.body || {};

  if (!email || !password || String(password).length < 8) {
    res.status(400).json({
      error: 'Valid email and password (minimum 8 characters) are required.',
      code: 'VALIDATION_ERROR',
    });
    return;
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    res.status(400).json({ error: 'Invalid email address format.', code: 'VALIDATION_ERROR' });
    return;
  }

  const cleanUsername =
    String(username || normalizedEmail.split('@')[0])
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 40) || `user_${crypto.randomBytes(3).toString('hex')}`;
  const cleanDisplay = String(displayName || cleanUsername).trim().slice(0, 60) || cleanUsername;
  const userId = crypto.randomUUID();
  const passwordHash = hashPassword(String(password));

  const userCount = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  const assignedRole: 'user' | 'admin' = userCount === 0 ? 'admin' : 'user';

  try {
    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO users (id, email, username, display_name, password_hash, role)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(userId, normalizedEmail, cleanUsername, cleanDisplay, passwordHash, assignedRole);
      db.prepare('INSERT INTO user_settings (user_id) VALUES (?)').run(userId);
    });
    tx();
  } catch {
    res.status(409).json({
      error: 'An account with that email or username already exists.',
      code: 'ACCOUNT_EXISTS',
    });
    return;
  }

  const cfg = getConfig();
  const session = createSessionForUser(userId, req.headers['user-agent'], req.ip);
  setSessionCookie(req, res, session.rawCookieToken, cfg.sessionTtlMs);
  writeLog('INFO', 'User registered', { userId, role: assignedRole });

  res.status(201).json({
    sessionToken: session.rawBearerToken,
    expiresAt: session.expiresAt,
    user: {
      id: userId,
      email: normalizedEmail,
      username: cleanUsername,
      displayName: cleanDisplay,
      role: assignedRole,
    },
  });
});

router.post('/login', authLimiter, (req, res) => {
  const db = getDb();
  const { identifier, email, password } = req.body || {};
  const loginId = String(identifier || email || '').trim().toLowerCase();

  if (!loginId || !password) {
    res.status(400).json({ error: 'Email/username and password are required.', code: 'VALIDATION_ERROR' });
    return;
  }

  const row = db
    .prepare('SELECT * FROM users WHERE lower(email) = ? OR lower(username) = ?')
    .get(loginId, loginId) as Record<string, unknown> | undefined;

  if (!row || !verifyPassword(String(password), String(row.password_hash))) {
    res.status(401).json({ error: 'Invalid credentials.', code: 'AUTHENTICATION_FAILED' });
    return;
  }

  if (Number(row.is_active) !== 1) {
    res.status(403).json({ error: 'Account is disabled by administrator.', code: 'PERMISSION_DENIED' });
    return;
  }

  const cfg = getConfig();
  const session = createSessionForUser(String(row.id), req.headers['user-agent'], req.ip);
  setSessionCookie(req, res, session.rawCookieToken, cfg.sessionTtlMs);
  writeLog('INFO', 'User signed in', { userId: String(row.id) });

  res.json({
    sessionToken: session.rawBearerToken,
    expiresAt: session.expiresAt,
    user: {
      id: String(row.id),
      email: String(row.email),
      username: String(row.username),
      displayName: String(row.display_name),
      role: row.role as 'user' | 'admin',
    },
  });
});

router.post('/logout', (req, res) => {
  const db = getDb();
  const rawCookie = (req.cookies?.moonpro_session as string | undefined) || '';
  if (rawCookie) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawCookie));
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token && !token.startsWith('mp_live_')) {
      const h = hashToken(token);
      db.prepare('DELETE FROM sessions WHERE bearer_hash = ? OR token_hash = ?').run(h, h);
    }
  }
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.authUser });
});

export default router;
