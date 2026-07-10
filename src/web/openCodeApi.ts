import type {
  OpenCodeMessagesResponse,
  OpenCodeSessionSummary,
  OpenCodeSessionsResponse,
  OpenCodeStatusResponse,
  ViewerMode
} from './types';

type SelectionResponse = {
  ok: boolean;
  viewerMode: ViewerMode;
  session: OpenCodeSessionSummary | null;
  error?: string;
};

async function mirrorRequest<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      ...init.headers,
      'X-Mirror-Token': token
    }
  });
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || `Mirror API HTTP ${response.status}`);
  return payload;
}

export function getOpenCodeStatus(token: string) {
  return mirrorRequest<OpenCodeStatusResponse>(token, '/api/opencode/status');
}

export function listOpenCodeSessions(token: string) {
  return mirrorRequest<OpenCodeSessionsResponse>(token, '/api/opencode/sessions');
}

export function listOpenCodeMessages(token: string, sessionId: string) {
  return mirrorRequest<OpenCodeMessagesResponse>(
    token,
    `/api/opencode/sessions/${encodeURIComponent(sessionId)}/messages`
  );
}

export function selectOpenCodeSession(token: string, sessionId: string | null) {
  return mirrorRequest<SelectionResponse>(token, '/api/opencode/selection', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId })
  });
}

export function promptOpenCodeSession(token: string, prompt: string) {
  return mirrorRequest<{ ok: boolean }>(token, '/api/opencode/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt })
  });
}
