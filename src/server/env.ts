import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import type { AdapterMode } from './types.js';

function loadDotEnv() {
  const file = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadDotEnv();

function clean(value: string | undefined, fallback = ''): string {
  return (value ?? fallback).trim();
}

function list(value: string | undefined, fallback: string): string[] {
  return clean(value, fallback).split(',').map((item) => item.trim()).filter(Boolean);
}

function enabled(value: string | undefined, fallback = false): boolean {
  const normalized = clean(value).toLowerCase();
  if (!normalized) return fallback;
  return /^(1|true|yes|on)$/.test(normalized);
}

const requestedMode = clean(process.env.UNCHAINED_MODE, 'mock').toLowerCase();

export const config = {
  port: Number.parseInt(clean(process.env.PORT, '8787'), 10) || 8787,
  webRoot: path.resolve(clean(process.env.MIRROR_WEB_ROOT, path.join(process.cwd(), 'dist/web'))),
  devWebUrl: clean(process.env.MIRROR_WEB_DEV_URL).replace(/\/$/, ''),
  mode: (requestedMode === 'mcp' ? 'mcp' : requestedMode === 'webcmd' ? 'webcmd' : requestedMode === 'local' ? 'local' : 'mock') as AdapterMode,
  mcpUrl: clean(process.env.UNCHAINED_MCP_URL, 'https://api.unchainedsky.com/mcp'),
  apiUrl: clean(process.env.UNCHAINED_API_URL, 'https://api.unchainedsky.com').replace(/\/$/, ''),
  apiKey: clean(process.env.UNCHAINED_API_KEY),
  tabId: clean(process.env.UNCHAINED_TAB_ID, 'auto'),
  sessionId: clean(process.env.UNCHAINED_SESSION_ID),
  bridgeAgentId: clean(process.env.UNCHAINED_BRIDGE_AGENT_ID) || clean(process.env.UNCHAINED_AGENT_ID),
  chromeUserDataDir: clean(process.env.UNCHAINED_CHROME_USER_DATA_DIR),
  localChromePort: Math.max(1, Number.parseInt(clean(process.env.UNCHAINED_PORT, '9222'), 10) || 9222),
  profileChromePort: Math.max(1, Number.parseInt(clean(process.env.UNCHAINED_PROFILE_PORT, '9333'), 10) || 9333),
  defaultTarget: clean(process.env.MIRROR_DEFAULT_TARGET, 'https://www.engadget.com/'),
  allowedOrigins: list(process.env.MIRROR_ALLOWED_ORIGINS, 'http://127.0.0.1:8787,http://localhost:8787,http://127.0.0.1:5173,http://localhost:5173'),
  allowPrivateTargets: enabled(process.env.MIRROR_ALLOW_PRIVATE_TARGETS),
  unbrowserProbe: enabled(process.env.MIRROR_UNBROWSER_PROBE, true),
  visualProof: enabled(process.env.MIRROR_VISUAL_PROOF),
  patchIntervalMs: Math.max(200, Number.parseInt(clean(process.env.MIRROR_PATCH_INTERVAL_MS, '500'), 10) || 500),
  openCodeObserverEnabled: enabled(process.env.OPENCODE_OBSERVER_ENABLED, true),
  openCodeServerUrl: clean(process.env.OPENCODE_SERVER_URL, 'http://127.0.0.1:4096').replace(/\/$/, ''),
  openCodeDirectory: clean(process.env.OPENCODE_DIRECTORY, process.cwd()),
  openCodeUsername: clean(process.env.OPENCODE_SERVER_USERNAME, 'opencode'),
  openCodePassword: clean(process.env.OPENCODE_SERVER_PASSWORD),
  openCodeSessionLimit: Math.min(100, Math.max(1, Number.parseInt(clean(process.env.OPENCODE_SESSION_LIMIT, '30'), 10) || 30)),
  openCodeMessageLimit: Math.min(200, Math.max(1, Number.parseInt(clean(process.env.OPENCODE_MESSAGE_LIMIT, '80'), 10) || 80)),
  openCodeHttpTimeoutMs: Math.max(1000, Number.parseInt(clean(process.env.OPENCODE_HTTP_TIMEOUT_MS, '10000'), 10) || 10000),
  openCodeObserverSettleMs: Math.max(100, Number.parseInt(clean(process.env.OPENCODE_OBSERVER_SETTLE_MS, '400'), 10) || 400),
  openCodeMcpNames: list(process.env.OPENCODE_UNCHAINED_MCP_NAMES, 'unchainedsky,unchained')
};
