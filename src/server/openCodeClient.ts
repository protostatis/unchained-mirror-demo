import { config } from './env.js';
import type {
  OpenCodeConnectionState,
  OpenCodeSessionSummary,
  OpenCodeToolNotification,
  OpenCodeTranscriptMessage,
  OpenCodeTranscriptPart
} from './types.js';

type JsonRecord = Record<string, unknown>;

export type OpenCodeEvent = {
  type: string;
  properties: JsonRecord;
};

const BROWSER_AFFECTING_SUFFIXES = new Set([
  'cdp_navigate',
  'cdp_click',
  'cdp_type',
  'cdp_press_enter',
  'cdp_key_press',
  'cdp_scroll',
  'cdp_set_file',
  'cdp_set_cookies',
  'cdp_provision_launch',
  'cdp_provision_cleanup',
  'js_eval',
  'rhythm_catch',
  'rhythm_execute',
  'rhythm_train'
]);

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = 4000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function iso(value: unknown): string {
  const milliseconds = typeof value === 'number' && Number.isFinite(value) ? value : Date.now();
  return new Date(milliseconds).toISOString();
}

function safeServerUrl(value: string): URL {
  const url = new URL(value);
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1';
  if (!loopback || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new Error('OPENCODE_SERVER_URL must be an HTTP(S) loopback URL');
  }
  return url;
}

function normalizedToolName(value: string) {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function isUnchainedBrowserAffectingTool(tool: string): boolean {
  return config.openCodeMcpNames.some((name) => {
    const prefix = `${normalizedToolName(name)}_`;
    if (!tool.startsWith(prefix)) return false;
    return BROWSER_AFFECTING_SUFFIXES.has(tool.slice(prefix.length));
  });
}

function toolDetail(input: unknown, error?: unknown): string | undefined {
  if (text(error, 240)) return text(error, 240);
  if (!isRecord(input)) return undefined;
  for (const key of ['url', 'label', 'task', 'text', 'key', 'selector']) {
    const value = text(input[key], 240);
    if (value) return value;
  }
  return undefined;
}

export function normalizeToolPart(value: unknown): OpenCodeToolNotification | null {
  if (!isRecord(value) || value.type !== 'tool' || !isRecord(value.state)) return null;
  const sessionId = text(value.sessionID, 160);
  const messageId = text(value.messageID, 160);
  const partId = text(value.id, 160);
  const callId = text(value.callID, 160);
  const tool = text(value.tool, 160);
  const status = value.state.status;
  if (!sessionId || !messageId || !partId || !callId || !tool) return null;
  if (status !== 'pending' && status !== 'running' && status !== 'completed' && status !== 'error') return null;
  const time = isRecord(value.state.time) ? value.state.time : {};
  return {
    sessionId,
    messageId,
    partId,
    callId,
    tool,
    status,
    title: text(value.state.title, 160) || tool.replaceAll('_', ' '),
    ...(toolDetail(value.state.input, value.state.error) ? { detail: toolDetail(value.state.input, value.state.error) } : {}),
    browserAffecting: isUnchainedBrowserAffectingTool(tool),
    ...(typeof time.end === 'number' ? { completedAt: iso(time.end) } : {})
  };
}

export function normalizeSession(value: unknown): OpenCodeSessionSummary | null {
  if (!isRecord(value)) return null;
  const id = text(value.id, 160);
  if (!id) return null;
  const time = isRecord(value.time) ? value.time : {};
  const parentId = text(value.parentID, 160);
  return {
    id,
    title: text(value.title, 160) || 'Untitled OpenCode session',
    ...(parentId ? { parentId } : {}),
    createdAt: iso(time.created),
    updatedAt: iso(time.updated ?? time.created)
  };
}

function normalizeTranscriptPart(value: unknown): OpenCodeTranscriptPart | null {
  if (!isRecord(value)) return null;
  const id = text(value.id, 160);
  if (!id) return null;
  if (value.type === 'text') {
    const body = text(value.text, 12000);
    return body ? { id, type: 'text', text: body } : null;
  }
  const tool = normalizeToolPart(value);
  if (!tool) return null;
  return {
    id,
    type: 'tool',
    callId: tool.callId,
    tool: tool.tool,
    status: tool.status,
    title: tool.title,
    ...(tool.detail ? { detail: tool.detail } : {}),
    browserAffecting: tool.browserAffecting
  };
}

export function normalizeTranscriptMessage(value: unknown): OpenCodeTranscriptMessage | null {
  if (!isRecord(value) || !isRecord(value.info) || !Array.isArray(value.parts)) return null;
  const id = text(value.info.id, 160);
  const sessionId = text(value.info.sessionID, 160);
  const role = value.info.role;
  if (!id || !sessionId || (role !== 'user' && role !== 'assistant')) return null;
  const time = isRecord(value.info.time) ? value.info.time : {};
  const parts = value.parts.map(normalizeTranscriptPart).filter((part): part is OpenCodeTranscriptPart => Boolean(part));
  return {
    id,
    sessionId,
    role,
    createdAt: iso(time.created),
    ...(typeof time.completed === 'number' ? { completedAt: iso(time.completed) } : {}),
    parts
  };
}

function eventFromPayload(value: unknown): OpenCodeEvent | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null;
  return { type: value.type, properties: isRecord(value.properties) ? value.properties : {} };
}

export class OpenCodeClient {
  private controller: AbortController | null = null;
  private connectionState: OpenCodeConnectionState = config.openCodeObserverEnabled ? 'connecting' : 'disabled';
  private connectionDetail = config.openCodeObserverEnabled ? 'Waiting for the OpenCode server.' : 'OpenCode observer is disabled.';

  status() {
    return { state: this.connectionState, detail: this.connectionDetail };
  }

  private headers(extra?: Record<string, string>) {
    const headers: Record<string, string> = { Accept: 'application/json', ...extra };
    if (config.openCodePassword) {
      headers.Authorization = `Basic ${Buffer.from(`${config.openCodeUsername}:${config.openCodePassword}`).toString('base64')}`;
    }
    return headers;
  }

  private endpoint(pathname: string) {
    const base = safeServerUrl(config.openCodeServerUrl);
    const url = new URL(pathname, `${base.href.replace(/\/$/, '')}/`);
    url.searchParams.set('directory', config.openCodeDirectory);
    return url;
  }

  private async request(pathname: string, init: RequestInit = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.openCodeHttpTimeoutMs);
    try {
      const response = await fetch(this.endpoint(pathname), {
        ...init,
        headers: this.headers(init.headers as Record<string, string> | undefined),
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`OpenCode HTTP ${response.status}`);
      return response;
    } finally {
      clearTimeout(timeout);
    }
  }

  async health() {
    const response = await this.request('/global/health');
    return response.json() as Promise<{ healthy?: boolean; version?: string }>;
  }

  async listSessions(): Promise<OpenCodeSessionSummary[]> {
    const response = await this.request('/session');
    const payload = await response.json() as unknown;
    if (!Array.isArray(payload)) throw new Error('OpenCode session response is invalid');
    return payload
      .map(normalizeSession)
      .filter((session): session is OpenCodeSessionSummary => Boolean(session))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, config.openCodeSessionLimit);
  }

  async listMessages(sessionId: string): Promise<OpenCodeTranscriptMessage[]> {
    const url = `/session/${encodeURIComponent(sessionId)}/message?limit=${config.openCodeMessageLimit}`;
    const response = await this.request(url);
    const payload = await response.json() as unknown;
    if (!Array.isArray(payload)) throw new Error('OpenCode message response is invalid');
    return payload
      .map(normalizeTranscriptMessage)
      .filter((message): message is OpenCodeTranscriptMessage => Boolean(message))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  async prompt(sessionId: string, prompt: string) {
    await this.request(`/session/${encodeURIComponent(sessionId)}/prompt_async`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parts: [{ type: 'text', text: prompt }] })
    });
  }

  start(onEvent: (event: OpenCodeEvent) => void, onConnection: (state: OpenCodeConnectionState, detail: string) => void) {
    if (!config.openCodeObserverEnabled || this.controller) return;
    this.controller = new AbortController();
    const signal = this.controller.signal;
    void this.run(signal, onEvent, onConnection);
  }

  stop() {
    this.controller?.abort();
    this.controller = null;
  }

  private setConnection(state: OpenCodeConnectionState, detail: string, callback: (state: OpenCodeConnectionState, detail: string) => void) {
    if (this.connectionState === state && this.connectionDetail === detail) return;
    this.connectionState = state;
    this.connectionDetail = detail;
    callback(state, detail);
  }

  private async run(signal: AbortSignal, onEvent: (event: OpenCodeEvent) => void, onConnection: (state: OpenCodeConnectionState, detail: string) => void) {
    let attempt = 0;
    while (!signal.aborted) {
      this.setConnection('connecting', 'Connecting to the active OpenCode server.', onConnection);
      try {
        const response = await fetch(this.endpoint('/event'), {
          headers: this.headers({ Accept: 'text/event-stream' }),
          signal
        });
        if (!response.ok || !response.body) throw new Error(`OpenCode event stream HTTP ${response.status}`);
        this.setConnection('connected', `OpenCode events connected at ${safeServerUrl(config.openCodeServerUrl).host}.`, onConnection);
        attempt = 0;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll('\r\n', '\n');
          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const data = block.split(/\r?\n/)
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trimStart())
              .join('\n');
            if (data) {
              try {
                const event = eventFromPayload(JSON.parse(data));
                if (event) onEvent(event);
              } catch {
                // A malformed event should not drop the remaining stream.
              }
            }
            boundary = buffer.indexOf('\n\n');
          }
        }
        if (!signal.aborted) throw new Error('OpenCode event stream closed');
      } catch (error) {
        if (signal.aborted) return;
        attempt += 1;
        const detail = error instanceof Error ? error.message : String(error);
        this.setConnection('offline', `${detail}. Retrying locally.`, onConnection);
        await new Promise((resolve) => setTimeout(resolve, Math.min(5000, 500 * 2 ** Math.min(attempt, 4))));
      }
    }
  }
}
