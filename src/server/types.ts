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

export type LinkItem = {
  text: string;
  href: string;
};

export type InfoRow = {
  label: string;
  value: string;
};

export type PageSection = {
  id: string;
  title: string;
  paragraphs: string[];
};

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

export type MirrorFidelity = {
  visualRegions: number;
  crossOriginFrames: number;
  shadowRoots: number;
  omittedAdoptedStyleSheets: number;
  omittedSensitiveFields: number;
  truncated: boolean;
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
    deviceScaleFactor: number;
    scrollX: number;
    scrollY: number;
  };
  fidelity: MirrorFidelity;
  adoptedStyles?: Array<{ hostId: string; css: string; sheetCount: number }>;
  transport: { rawBytes: number };
};

export type MirrorPatchOperation =
  | { op: 'replace'; targetId: string; html: string }
  | { op: 'attributes'; targetId: string; attributes: Record<string, string> }
  | { op: 'text'; targetId: string; text: string }
  | { op: 'remove'; targetId: string }
  | { op: 'state'; targetId: string; value?: string; checked?: boolean; selectedIndex?: number }
  | { op: 'scroll'; targetId: string; x: number; y: number };

export type MirrorDocumentPatch = {
  runId: string;
  seq: number;
  previousSeq: number;
  operations: MirrorPatchOperation[];
  transport: { rawBytes: number };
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

export type BrowserProfileLaunch = {
  profile: BrowserProfile;
  source: SourceStatus;
};

export type BrowserHeadlessLaunch = {
  source: SourceStatus;
};

type EventMeta = {
  at: string;
  provenance?: EventProvenance;
  runId?: string;
};

export type MirrorEvent =
  | ({ type: 'session.start'; runId: string; topic: string; mode: AdapterMode; viewerMode?: ViewerMode; observerSessionId?: string } & EventMeta)
  | ({ type: 'agent.step'; label: string; detail?: string; status: 'running' | 'done' | 'error' } & EventMeta)
  | ({ type: 'browser.url'; url: string; title?: string } & EventMeta)
  | ({ type: 'page.state'; page: PageState } & EventMeta)
  | ({ type: 'source.probe'; probe: Record<string, unknown> } & EventMeta)
  | ({ type: 'mirror.snapshot'; snapshot: MirrorDocumentSnapshot } & EventMeta)
  | ({ type: 'mirror.patch'; patch: MirrorDocumentPatch } & EventMeta)
  | ({ type: 'mirror.action'; actionId: string; ok: boolean; reason: string } & EventMeta)
  | ({ type: 'browser.snapshot'; mime: string; data: string } & EventMeta)
  | ({ type: 'agent.done'; summary: string } & EventMeta)
  | ({ type: 'agent.error'; message: string } & EventMeta)
  | ({ type: 'opencode.connection'; state: OpenCodeConnectionState; detail?: string } & EventMeta)
  | ({ type: 'opencode.selection'; session: OpenCodeSessionSummary | null } & EventMeta)
  | ({ type: 'opencode.activity'; sessionId: string; eventType: string; messageId?: string; partId?: string } & EventMeta)
  | ({ type: 'opencode.tool'; notification: OpenCodeToolNotification } & EventMeta);

export type BrowserController = {
  readonly mode: AdapterMode;
  navigate(url: string): Promise<string>;
  extractPageState(): Promise<PageState>;
  evaluate(expression: string): Promise<string>;
  provenance(): EventProvenance;
  sourceStatus(): Promise<SourceStatus>;
  listProfiles?(): Promise<BrowserProfile[]>;
  launchProfile?(profileId: string): Promise<BrowserProfileLaunch>;
  launchHeadless?(): Promise<BrowserHeadlessLaunch>;
  pinCurrentTab?(): Promise<SourceStatus>;
  screenshot?(): Promise<{ mime: string; data: string }>;
};
