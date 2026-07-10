import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveWebAssetPath, serveWebAsset } from './webAssets.js';

async function withAssetServer(
  webRoot: string,
  devWebUrl: string,
  run: (baseUrl: string) => Promise<void>
) {
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (await serveWebAsset(req, res, pathname, webRoot, devWebUrl)) return;
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('resolves only assets beneath the built web root', () => {
  const root = path.resolve('/tmp/cockpit-web');
  assert.equal(resolveWebAssetPath(root, '/'), path.join(root, 'index.html'));
  assert.equal(resolveWebAssetPath(root, '/assets/main.js'), path.join(root, 'assets/main.js'));
  assert.equal(resolveWebAssetPath(root, '/../secret'), null);
  assert.equal(resolveWebAssetPath(root, '/%2e%2e/secret'), null);
  assert.equal(resolveWebAssetPath(root, '/%E0%A4%A'), null);
});

test('serves the built cockpit from the backend origin', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mirror-web-'));
  try {
    await fs.mkdir(path.join(root, 'assets'));
    await fs.writeFile(path.join(root, 'index.html'), '<!doctype html><title>Semantic cockpit</title>');
    await fs.writeFile(path.join(root, 'assets', 'main.js'), 'export const ready = true;');
    await withAssetServer(root, '', async (baseUrl) => {
      const index = await fetch(`${baseUrl}/`);
      assert.equal(index.status, 200);
      assert.match(index.headers.get('content-type') || '', /^text\/html/);
      assert.match(await index.text(), /Semantic cockpit/);

      const script = await fetch(`${baseUrl}/assets/main.js`);
      assert.equal(script.status, 200);
      assert.match(script.headers.get('content-type') || '', /^text\/javascript/);
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('redirects the stable backend URL to Vite during development', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mirror-web-'));
  try {
    await withAssetServer(root, 'http://127.0.0.1:5173', async (baseUrl) => {
      const response = await fetch(`${baseUrl}/`, { redirect: 'manual' });
      assert.equal(response.status, 307);
      assert.equal(response.headers.get('location'), 'http://127.0.0.1:5173/');
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
