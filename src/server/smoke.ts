import process from 'node:process';
import { WebSocket } from 'ws';

type MirrorEvent = {
  type: string;
  runId?: string;
  page?: {
    source: string;
    title?: string;
    heading: string;
    lead: string[];
    sections: unknown[];
    links: unknown[];
  };
  snapshot?: {
    document?: { url?: string; title?: string; body?: string };
    transport?: { rawBytes?: number };
    fidelity?: { omittedSensitiveFields?: number; omittedAdoptedStyleSheets?: number };
    adoptedStyles?: Array<{ hostId?: string; css?: string; sheetCount?: number }>;
  };
  patch?: {
    operations?: Array<{ op?: string; targetId?: string; value?: string }>;
  };
  message?: string;
};

const baseUrl = process.env.MIRROR_BASE_URL || 'http://127.0.0.1:8787';
const topic = process.env.MIRROR_SMOKE_TOPIC || 'https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-none/';
const skipInteraction = process.env.MIRROR_SMOKE_SKIP_INTERACTION === '1';

async function main() {
  const deniedOrigin = await fetch(`${baseUrl}/api/session`, { headers: { Origin: 'https://evil.example' } });
  if (deniedOrigin.status !== 403) throw new Error(`Foreign origin should be rejected with 403, got ${deniedOrigin.status}`);

  const sessionResponse = await fetch(`${baseUrl}/api/session`);
  if (!sessionResponse.ok) throw new Error(`Control session failed: HTTP ${sessionResponse.status}`);
  const session = await sessionResponse.json() as { token?: string };
  if (!session.token) throw new Error('Control session did not return a token');

  const healthResponse = await fetch(`${baseUrl}/health`);
  if (!healthResponse.ok) throw new Error(`Health check failed: HTTP ${healthResponse.status}`);
  const health = await healthResponse.json() as { mode?: string; source?: { connected?: boolean; source?: string } };
  if (health.mode !== 'local') throw new Error(`Smoke test expects local mode, got ${health.mode || 'unknown'}`);
  if (!health.source?.connected) throw new Error(`Local source is not connected: ${health.source?.source || 'unknown source'}`);

  const unauthorizedProfiles = await fetch(`${baseUrl}/api/browser/profiles`);
  if (unauthorizedProfiles.status !== 401) throw new Error(`Profile listing without a token should return 401, got ${unauthorizedProfiles.status}`);
  const unauthorizedHeadless = await fetch(`${baseUrl}/api/browser/headless`, { method: 'POST' });
  if (unauthorizedHeadless.status !== 401) throw new Error(`Headless launch without a token should return 401, got ${unauthorizedHeadless.status}`);
  const profilesResponse = await fetch(`${baseUrl}/api/browser/profiles`, {
    headers: { 'X-Mirror-Token': session.token }
  });
  if (!profilesResponse.ok) throw new Error(`Profile listing failed: HTTP ${profilesResponse.status}`);
  const profileData = await profilesResponse.json() as { profiles?: unknown };
  if (!Array.isArray(profileData.profiles)) throw new Error('Profile listing did not return an array');

  const unauthorizedRun = await fetch(`${baseUrl}/api/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic })
  });
  if (unauthorizedRun.status !== 401) throw new Error(`Run without a control token should return 401, got ${unauthorizedRun.status}`);

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.terminate();
      reject(new Error('Foreign-origin WebSocket check timed out'));
    }, 3000);
    const socket = new WebSocket(baseUrl.replace('http', 'ws') + '/ws', ['unchained-mirror-v1', `mirror-token.${session.token!}`], {
      origin: 'https://evil.example'
    });
    socket.on('open', () => {
      clearTimeout(timeout);
      socket.terminate();
      reject(new Error('Foreign-origin WebSocket unexpectedly opened'));
    });
    socket.on('unexpected-response', (_request, response) => {
      clearTimeout(timeout);
      socket.terminate();
      if (response.statusCode === 401 || response.statusCode === 403) resolve();
      else reject(new Error(`Foreign-origin WebSocket returned HTTP ${response.statusCode}`));
    });
    socket.on('error', () => undefined);
  });

  await new Promise<void>((resolve, reject) => {
    let expectedRunId = '';
    let pendingPageState: MirrorEvent | null = null;
    let pageValidated = false;
    let snapshotValidated = false;
    let interactionTargetId = '';
    let actionSent = false;
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error('Timed out waiting for a completed isolated run'));
    }, 45000);
    const socket = new WebSocket(baseUrl.replace('http', 'ws') + '/ws', ['unchained-mirror-v1', `mirror-token.${session.token!}`]);

    const verifyPageState = (event: MirrorEvent) => {
      if (event.runId !== expectedRunId || event.type !== 'page.state' || !event.page) return;
      if (event.page.source !== 'unchained-local') return reject(new Error(`Expected unchained-local source, got ${event.page.source}`));
      if (!event.page.heading && !event.page.title) return reject(new Error('Missing page heading/title'));
      pageValidated = true;
    };

    socket.on('message', (raw) => {
      const event = JSON.parse(raw.toString()) as MirrorEvent;
      if (event.type === 'agent.error' && event.runId === expectedRunId) {
        clearTimeout(timeout);
        socket.close();
        reject(new Error(event.message || 'Unknown agent error'));
      }
      if (event.type === 'page.state') {
        if (!expectedRunId) pendingPageState = event;
        else verifyPageState(event);
      }
      if (event.type === 'mirror.snapshot' && event.runId === expectedRunId) {
        if (!event.snapshot?.document?.body) return reject(new Error('Mirror snapshot has no body'));
        if (!event.snapshot.document.url?.startsWith('http')) return reject(new Error('Mirror snapshot has no source URL'));
        if (!Number(event.snapshot.transport?.rawBytes)) return reject(new Error('Mirror snapshot has no byte telemetry'));
        if (event.snapshot.adoptedStyles?.some((entry) => (
          !entry.hostId || !entry.css || !Number.isSafeInteger(entry.sheetCount) || Number(entry.sheetCount) < 1
        ))) return reject(new Error('Mirror snapshot has invalid adopted stylesheet telemetry'));
        const controls = event.snapshot.document.body.match(/<(?:input|textarea)\b[^>]*>/gi) || [];
        const interactive = controls.find((tag) => !/type=["']?(?:hidden|password|file|checkbox|radio|button|submit|reset|image)/i.test(tag));
        interactionTargetId = interactive?.match(/data-ucm-id=["']([^"']+)/i)?.[1] || '';
        snapshotValidated = true;
      }
      if (event.type === 'mirror.patch' && event.runId === expectedRunId && actionSent) {
        const matched = event.patch?.operations?.some((operation) => (
          operation.op === 'state' && operation.targetId === interactionTargetId && operation.value === 'mirror smoke'
        ));
        if (matched) {
          clearTimeout(timeout);
          socket.close();
          resolve();
        }
      }
      if (event.type === 'agent.done' && event.runId === expectedRunId) {
        if (!pageValidated) return reject(new Error('Run completed without a validated page.state'));
        if (!snapshotValidated) return reject(new Error('Run completed without a validated mirror.snapshot'));
        if (skipInteraction) {
          clearTimeout(timeout);
          socket.close();
          resolve();
          return;
        }
        if (!interactionTargetId) return reject(new Error('Mirror snapshot has no safe text control for interaction smoke'));
        actionSent = true;
        void fetch(`${baseUrl}/api/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mirror-Token': session.token! },
          body: JSON.stringify({
            runId: expectedRunId,
            action: { targetId: interactionTargetId, kind: 'input', value: 'mirror smoke' }
          })
        }).then(async (response) => {
          if (response.ok) return;
          const detail = await response.text();
          throw new Error(`Mirror interaction failed: HTTP ${response.status} ${detail}`);
        }).catch((err) => {
          clearTimeout(timeout);
          socket.close();
          reject(err);
        });
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });

    socket.on('open', async () => {
      try {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const invalidProfile = await fetch(`${baseUrl}/api/browser/profile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mirror-Token': session.token! },
          body: JSON.stringify({ profileId: '../../Default' })
        });
        if (invalidProfile.status !== 400) throw new Error(`Invalid profile should return 400, got ${invalidProfile.status}`);

        const response = await fetch(`${baseUrl}/api/run`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mirror-Token': session.token! },
          body: JSON.stringify({ topic })
        });
        if (!response.ok) {
          clearTimeout(timeout);
          socket.close();
          reject(new Error(`Run request failed: HTTP ${response.status}`));
          return;
        }
        const data = await response.json() as { runId?: string };
        if (!data.runId) throw new Error('Run response did not include runId');
        expectedRunId = data.runId;
        if (pendingPageState) verifyPageState(pendingPageState);

        const duplicate = await fetch(`${baseUrl}/api/run`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mirror-Token': session.token! },
          body: JSON.stringify({ topic: 'https://example.com' })
        });
        if (duplicate.status !== 409) throw new Error(`Concurrent run should return 409, got ${duplicate.status}`);
      } catch (err) {
        clearTimeout(timeout);
        socket.close();
        reject(err);
      }
    });
  });

  console.log(`[smoke] ok topic=${topic}`);
}

main().catch((err) => {
  console.error(`[smoke] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
