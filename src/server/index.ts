import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { config } from './env.js';
import { LocalUnchainedClient } from './localClient.js';
import {
  DRAIN_MIRROR_EXPRESSION,
  INSTALL_MIRROR_EXPRESSION,
  mirrorActionExpression,
  mirrorPayloadChunkExpression,
  type MirrorActionInput,
  type MirrorChunkManifest,
  type MirrorPatchPayload,
  type MirrorSnapshotPayload
} from './mirrorCapture.js';
import { UnchainedMcpClient } from './mcpClient.js';
import { MockBrowserClient } from './mockClient.js';
import { normalizeSession, normalizeToolPart, OpenCodeClient, type OpenCodeEvent } from './openCodeClient.js';
import { targetUrlFromInput } from './pageExtract.js';
import type {
  BrowserController,
  EventProvenance,
  MirrorDocumentPatch,
  MirrorDocumentSnapshot,
  MirrorEvent,
  OpenCodeConnectionState,
  OpenCodeSessionSummary,
  OpenCodeToolNotification,
  ViewerMode
} from './types.js';
import { UnchainedWebCmdClient } from './unchainedClient.js';
import { probeWithUnbrowser } from './unbrowserClient.js';
import { serveWebAsset } from './webAssets.js';

const WS_PROTOCOL = 'unchained-mirror-v1';
const TOKEN_PROTOCOL_PREFIX = 'mirror-token.';
const SESSION_TTL_MS = 5 * 60 * 1000;
const MAX_REQUEST_BYTES = 64 * 1024;
const MIRROR_CHUNK_CHARS = 128 * 1024;
const MAX_MIRROR_PAYLOAD_CHARS = 4 * 1024 * 1024;

type LiveMirror = {
  runId: string;
  kind: 'manual' | 'observer';
  observerSessionId?: string;
  browser: BrowserController;
  provenance: EventProvenance;
  timer: ReturnType<typeof setTimeout> | null;
  polling: boolean;
  stopped: boolean;
  emptyPolls: number;
  errors: number;
  resyncRequested: boolean;
};

type ViewerSession = {
  token: string;
  socket: WebSocket | null;
  createdAt: number;
  lastSeenAt: number;
  mirror: LiveMirror | null;
  viewerMode: ViewerMode;
  observerSession: OpenCodeSessionSummary | null;
  observerGeneration: number;
  observerTimer: ReturnType<typeof setTimeout> | null;
  observerSelectionPending: boolean;
  completedObserverTools: Set<string>;
};

const sessions = new Map<string, ViewerSession>();
let activeRunId: string | null = null;
let sourceTransition = false;
let sourceTail: Promise<void> = Promise.resolve();

function now() {
  return new Date().toISOString();
}

function createController(): BrowserController {
  if (config.mode === 'mcp') return new UnchainedMcpClient();
  if (config.mode === 'webcmd') return new UnchainedWebCmdClient();
  if (config.mode === 'local') return new LocalUnchainedClient();
  return new MockBrowserClient();
}

const browserController = createController();
const openCode = new OpenCodeClient();

function withSourceOperation<T>(operation: () => Promise<T>): Promise<T> {
  const current = sourceTail.then(operation, operation);
  sourceTail = current.then(() => undefined, () => undefined);
  return current;
}

function requestOrigin(req: http.IncomingMessage): string {
  return typeof req.headers.origin === 'string' ? req.headers.origin : '';
}

function isAllowedOrigin(req: http.IncomingMessage): boolean {
  const origin = requestOrigin(req);
  return !origin || config.allowedOrigins.includes(origin);
}

function json(req: http.IncomingMessage, res: http.ServerResponse, status: number, body: unknown) {
  const origin = requestOrigin(req);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Headers': 'Content-Type, X-Mirror-Token',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    Vary: 'Origin'
  };
  if (origin && config.allowedOrigins.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_REQUEST_BYTES) throw new Error(`request body exceeds ${MAX_REQUEST_BYTES} bytes`);
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) as Record<string, unknown> : {};
}

function createSession(): ViewerSession {
  const token = crypto.randomBytes(32).toString('hex');
  const session: ViewerSession = {
    token,
    socket: null,
    createdAt: Date.now(),
    lastSeenAt: Date.now(),
    mirror: null,
    viewerMode: config.openCodeObserverEnabled ? 'opencode-observer' : 'manual',
    observerSession: null,
    observerGeneration: 0,
    observerTimer: null,
    observerSelectionPending: false,
    completedObserverTools: new Set()
  };
  sessions.set(token, session);
  return session;
}

function requestToken(req: http.IncomingMessage): string {
  return typeof req.headers['x-mirror-token'] === 'string' ? req.headers['x-mirror-token'] : '';
}

function sessionForRequest(req: http.IncomingMessage): ViewerSession | null {
  const session = sessions.get(requestToken(req)) || null;
  if (session) session.lastSeenAt = Date.now();
  return session;
}

function websocketToken(req: http.IncomingMessage): string {
  const protocols = String(req.headers['sec-websocket-protocol'] || '').split(',').map((value) => value.trim());
  return protocols.find((value) => value.startsWith(TOKEN_PROTOCOL_PREFIX))?.slice(TOKEN_PROTOCOL_PREFIX.length) || '';
}

function send(session: ViewerSession, event: MirrorEvent) {
  if (session.socket?.readyState !== WebSocket.OPEN) return;
  session.socket.send(JSON.stringify(event));
}

function parseEvaluation<T>(raw: string): T {
  let value: unknown = JSON.parse(raw);
  if (typeof value === 'string') value = JSON.parse(value);
  return value as T;
}

function isChunkManifest(value: unknown): value is MirrorChunkManifest {
  if (!value || typeof value !== 'object') return false;
  const manifest = value as Partial<MirrorChunkManifest>;
  return manifest.__unchainedMirrorChunks === 1 &&
    typeof manifest.length === 'number' &&
    Number.isSafeInteger(manifest.length) &&
    manifest.length > 0 &&
    manifest.length <= MAX_MIRROR_PAYLOAD_CHARS;
}

async function evaluateMirrorPayload<T>(browser: BrowserController, expression: string): Promise<T> {
  return withSourceOperation(async () => {
    const initial = parseEvaluation<T | MirrorChunkManifest>(await browser.evaluate(expression));
    if (!isChunkManifest(initial)) return initial as T;

    const chunks: string[] = [];
    for (let offset = 0; offset < initial.length; offset += MIRROR_CHUNK_CHARS) {
      const length = Math.min(MIRROR_CHUNK_CHARS, initial.length - offset);
      const release = offset + length === initial.length;
      const raw = await browser.evaluate(mirrorPayloadChunkExpression(offset, length, release));
      const chunk = typeof raw === 'string' && raw.length >= 2 && raw[0] === '"' && raw[raw.length - 1] === '"'
        ? JSON.parse(raw) as string
        : raw as string;
      if (chunk.length !== length) throw new Error(`mirror payload chunk mismatch at ${offset}: got ${chunk.length}, expected ${length}`);
      chunks.push(chunk);
    }
    const encoded = chunks.join('');
    if (encoded.length !== initial.length) throw new Error('mirror payload length mismatch');
    return parseEvaluation<T>(encoded);
  });
}

function stopMirror(session: ViewerSession, reason?: string) {
  const mirror = session.mirror;
  if (!mirror) return;
  mirror.stopped = true;
  if (mirror.timer) clearTimeout(mirror.timer);
  session.mirror = null;
  if (reason) {
    send(session, {
      type: 'agent.step',
      label: 'Live mirror stopped',
      detail: reason,
      status: 'done',
      provenance: mirror.provenance,
      runId: mirror.runId,
      at: now()
    });
  }
}

function clearObserverTimer(session: ViewerSession) {
  if (session.observerTimer) clearTimeout(session.observerTimer);
  session.observerTimer = null;
}

function stopOtherMirrors(owner: ViewerSession) {
  for (const session of sessions.values()) {
    if (session !== owner && session.mirror) stopMirror(session, 'The source tab was assigned to a newer viewer run.');
  }
  if (owner.mirror) stopMirror(owner);
}

function wrapSnapshot(runId: string, payload: MirrorSnapshotPayload, resync = false): MirrorDocumentSnapshot {
  return {
    runId,
    seq: 0,
    document: {
      url: payload.url,
      title: payload.title,
      doctype: payload.doctype,
      head: payload.head,
      body: payload.body,
      htmlAttrs: payload.htmlAttrs,
      bodyAttrs: payload.bodyAttrs,
      hash: resync ? `${payload.hash}-${Date.now().toString(36)}` : payload.hash
    },
    viewport: payload.viewport,
    fidelity: payload.fidelity,
    adoptedStyles: payload.adoptedStyles,
    transport: { rawBytes: payload.rawBytes }
  };
}

async function captureSnapshot(session: ViewerSession, mirror: LiveMirror, resync = false) {
  const payload = await evaluateMirrorPayload<MirrorSnapshotPayload>(mirror.browser, INSTALL_MIRROR_EXPRESSION);
  if (mirror.stopped || session.mirror !== mirror || !sessions.has(session.token)) return null;
  const snapshot = wrapSnapshot(mirror.runId, payload, resync);
  send(session, {
    type: 'mirror.snapshot',
    snapshot,
    provenance: mirror.provenance,
    runId: mirror.runId,
    at: now()
  });
  return snapshot;
}

function schedulePoll(session: ViewerSession, mirror: LiveMirror) {
  if (mirror.stopped || session.mirror !== mirror) return;
  if (mirror.timer) clearTimeout(mirror.timer);
  const delay = mirror.emptyPolls > 8 ? Math.min(2000, config.patchIntervalMs * 3) : config.patchIntervalMs;
  mirror.timer = setTimeout(() => void pollMirror(session, mirror), delay);
}

async function pollMirror(session: ViewerSession, mirror: LiveMirror) {
  if (mirror.stopped || session.mirror !== mirror || mirror.polling) return;
  mirror.polling = true;
  try {
    if (mirror.resyncRequested) {
      mirror.resyncRequested = false;
      const snapshot = await captureSnapshot(session, mirror, true);
      if (!snapshot) return;
      mirror.errors = 0;
      mirror.emptyPolls = 0;
      return;
    }
    const patch = await evaluateMirrorPayload<MirrorPatchPayload>(mirror.browser, DRAIN_MIRROR_EXPRESSION);
    if (mirror.stopped || session.mirror !== mirror || !sessions.has(session.token)) return;
    mirror.errors = 0;
    if (patch.resetRequired) {
      const snapshot = await captureSnapshot(session, mirror, true);
      if (!snapshot) return;
      mirror.emptyPolls = 0;
    } else if (patch.operations.length > 0) {
      const documentPatch: MirrorDocumentPatch = {
        runId: mirror.runId,
        seq: patch.seq,
        previousSeq: patch.previousSeq,
        operations: patch.operations,
        transport: { rawBytes: patch.rawBytes }
      };
      send(session, {
        type: 'mirror.patch',
        patch: documentPatch,
        provenance: mirror.provenance,
        runId: mirror.runId,
        at: now()
      });
      mirror.emptyPolls = 0;
    } else {
      mirror.emptyPolls += 1;
    }
  } catch (err) {
    mirror.errors += 1;
    if (mirror.errors >= 3) {
      send(session, {
        type: 'agent.step',
        label: 'Live patch stream paused',
        detail: (err as Error).message,
        status: 'error',
        provenance: mirror.provenance,
        runId: mirror.runId,
        at: now()
      });
      stopMirror(session);
      return;
    }
  } finally {
    mirror.polling = false;
    if (!mirror.stopped && session.mirror === mirror) schedulePoll(session, mirror);
  }
}

function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const value = address.toLowerCase();
  return value === '::1' || value === '::' || value.startsWith('fc') || value.startsWith('fd') ||
    /^fe[89ab]/.test(value) || value.startsWith('::ffff:127.') || value.startsWith('::ffff:10.') ||
    value.startsWith('::ffff:192.168.');
}

async function validateTarget(raw: string): Promise<string> {
  const parsed = new URL(targetUrlFromInput(raw));
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('target must use http or https');
  if (parsed.username || parsed.password) throw new Error('target URLs cannot contain credentials');
  if (config.allowPrivateTargets) return parsed.href;
  if (parsed.hostname === 'localhost' || parsed.hostname.endsWith('.local')) throw new Error('private targets are disabled');
  const addresses = net.isIP(parsed.hostname)
    ? [{ address: parsed.hostname }]
    : await dns.lookup(parsed.hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error('private or unresolved targets are disabled');
  }
  return parsed.href;
}

async function healthBody() {
  const browser = browserController;
  const source = await browser.sourceStatus().catch((err) => ({
    mode: browser.mode,
    ...browser.provenance(),
    tabId: config.tabId || 'auto',
    headless: null,
    connected: false,
    error: (err as Error).message
  }));
  return { ok: true, mode: config.mode, port: config.port, source, opencode: openCode.status() };
}

async function runPageMirror(session: ViewerSession, runId: string, target: string) {
  stopOtherMirrors(session);
  const browser = browserController;
  const provenance = browser.provenance();
  send(session, { type: 'session.start', runId, topic: target, mode: browser.mode, viewerMode: 'manual', provenance, at: now() });

  try {
    const url = await validateTarget(target);
    const probePromise = config.unbrowserProbe && browser.mode !== 'mock'
      ? probeWithUnbrowser(url)
      : Promise.resolve(null);

    send(session, {
      type: 'agent.step',
      label: 'Navigating source browser',
      detail: url,
      status: 'running',
      provenance,
      runId,
      at: now()
    });
    const navResult = await withSourceOperation(() => browser.navigate(url));
    send(session, {
      type: 'agent.step',
      label: 'Navigation complete',
      detail: navResult.slice(0, 240),
      status: 'done',
      provenance,
      runId,
      at: now()
    });

    const probe = await probePromise;
    if (probe) send(session, { type: 'source.probe', probe, provenance, runId, at: now() });

    const page = await withSourceOperation(() => browser.extractPageState());
    if (!config.allowPrivateTargets) await validateTarget(page.url);
    send(session, { type: 'browser.url', url: page.url, title: page.title, provenance, runId, at: now() });
    send(session, { type: 'page.state', page, provenance, runId, at: now() });

    if (browser.mode !== 'mock') {
      if (!sessions.has(session.token) || session.socket?.readyState !== WebSocket.OPEN) return;
      const mirror: LiveMirror = {
        runId,
        kind: 'manual',
        browser,
        provenance,
        timer: null,
        polling: false,
        stopped: false,
        emptyPolls: 0,
        errors: 0,
        resyncRequested: false
      };
      session.mirror = mirror;
      const snapshot = await captureSnapshot(session, mirror);
      if (!snapshot) return;
      send(session, {
        type: 'agent.step',
        label: 'High-fidelity mirror ready',
        detail: `${snapshot.transport.rawBytes.toLocaleString()} raw bytes; ${snapshot.fidelity.omittedSensitiveFields} sensitive fields omitted.`,
        status: 'done',
        provenance,
        runId,
        at: now()
      });
      schedulePoll(session, mirror);
    }

    if (config.visualProof && browser.screenshot && browser.mode !== 'mock') {
      const shot = await browser.screenshot();
      send(session, { type: 'browser.snapshot', ...shot, provenance, runId, at: now() });
    }

    send(session, { type: 'agent.done', summary: `Mirroring ${page.title || page.url} from ${page.source}.`, provenance, runId, at: now() });
  } catch (err) {
    send(session, { type: 'agent.error', message: (err as Error).message, provenance, runId, at: now() });
    stopMirror(session);
  } finally {
    if (activeRunId === runId) activeRunId = null;
  }
}

async function attachObserverMirror(session: ViewerSession, generation: number, reason: string) {
  if (session.viewerMode !== 'opencode-observer' || !session.observerSession) return;
  if (session.observerGeneration !== generation || session.socket?.readyState !== WebSocket.OPEN) return;
  if (browserController.mode !== 'local') {
    send(session, {
      type: 'agent.error',
      message: 'OpenCode observer mode requires UNCHAINED_MODE=local so detailed mirror state stays on this machine.',
      at: now()
    });
    return;
  }
  if (sourceTransition || activeRunId) {
    scheduleObserverRefresh(session, undefined, 'source-busy');
    return;
  }

  stopOtherMirrors(session);
  const observerSession = session.observerSession;
  const runId = crypto.randomUUID();
  const browser = browserController;
  let provenance = browser.provenance();
  send(session, {
    type: 'session.start',
    runId,
    topic: observerSession.title,
    mode: browser.mode,
    viewerMode: 'opencode-observer',
    observerSessionId: observerSession.id,
    provenance,
    at: now()
  });
  send(session, {
    type: 'agent.step',
    label: 'Attaching to agent browser',
    detail: reason,
    status: 'running',
    provenance,
    runId,
    at: now()
  });

  try {
    if (browser.pinCurrentTab) {
      const source = await withSourceOperation(() => browser.pinCurrentTab!());
      provenance = { ...browser.provenance(), tabId: source.tabId };
    }
    if (session.observerGeneration !== generation || session.observerSession?.id !== observerSession.id) return;
    const page = await withSourceOperation(() => browser.extractPageState());
    if (!config.allowPrivateTargets) await validateTarget(page.url);
    if (session.observerGeneration !== generation || session.observerSession?.id !== observerSession.id) return;

    send(session, { type: 'browser.url', url: page.url, title: page.title, provenance, runId, at: now() });
    send(session, { type: 'page.state', page, provenance, runId, at: now() });
    const mirror: LiveMirror = {
      runId,
      kind: 'observer',
      observerSessionId: observerSession.id,
      browser,
      provenance,
      timer: null,
      polling: false,
      stopped: false,
      emptyPolls: 0,
      errors: 0,
      resyncRequested: false
    };
    session.mirror = mirror;
    const snapshot = await captureSnapshot(session, mirror);
    if (!snapshot || session.observerGeneration !== generation) return;
    send(session, {
      type: 'agent.step',
      label: 'Agent perspective live',
      detail: `${snapshot.transport.rawBytes.toLocaleString()} local bytes; observer mode is read-only.`,
      status: 'done',
      provenance,
      runId,
      at: now()
    });
    schedulePoll(session, mirror);
    send(session, {
      type: 'agent.done',
      summary: `Observing ${page.title || page.url} for OpenCode session ${observerSession.title}.`,
      provenance,
      runId,
      at: now()
    });
  } catch (error) {
    send(session, {
      type: 'agent.error',
      message: `Unable to attach the OpenCode observer: ${(error as Error).message}`,
      provenance,
      runId,
      at: now()
    });
    stopMirror(session);
  }
}

function scheduleObserverRefresh(session: ViewerSession, notification?: OpenCodeToolNotification, reason = 'browser-tool-completed') {
  if (session.viewerMode !== 'opencode-observer' || !session.observerSession) return;
  if (notification) {
    const fingerprint = `${notification.sessionId}:${notification.callId}:${notification.status}:${notification.completedAt || ''}`;
    if (session.completedObserverTools.has(fingerprint)) return;
    session.completedObserverTools.add(fingerprint);
    if (session.completedObserverTools.size > 300) {
      session.completedObserverTools = new Set(Array.from(session.completedObserverTools).slice(-150));
    }
  }
  clearObserverTimer(session);
  const generation = session.observerGeneration;
  const observerSessionId = session.observerSession.id;
  session.observerTimer = setTimeout(() => {
    session.observerTimer = null;
    if (session.observerGeneration !== generation || session.observerSession?.id !== observerSessionId) return;
    const mirror = session.mirror;
    if (mirror?.kind === 'observer' && mirror.observerSessionId === observerSessionId) {
      mirror.resyncRequested = true;
      if (mirror.timer) {
        clearTimeout(mirror.timer);
        mirror.timer = null;
      }
      if (!mirror.polling) void pollMirror(session, mirror);
      return;
    }
    void attachObserverMirror(session, generation, reason);
  }, config.openCodeObserverSettleMs);
}

function selectObserverSession(session: ViewerSession, selected: OpenCodeSessionSummary, reason: string) {
  session.observerGeneration += 1;
  clearObserverTimer(session);
  session.completedObserverTools.clear();
  stopMirror(session);
  session.viewerMode = 'opencode-observer';
  session.observerSession = selected;
  send(session, { type: 'opencode.selection', session: selected, at: now() });
  scheduleObserverRefresh(session, undefined, reason);
}

async function autoSelectLatestObserverSession(session: ViewerSession, reason: string) {
  if (!config.openCodeObserverEnabled || browserController.mode !== 'local') return;
  if (session.viewerMode !== 'opencode-observer' || session.observerSession || session.observerSelectionPending) return;
  if (session.socket?.readyState !== WebSocket.OPEN) return;
  session.observerSelectionPending = true;
  try {
    const [latest] = await openCode.listSessions();
    if (!latest || !sessions.has(session.token) || session.socket?.readyState !== WebSocket.OPEN) return;
    if (session.viewerMode !== 'opencode-observer' || session.observerSession) return;
    selectObserverSession(session, latest, reason);
  } catch (error) {
    if (sessions.has(session.token) && session.socket?.readyState === WebSocket.OPEN) {
      send(session, {
        type: 'agent.step',
        label: 'Waiting for OpenCode session',
        detail: (error as Error).message,
        status: 'error',
        at: now()
      });
    }
  } finally {
    session.observerSelectionPending = false;
  }
}

function handleOpenCodeEvent(event: OpenCodeEvent) {
  if (event.type === 'session.updated') {
    const summary = normalizeSession(event.properties.info);
    if (summary) {
      for (const session of sessions.values()) {
        if (session.viewerMode === 'opencode-observer' && !session.observerSession && session.socket?.readyState === WebSocket.OPEN) {
          selectObserverSession(session, summary, 'active-session-detected');
          continue;
        }
        if (session.observerSession?.id !== summary.id) continue;
        session.observerSession = summary;
        send(session, { type: 'opencode.selection', session: summary, at: now() });
      }
    }
  }

  const rawPart = event.type === 'message.part.updated' ? event.properties.part : null;
  const tool = normalizeToolPart(rawPart);
  const rawPartRecord = rawPart && typeof rawPart === 'object' ? rawPart as Record<string, unknown> : null;
  const sessionId = tool?.sessionId || (typeof rawPartRecord?.sessionID === 'string' ? rawPartRecord.sessionID : '') ||
    (typeof event.properties.sessionID === 'string' ? event.properties.sessionID : '');
  if (!sessionId) return;

  for (const session of sessions.values()) {
    if (session.observerSession?.id !== sessionId) continue;
    send(session, {
      type: 'opencode.activity',
      sessionId,
      eventType: event.type,
      ...(tool?.messageId ? { messageId: tool.messageId } : {}),
      ...(tool?.partId ? { partId: tool.partId } : {}),
      at: now()
    });
    if (!tool) continue;
    send(session, { type: 'opencode.tool', notification: tool, at: now() });
    if (tool.status === 'completed' && tool.browserAffecting) {
      scheduleObserverRefresh(session, tool, tool.title);
    }
  }
}

function handleOpenCodeConnection(state: OpenCodeConnectionState, detail: string) {
  for (const session of sessions.values()) {
    send(session, { type: 'opencode.connection', state, detail, at: now() });
    if (state === 'connected') void autoSelectLatestObserverSession(session, 'opencode-connected');
  }
}

const server = http.createServer(async (req, res) => {
  if (!isAllowedOrigin(req)) return json(req, res, 403, { ok: false, error: 'origin not allowed' });
  const requestUrl = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = requestUrl.pathname;
  if (req.method === 'OPTIONS') return json(req, res, 204, {});
  if (req.method === 'GET' && pathname === '/api/session') {
    const session = createSession();
    return json(req, res, 200, { token: session.token, viewerMode: session.viewerMode });
  }
  if (req.method === 'GET' && pathname === '/health') return json(req, res, 200, await healthBody());

  if (req.method === 'GET' && pathname === '/api/opencode/status') {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    let health: { healthy?: boolean; version?: string } | null = null;
    try {
      health = config.openCodeObserverEnabled ? await openCode.health() : null;
    } catch {
      // The event stream status contains the useful reconnect detail.
    }
    return json(req, res, 200, {
      ok: true,
      enabled: config.openCodeObserverEnabled,
      ...openCode.status(),
      version: health?.version || null,
      viewerMode: session.viewerMode,
      selectedSession: session.observerSession
    });
  }

  if (req.method === 'GET' && pathname === '/api/opencode/sessions') {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    if (!config.openCodeObserverEnabled) return json(req, res, 503, { ok: false, error: 'OpenCode observer is disabled' });
    try {
      return json(req, res, 200, { ok: true, sessions: await openCode.listSessions() });
    } catch (error) {
      return json(req, res, 502, { ok: false, error: (error as Error).message });
    }
  }

  const openCodeMessagesMatch = pathname.match(/^\/api\/opencode\/sessions\/([^/]+)\/messages$/);
  if (req.method === 'GET' && openCodeMessagesMatch) {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    try {
      const sessionId = decodeURIComponent(openCodeMessagesMatch[1]);
      return json(req, res, 200, { ok: true, messages: await openCode.listMessages(sessionId) });
    } catch (error) {
      return json(req, res, 502, { ok: false, error: (error as Error).message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/opencode/selection') {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    if (session.socket?.readyState !== WebSocket.OPEN) return json(req, res, 409, { ok: false, error: 'viewer socket is not connected' });
    try {
      const body = await readBody(req);
      const requested = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
      if (!requested) {
        session.observerGeneration += 1;
        clearObserverTimer(session);
        session.completedObserverTools.clear();
        stopMirror(session);
        session.viewerMode = 'manual';
        session.observerSession = null;
        send(session, { type: 'opencode.selection', session: null, at: now() });
        return json(req, res, 200, { ok: true, viewerMode: session.viewerMode, session: null });
      }
      if (!config.openCodeObserverEnabled) return json(req, res, 503, { ok: false, error: 'OpenCode observer is disabled' });
      if (browserController.mode !== 'local') {
        return json(req, res, 409, { ok: false, error: 'OpenCode observer requires UNCHAINED_MODE=local' });
      }
      const selected = (await openCode.listSessions()).find((candidate) => candidate.id === requested);
      if (!selected) return json(req, res, 404, { ok: false, error: 'OpenCode session not found' });
      selectObserverSession(session, selected, 'session-selected');
      return json(req, res, 202, { ok: true, viewerMode: session.viewerMode, session: selected });
    } catch (error) {
      return json(req, res, 502, { ok: false, error: (error as Error).message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/opencode/prompt') {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    if (session.viewerMode !== 'opencode-observer' || !session.observerSession) {
      return json(req, res, 409, { ok: false, error: 'select an OpenCode session first' });
    }
    try {
      const body = await readBody(req);
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 16_000) : '';
      if (!prompt) return json(req, res, 400, { ok: false, error: 'prompt is required' });
      await openCode.prompt(session.observerSession.id, prompt);
      return json(req, res, 202, { ok: true });
    } catch (error) {
      return json(req, res, 502, { ok: false, error: (error as Error).message });
    }
  }

  if (req.method === 'GET' && pathname === '/api/browser/profiles') {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    if (!browserController.listProfiles) {
      return json(req, res, 409, { ok: false, error: 'profile selection is available only in local mode' });
    }
    try {
      const profiles = await browserController.listProfiles();
      const source = await browserController.sourceStatus();
      return json(req, res, 200, { ok: true, profiles, activeProfileId: source.profileId || null });
    } catch (err) {
      return json(req, res, 400, { ok: false, error: (err as Error).message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/browser/profile') {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    if (session.socket?.readyState !== WebSocket.OPEN) return json(req, res, 409, { ok: false, error: 'viewer socket is not connected' });
    if (!browserController.listProfiles || !browserController.launchProfile) {
      return json(req, res, 409, { ok: false, error: 'profile selection is available only in local mode' });
    }
    if (activeRunId || sourceTransition) {
      return json(req, res, 409, { ok: false, error: 'source browser is busy' });
    }
    sourceTransition = true;
    try {
      const body = await readBody(req);
      const profileId = typeof body.profileId === 'string' ? body.profileId.trim() : '';
      const profiles = await browserController.listProfiles();
      if (!profileId || !profiles.some((profile) => profile.id === profileId)) {
        return json(req, res, 400, { ok: false, error: 'select an available Chrome profile' });
      }
      for (const viewer of sessions.values()) stopMirror(viewer, 'Source Chrome is restarting with a different profile.');
      const result = await withSourceOperation(() => browserController.launchProfile!(profileId));
      if (session.viewerMode === 'opencode-observer' && session.observerSession) {
        scheduleObserverRefresh(session, undefined, 'profile-launched');
      }
      return json(req, res, 200, { ok: true, ...result });
    } catch (err) {
      return json(req, res, 400, { ok: false, error: (err as Error).message });
    } finally {
      sourceTransition = false;
    }
  }

  if (req.method === 'POST' && pathname === '/api/browser/headless') {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    if (session.socket?.readyState !== WebSocket.OPEN) return json(req, res, 409, { ok: false, error: 'viewer socket is not connected' });
    if (!browserController.launchHeadless) {
      return json(req, res, 409, { ok: false, error: 'headless launch is available only in local mode' });
    }
    if (activeRunId || sourceTransition) {
      return json(req, res, 409, { ok: false, error: 'source browser is busy' });
    }
    sourceTransition = true;
    try {
      for (const viewer of sessions.values()) stopMirror(viewer, 'Source Chrome is restarting in headless mode.');
      const result = await withSourceOperation(() => browserController.launchHeadless!());
      if (session.viewerMode === 'opencode-observer' && session.observerSession) {
        scheduleObserverRefresh(session, undefined, 'headless-source-launched');
      }
      return json(req, res, 200, { ok: true, ...result });
    } catch (err) {
      return json(req, res, 400, { ok: false, error: (err as Error).message });
    } finally {
      sourceTransition = false;
    }
  }

  if (req.method === 'POST' && pathname === '/api/run') {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    if (session.socket?.readyState !== WebSocket.OPEN) return json(req, res, 409, { ok: false, error: 'viewer socket is not connected' });
    if (sourceTransition) return json(req, res, 409, { ok: false, error: 'source browser is restarting' });
    if (activeRunId) return json(req, res, 409, { ok: false, error: 'a mirror run is already active', runId: activeRunId });
    try {
      const body = await readBody(req);
      const target = String(body.topic || config.defaultTarget).trim() || config.defaultTarget;
      const runId = crypto.randomUUID();
      session.viewerMode = 'manual';
      session.observerSession = null;
      session.observerGeneration += 1;
      clearObserverTimer(session);
      activeRunId = runId;
      void runPageMirror(session, runId, target);
      return json(req, res, 202, { ok: true, runId, topic: target, mode: config.mode });
    } catch (err) {
      return json(req, res, 400, { ok: false, error: (err as Error).message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/action') {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    if (session.viewerMode === 'opencode-observer') {
      return json(req, res, 403, { ok: false, error: 'OpenCode observer mode is read-only' });
    }
    try {
      const body = await readBody(req);
      const mirror = session.mirror;
      if (!mirror || body.runId !== mirror.runId) return json(req, res, 409, { ok: false, error: 'mirror run is not active' });
      const action = body.action as MirrorActionInput;
      if (!action || typeof action.targetId !== 'string' || typeof action.kind !== 'string') {
        return json(req, res, 400, { ok: false, error: 'invalid mirror action' });
      }
      const actionId = crypto.randomUUID();
      const result = parseEvaluation<{ ok: boolean; reason: string }>(
        await withSourceOperation(() => mirror.browser.evaluate(mirrorActionExpression(action)))
      );
      send(session, {
        type: 'mirror.action',
        actionId,
        ok: Boolean(result.ok),
        reason: String(result.reason || ''),
        provenance: mirror.provenance,
        runId: mirror.runId,
        at: now()
      });
      if (mirror.timer) {
        clearTimeout(mirror.timer);
        mirror.timer = null;
      }
      void pollMirror(session, mirror);
      return json(req, res, result.ok ? 200 : 409, { actionId, ...result });
    } catch (err) {
      return json(req, res, 400, { ok: false, error: (err as Error).message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/resync') {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    try {
      const body = await readBody(req);
      const mirror = session.mirror;
      if (!mirror || body.runId !== mirror.runId) return json(req, res, 409, { ok: false, error: 'mirror run is not active' });
      mirror.resyncRequested = true;
      if (mirror.timer) {
        clearTimeout(mirror.timer);
        mirror.timer = null;
      }
      if (!mirror.polling) void pollMirror(session, mirror);
      return json(req, res, 202, { ok: true });
    } catch (err) {
      return json(req, res, 400, { ok: false, error: (err as Error).message });
    }
  }

  if (req.method === 'GET' && pathname === '/api/opencode/infra-verify') {
    const session = sessionForRequest(req);
    if (!session) return json(req, res, 401, { ok: false, error: 'invalid control token' });
    const checks: Record<string, { pass: boolean; detail?: string }> = {};
    const ocStatus = openCode.status();
    checks.observerEnabled = { pass: config.openCodeObserverEnabled };
    checks.localAdapter = { pass: browserController.mode === 'local', detail: `mode=${browserController.mode}` };
    checks.openCodeConnection = { pass: ocStatus.state === 'connected', detail: `${ocStatus.state}: ${ocStatus.detail}` };
    try {
      await openCode.health();
      checks.openCodeHealth = { pass: true };
    } catch (err) {
      checks.openCodeHealth = { pass: false, detail: (err as Error).message };
    }
    try {
      const sessions = await openCode.listSessions();
      checks.openCodeSessions = { pass: sessions.length > 0, detail: `${sessions.length} session(s) found` };
    } catch (err) {
      checks.openCodeSessions = { pass: false, detail: (err as Error).message };
    }
    try {
      let source = await browserController.sourceStatus();
      checks.sourceBrowser = { pass: source.connected, detail: source.connected ? `tab=${source.tabId}` : source.error || 'disconnected' };
      if (!source.connected) {
        checks.tabPinned = { pass: false, detail: 'source browser is disconnected' };
      } else if (!browserController.pinCurrentTab) {
        checks.tabPinned = { pass: false, detail: 'adapter cannot pin a source tab' };
      } else {
        source = await browserController.pinCurrentTab();
        const pinned = source.connected && Boolean(source.tabId) && source.tabId !== 'auto';
        checks.tabPinned = { pass: pinned, detail: pinned ? `tab=${source.tabId}` : source.error || 'no concrete page tab' };
      }
    } catch (err) {
      const detail = (err as Error).message;
      checks.sourceBrowser = { pass: false, detail };
      checks.tabPinned = { pass: false, detail };
    }
    checks.mcpNames = { pass: config.openCodeMcpNames.length > 0, detail: config.openCodeMcpNames.join(',') };
    const allPass = Object.values(checks).every((c) => c.pass);
    return json(req, res, allPass ? 200 : 422, { ok: allPass, checks, directory: config.openCodeDirectory });
  }

  try {
    if (await serveWebAsset(req, res, pathname, config.webRoot, config.devWebUrl)) return;
  } catch (error) {
    return json(req, res, 500, { ok: false, error: `unable to serve cockpit: ${(error as Error).message}` });
  }
  return json(req, res, 404, { ok: false, error: 'not found' });
});

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 4 * 1024 * 1024,
  perMessageDeflate: { threshold: 1024 },
  handleProtocols: (protocols) => protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false,
  verifyClient: ({ origin, req }: { origin: string; req: http.IncomingMessage }) => {
    if (origin && !config.allowedOrigins.includes(origin)) return false;
    return sessions.has(websocketToken(req));
  }
});

wss.on('connection', (socket, req) => {
  const session = sessions.get(websocketToken(req));
  if (!session) return socket.close(4001, 'Invalid viewer session');
  if (session.socket && session.socket !== socket) session.socket.close(4002, 'Viewer session replaced');
  session.socket = socket;
  session.lastSeenAt = Date.now();
  const browser = browserController;
  send(session, {
    type: 'agent.step',
    label: 'Mirror client connected',
    detail: `Backend mode: ${config.mode}`,
    status: 'done',
    provenance: browser.provenance(),
    at: now()
  });
  const openCodeStatus = openCode.status();
  send(session, {
    type: 'opencode.connection',
    state: openCodeStatus.state,
    detail: openCodeStatus.detail,
    at: now()
  });
  if (session.observerSession) {
    send(session, { type: 'opencode.selection', session: session.observerSession, at: now() });
  } else {
    void autoSelectLatestObserverSession(session, 'viewer-connected');
  }
  socket.on('close', () => {
    if (session.socket !== socket) return;
    clearObserverTimer(session);
    stopMirror(session);
    session.socket = null;
    sessions.delete(session.token);
  });
});

const sessionSweep = setInterval(() => {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [token, session] of sessions) {
    if (!session.socket && session.lastSeenAt < cutoff) sessions.delete(token);
  }
}, 60_000);
sessionSweep.unref();

openCode.start(handleOpenCodeEvent, handleOpenCodeConnection);

server.listen(config.port, '127.0.0.1', () => {
  console.log(`[mirror-demo] backend listening on http://127.0.0.1:${config.port} mode=${config.mode}`);
});
