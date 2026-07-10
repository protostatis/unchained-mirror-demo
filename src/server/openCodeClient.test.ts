import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isUnchainedBrowserAffectingTool,
  normalizeSession,
  normalizeToolPart,
  normalizeTranscriptMessage,
  OpenCodeClient
} from './openCodeClient.js';

test('classifies only configured mutating browser tools', () => {
  assert.equal(isUnchainedBrowserAffectingTool('unchainedsky_cdp_navigate'), true);
  assert.equal(isUnchainedBrowserAffectingTool('unchained_cdp_click'), true);
  assert.equal(isUnchainedBrowserAffectingTool('unchainedsky_js_eval'), true);
  assert.equal(isUnchainedBrowserAffectingTool('unchainedsky_ddm'), false);
  assert.equal(isUnchainedBrowserAffectingTool('other_cdp_navigate'), false);
});

test('normalizes a completed tool without forwarding its output', () => {
  const notification = normalizeToolPart({
    id: 'part-1',
    sessionID: 'session-1',
    messageID: 'message-1',
    type: 'tool',
    callID: 'call-1',
    tool: 'unchainedsky_cdp_navigate',
    state: {
      status: 'completed',
      input: { url: 'https://example.com' },
      output: 'private page output that must not be forwarded',
      title: 'Navigate',
      time: { start: 100, end: 200 }
    }
  });

  assert.deepEqual(notification, {
    sessionId: 'session-1',
    messageId: 'message-1',
    partId: 'part-1',
    callId: 'call-1',
    tool: 'unchainedsky_cdp_navigate',
    status: 'completed',
    title: 'Navigate',
    detail: 'https://example.com',
    browserAffecting: true,
    completedAt: new Date(200).toISOString()
  });
});

test('normalizes sessions and omits reasoning from transcripts', () => {
  assert.deepEqual(normalizeSession({
    id: 'session-1',
    title: 'Browser research',
    time: { created: 100, updated: 200 }
  }), {
    id: 'session-1',
    title: 'Browser research',
    createdAt: new Date(100).toISOString(),
    updatedAt: new Date(200).toISOString()
  });

  const transcript = normalizeTranscriptMessage({
    info: { id: 'message-1', sessionID: 'session-1', role: 'assistant', time: { created: 100 } },
    parts: [
      { id: 'text-1', type: 'text', text: 'Working on it.' },
      {
        id: 'tool-1',
        sessionID: 'session-1',
        messageID: 'message-1',
        type: 'tool',
        callID: 'call-1',
        tool: 'unchainedsky_ddm',
        state: { status: 'running', input: {}, title: 'Inspect page', time: { start: 100 } }
      },
      { id: 'reasoning-1', type: 'reasoning', text: 'hidden reasoning' }
    ]
  });

  assert.equal(transcript?.parts.length, 2);
  assert.equal(transcript?.parts[0].type, 'text');
  assert.equal(transcript?.parts[1].type, 'tool');
});

test('lists the most recently updated OpenCode session first for automatic attachment', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify([
    { id: 'older', title: 'Older session', time: { created: 100, updated: 200 } },
    { id: 'latest', title: 'Latest session', time: { created: 100, updated: 400 } },
    { id: 'middle', title: 'Middle session', time: { created: 100, updated: 300 } }
  ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  try {
    const sessions = await new OpenCodeClient().listSessions();
    assert.deepEqual(sessions.map((session) => session.id), ['latest', 'middle', 'older']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
