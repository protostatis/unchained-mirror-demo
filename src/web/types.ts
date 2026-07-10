export type AdapterMode = 'mcp' | 'webcmd' | 'local' | 'mock';
export type ViewerMode = 'manual' | 'opencode-observer';
export type OpenCodeConnectionState = 'disabled' | 'connecting' | 'connected' | 'offline';

export type OpenCodeSessionSummary = {
  id: string;
  title: string;
  parentId?: string;
  createdAt: string;
  updatedAt: string;
};

export type OpenCodeTranscriptPart =
  | { id: string; type: 'text'; text: string }
  | {
      id: string;
      type: 'tool';
      callId: string;
      tool: string;
      status: 'pending' | 'running' | 'completed' | 'error';
      title: string;
      detail?: string;
      browserAffecting: boolean;
    };

export type OpenCodeTranscriptMessage = {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  createdAt: string;
  completedAt?: string;
  parts: OpenCodeTranscriptPart[];
};

export type OpenCodeToolNotification = {
  sessionId: string;
  messageId: string;
  partId: string;
  callId: string;
  tool: string;
  status: 'pending' | 'running' | 'completed' | 'error';
  title: string;
  detail?: string;
  browserAffecting: boolean;
  completedAt?: string;
};

export type LinkItem = { text: string; href: string };
export type InfoRow = { label: string; value: string };
export type PageSection = { id: string; title: string; paragraphs: string[] };

export type PageState = {
  url: string;
  title: string;
  heading: string;
  description?: string;
  lead: string[];
  sections: PageSection[];
  links: LinkItem[];
  infobox: InfoRow[];
  extractedAt: string;
  source: 'unchained-mcp' | 'unchained-webcmd' | 'unchained-local' | 'mock';
};

export type EventProvenance = {
  driver: 'unchained-cli' | 'unchained-mcp' | 'unchained-webcmd' | 'mock';
  transport: string;
  browser: string;
  source: string;
  tabId?: string;
  headless?: boolean;
};

export type SourceStatus = {
  mode: AdapterMode;
  driver: EventProvenance['driver'];
  browser: string;
  transport: string;
  source: string;
  tabId: string;
  headless: boolean | null;
  connected: boolean;
  title?: string;
  url?: string;
  userAgent?: string;
  profileId?: string;
  warning?: string;
  error?: string;
};

export type BrowserProfile = {
  id: string;
  name: string;
  isDefault: boolean;
};

export type BrowserProfilesResponse = {
  ok: boolean;
  profiles: BrowserProfile[];
  activeProfileId: string | null;
  error?: string;
};

export type BrowserProfileLaunchResponse = {
  ok: boolean;
  profile: BrowserProfile;
  source: SourceStatus;
  error?: string;
};

export type BrowserHeadlessLaunchResponse = {
  ok: boolean;
  source: SourceStatus;
  error?: string;
};

export type HealthResponse = {
  ok: boolean;
  mode: AdapterMode;
  port: number;
  source: SourceStatus;
  opencode?: { state: OpenCodeConnectionState; detail: string };
};

export type ControlSession = {
  token: string;
  viewerMode?: ViewerMode;
};

export type OpenCodeStatusResponse = {
  ok: boolean;
  enabled: boolean;
  state: OpenCodeConnectionState;
  detail: string;
  version: string | null;
  viewerMode: ViewerMode;
  selectedSession: OpenCodeSessionSummary | null;
};

export type OpenCodeSessionsResponse = {
  ok: boolean;
  sessions: OpenCodeSessionSummary[];
  error?: string;
};

export type OpenCodeMessagesResponse = {
  ok: boolean;
  messages: OpenCodeTranscriptMessage[];
  error?: string;
};

export type MirrorDocumentSnapshot = {
  runId: string;
  seq: number;
  document: {
    url: string;
    title: string;
    doctype: string;
    head: string;
    body: string;
    htmlAttrs: Record<string, string>;
    bodyAttrs: Record<string, string>;
    hash: string;
  };
  viewport: {
    width: number;
    height: number;
    deviceScaleFactor?: number;
    scrollX?: number;
    scrollY?: number;
  };
  fidelity: {
    visualRegions: number;
    crossOriginFrames: number;
    shadowRoots: number;
    omittedAdoptedStyleSheets: number;
    omittedSensitiveFields: number;
    truncated: boolean;
  };
  adoptedStyles?: Array<{ hostId: string; css: string; sheetCount: number }>;
  transport: { rawBytes: number };
};

export type MirrorDocumentPatch = {
  runId: string;
  seq: number;
  previousSeq: number;
  operations: Array<Record<string, unknown>>;
  transport: { rawBytes: number };
};

export type MirrorEvent =
  | { type: 'session.start'; runId: string; topic: string; mode: AdapterMode; viewerMode?: ViewerMode; observerSessionId?: string; at: string; provenance?: EventProvenance }
  | { type: 'agent.step'; label: string; detail?: string; status: 'running' | 'done' | 'error'; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'browser.url'; url: string; title?: string; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'page.state'; page: PageState; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'source.probe'; probe: Record<string, unknown>; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'mirror.snapshot'; snapshot: MirrorDocumentSnapshot; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'mirror.patch'; patch: MirrorDocumentPatch; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'mirror.action'; actionId: string; ok: boolean; reason: string; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'browser.snapshot'; mime: string; data: string; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'agent.done'; summary: string; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'agent.error'; message: string; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'opencode.connection'; state: OpenCodeConnectionState; detail?: string; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'opencode.selection'; session: OpenCodeSessionSummary | null; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'opencode.activity'; sessionId: string; eventType: string; messageId?: string; partId?: string; at: string; provenance?: EventProvenance; runId?: string }
  | { type: 'opencode.tool'; notification: OpenCodeToolNotification; at: string; provenance?: EventProvenance; runId?: string };
