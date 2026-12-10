import crypto from 'node:crypto';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function generateToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function sanitizeFilename(name: string): string {
  const base = path.basename(name || 'file').replace(/[^\w.\- ]+/g, '_').trim();
  return base.slice(0, 140) || 'file';
}

export function resolveSafePath(baseDir: string, targetSegment: string): string {
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, targetSegment);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('PATH_TRAVERSAL_BLOCKED');
  }
  return resolved;
}

function isBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      return isBlockedIp(lower.replace('::ffff:', ''));
    }
    return false;
  }
  return true;
}

export async function validatePublicWebUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('INVALID_URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('UNSUPPORTED_URL_SCHEME');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('BLOCKED_PRIVATE_HOST');
  }

  if (net.isIP(host)) {
    if (isBlockedIp(host)) {
      throw new Error('BLOCKED_PRIVATE_IP');
    }
    return parsed;
  }

  try {
    const addresses = await dns.lookup(host, { all: true });
    if (!addresses.length) {
      throw new Error('DNS_RESOLUTION_FAILED');
    }
    for (const entry of addresses) {
      if (isBlockedIp(entry.address)) {
        throw new Error('BLOCKED_PRIVATE_IP');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'BLOCKED_PRIVATE_IP') {
      throw err;
    }
    throw new Error('DNS_RESOLUTION_FAILED');
  }

  return parsed;
}
