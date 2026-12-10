import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getDb } from '../database/db.ts';
import { hashToken } from '../security/auth.ts';

export interface AuthenticatedUser {
  id: string;
  email: string;
  username: string;
  displayName: string;
  role: 'user' | 'admin';
  authMethod: 'session' | 'api_key';
  sessionId?: string;
  apiKeyId?: string;
  apiScopes?: string[];
}

export type AuthFailureCode =
  | 'AUTHENTICATION_REQUIRED'
  | 'SESSION_EXPIRED'
  | 'INVALID_SESSION'
  | 'CSRF_VALIDATION_FAILED'
  | 'ACCOUNT_DISABLED';

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
      authFailure?: { code: AuthFailureCode; message: string };
    }
  }
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  if (fwdProto.split(',').some((p) => p.trim() === 'https')) return true;
  const origin = String(req.headers.origin || '').toLowerCase();
  if (origin.startsWith('https://')) return true;
  const referer = String(req.headers.referer || '').toLowerCase();
  if (referer.startsWith('https://')) return true;
  return false;
}

export function setSessionCookie(req: Request, res: Response, rawToken: string, maxAgeMs: number): void {
  const isHttps = isHttpsRequest(req);
  const parts = [
    `moonpro_session=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps = isHttpsRequest(req);
  const parts = ['moonpro_session=', 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function verifyCsrfForCookieMutation(req: Request): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
  if (req.headers['x-requested-with'] === 'MoonPro') return true;
  const origin = req.headers.origin;
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  const primaryHost = rawHost.split(',')[0].trim();
  if (origin && primaryHost) {
    try {
      const parsed = new URL(origin);
      return parsed.host === primaryHost || parsed.hostname === primaryHost.split(':')[0];
    } catch {
      return false;
    }
  }
  return false;
}

function resolveSessionRowByHash(
  column: 'token_hash' | 'bearer_hash',
  tokenHash: string
): { user?: AuthenticatedUser; failure?: { code: AuthFailureCode; message: string } } {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT s.id as session_id, s.expires_at, u.id, u.email, u.username, u.display_name, u.role, u.is_active
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.${column} = ?`
    )
    .get(tokenHash) as Record<string, unknown> | undefined;

  if (!row) {
    return {
      failure: {
        code: 'INVALID_SESSION',
        message: 'Session is invalid or has been signed out. Please sign in again.',
      },
    };
  }

  if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.session_id);
    return {
      failure: {
        code: 'SESSION_EXPIRED',
        message: 'Your session has expired. Please sign in again.',
      },
    };
  }

  if (Number(row.is_active) !== 1) {
    return {
      failure: {
        code: 'ACCOUNT_DISABLED',
        message: 'Account is disabled by administrator.',
      },
    };
  }

  return {
    user: {
      id: String(row.id),
      email: String(row.email),
      username: String(row.username),
      displayName: String(row.display_name),
      role: row.role as 'user' | 'admin',
      authMethod: 'session',
      sessionId: String(row.session_id),
    },
  };
}

export function attachAuthIfPresent(req: Request): AuthenticatedUser | null {
  const db = getDb();
  req.authFailure = undefined;

  // 1. Check Bearer header (API key or in-memory session bearer token)
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      if (token.startsWith('mp_live_')) {
        const keyHash = hashToken(token);
        const row = db
          .prepare(
            `SELECT k.id as key_id, k.key_hash, k.scopes, k.status, k.revoked_at, k.deleted_at, u.id, u.email, u.username, u.display_name, u.role, u.is_active
             FROM api_keys k
             JOIN users u ON u.id = k.user_id
             WHERE k.key_hash = ?`
          )
          .get(keyHash) as Record<string, unknown> | undefined;

        const storedHash = row ? Buffer.from(String(row.key_hash || ''), 'hex') : null;
        const computedHash = Buffer.from(keyHash, 'hex');
        const hashMatch =
          Boolean(storedHash) &&
          storedHash!.length === computedHash.length &&
          crypto.timingSafeEqual(storedHash!, computedHash);

        const isKeyActive =
          Boolean(row) &&
          hashMatch &&
          String(row!.status || 'active') === 'active' &&
          !row!.revoked_at &&
          !row!.deleted_at &&
          Number(row!.is_active) === 1;

        if (isKeyActive && row) {
          db.prepare("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?").run(row.key_id);
          const user: AuthenticatedUser = {
            id: String(row.id),
            email: String(row.email),
            username: String(row.username),
            displayName: String(row.display_name),
            role: row.role as 'user' | 'admin',
            authMethod: 'api_key',
            apiKeyId: String(row.key_id),
            apiScopes: String(row.scopes || '').split(',').map((s) => s.trim()).filter(Boolean),
          };
          req.authUser = user;
          return user;
        }
        req.authFailure = {
          code: 'INVALID_SESSION',
          message: 'API key is invalid, revoked, or deleted.',
        };
        return null;
      }

      const tokenHash = hashToken(token);
      // Support both paired bearer_hash and legacy/direct token_hash
      const byBearer = resolveSessionRowByHash('bearer_hash', tokenHash);
      if (byBearer.user) {
        req.authUser = byBearer.user;
        return byBearer.user;
      }
      const byPrimary = resolveSessionRowByHash('token_hash', tokenHash);
      if (byPrimary.user) {
        req.authUser = byPrimary.user;
        return byPrimary.user;
      }
      req.authFailure = byBearer.failure?.code === 'SESSION_EXPIRED' ? byBearer.failure : byPrimary.failure;
    }
  }

  // 2. Check HttpOnly cookie (falls back cleanly if Bearer header absent or superseded)
  const rawCookie = (req.cookies?.moonpro_session as string | undefined) || '';
  if (rawCookie) {
    const cookieResult = resolveSessionRowByHash('token_hash', hashToken(rawCookie));
    if (cookieResult.user) {
      if (!verifyCsrfForCookieMutation(req)) {
        req.authFailure = {
          code: 'CSRF_VALIDATION_FAILED',
          message: 'Request origin check failed. Please refresh and try again.',
        };
        return null;
      }
      req.authUser = cookieResult.user;
      req.authFailure = undefined;
      return cookieResult.user;
    }
    req.authFailure = cookieResult.failure;
  }

  if (!req.authFailure) {
    req.authFailure = {
      code: 'AUTHENTICATION_REQUIRED',
      message: 'Authentication required. Please sign in to MoonPro.',
    };
  }
  return null;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const user = attachAuthIfPresent(req);
  if (!user) {
    const failure = req.authFailure || {
      code: 'AUTHENTICATION_REQUIRED',
      message: 'Authentication required. Please sign in to MoonPro.',
    };
    const status = failure.code === 'ACCOUNT_DISABLED' || failure.code === 'CSRF_VALIDATION_FAILED' ? 403 : 401;
    res.status(status).json({
      error: failure.message,
      code: failure.code,
    });
    return;
  }
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const user = attachAuthIfPresent(req);
  if (!user) {
    const failure = req.authFailure || {
      code: 'AUTHENTICATION_REQUIRED',
      message: 'Authentication required.',
    };
    const status = failure.code === 'ACCOUNT_DISABLED' || failure.code === 'CSRF_VALIDATION_FAILED' ? 403 : 401;
    res.status(status).json({ error: failure.message, code: failure.code });
    return;
  }
  if (user.role !== 'admin') {
    res.status(403).json({ error: 'Administrator privileges required.', code: 'PERMISSION_DENIED' });
    return;
  }
  next();
}
