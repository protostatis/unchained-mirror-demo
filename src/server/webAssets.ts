import fs from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

export function resolveWebAssetPath(webRoot: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (!relative || relative.includes('\0')) return null;
  const root = path.resolve(webRoot);
  const candidate = path.resolve(root, relative);
  return candidate.startsWith(`${root}${path.sep}`) ? candidate : null;
}

export async function serveWebAsset(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  webRoot: string,
  devWebUrl = ''
): Promise<boolean> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;

  if (devWebUrl && (pathname === '/' || pathname === '/index.html')) {
    res.writeHead(307, {
      Location: `${devWebUrl.replace(/\/$/, '')}/`,
      'Cache-Control': 'no-store'
    });
    res.end();
    return true;
  }

  const filePath = resolveWebAssetPath(webRoot, pathname);
  if (!filePath) return false;
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return false;
    const contentType = CONTENT_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': contentType.startsWith('text/html') ? 'no-store' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    res.end(await fs.readFile(filePath));
    return true;
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}
