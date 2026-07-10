import assert from 'node:assert/strict';
import test from 'node:test';
import { isUnchainedBrowserAffectingTool, normalizeSession, normalizeToolPart } from './openCodeClient.js';

test('infra verify: browser-affecting tool classification covers full Unchained surface', () => {
  const expectedAffecting = [
    'unchainedsky_cdp_navigate',
    'unchainedsky_cdp_click',
    'unchainedsky_cdp_type',
    'unchainedsky_cdp_press_enter',
    'unchainedsky_cdp_key_press',
    'unchainedsky_cdp_scroll',
    'unchainedsky_cdp_set_file',
    'unchainedsky_cdp_set_cookies',
    'unchainedsky_cdp_provision_launch',
    'unchainedsky_cdp_provision_cleanup',
    'unchainedsky_js_eval',
    'unchainedsky_rhythm_catch',
    'unchainedsky_rhythm_execute',
    'unchainedsky_rhythm_train',
    'unchained_cdp_navigate',
  ];
  for (const tool of expectedAffecting) {
    assert.equal(isUnchainedBrowserAffectingTool(tool), true, `expected ${tool} to be browser-affecting`);
  }
});

test('infra verify: non-affecting tools pass through', () => {
  const expectedNonAffecting = [
    'unchainedsky_ddm',
    'unchainedsky_ddm_frame',
    'unchainedsky_intel_probe',
    'unchainedsky_intel_extract',
    'unchainedsky_intel_stores',
    'unchainedsky_intel_shape',
    'unchainedsky_intel_find_paths',
    'unchainedsky_cdp_screenshot',
    'unchainedsky_cdp_wait_ready',
    'unchainedsky_cdp_list_frames',
    'unchainedsky_rhythm_query',
    'unchainedsky_list_connected_agents',
    'other_cdp_navigate',
    'bash',
    'read',
  ];
  for (const tool of expectedNonAffecting) {
    assert.equal(isUnchainedBrowserAffectingTool(tool), false, `expected ${tool} to NOT be browser-affecting`);
  }
});

test('infra verify: normalizeSession extracts times and omits non-session records', () => {
  assert.deepEqual(
    normalizeSession({ id: 'ses-1', title: 'Flight recorder', time: { created: 10, updated: 20 } }),
    { id: 'ses-1', title: 'Flight recorder', createdAt: new Date(10).toISOString(), updatedAt: new Date(20).toISOString() },
  );
  assert.deepEqual(
    normalizeSession({ id: 'ses-2', parentID: 'ses-1', title: 'Subtask', time: { created: 30 } }),
    { id: 'ses-2', title: 'Subtask', parentId: 'ses-1', createdAt: new Date(30).toISOString(), updatedAt: new Date(30).toISOString() },
  );
  assert.equal(normalizeSession(null), null);
  assert.equal(normalizeSession({ title: 'no-id' }), null);
});

test('infra verify: normalizeToolPart drops output and normalizes input detail', () => {
  const tool = normalizeToolPart({
    id: 'part-1',
    sessionID: 'ses-1',
    messageID: 'msg-1',
    type: 'tool',
    callID: 'call-1',
    tool: 'unchainedsky_cdp_click',
    state: {
      status: 'completed',
      input: { x: 120, y: 340 },
      output: 'secret page content that must not be forwarded',
      title: 'Click element',
      time: { start: 50, end: 150 },
    },
  });
  assert.ok(tool);
  assert.equal(tool.browserAffecting, true);
  assert.equal(tool.status, 'completed');
  assert.equal(typeof tool.completedAt, 'string');
  assert.equal(tool.detail, undefined);
});

test('infra verify: normalizeToolPart picks url detail from input', () => {
  const tool = normalizeToolPart({
    id: 'part-2',
    sessionID: 'ses-1',
    messageID: 'msg-1',
    type: 'tool',
    callID: 'call-2',
    tool: 'unchainedsky_cdp_navigate',
    state: {
      status: 'completed',
      input: { url: 'https://example.com' },
      output: 'page output',
      title: 'Navigate',
      time: { start: 100, end: 200 },
    },
  });
  assert.ok(tool);
  assert.equal(tool.detail, 'https://example.com');
});

test('infra verify: normalizeToolPart includes error detail', () => {
  const tool = normalizeToolPart({
    id: 'part-3',
    sessionID: 'ses-1',
    messageID: 'msg-1',
    type: 'tool',
    callID: 'call-3',
    tool: 'unchainedsky_js_eval',
    state: {
      status: 'error',
      input: {},
      error: 'Timeout evaluating expression',
      title: 'Evaluate',
      time: { start: 100, end: 300 },
    },
  });
  assert.ok(tool);
  assert.equal(tool.status, 'error');
  assert.equal(tool.detail, 'Timeout evaluating expression');
});
