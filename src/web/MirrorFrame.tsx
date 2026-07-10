import { useEffect, useRef, useState } from 'react';

export type MirrorAttributes = Record<string, string>;

export type MirrorSnapshot = {
  runId: string;
  seq: number;
  document: {
    url: string;
    title: string;
    doctype: string;
    head: string;
    body: string;
    htmlAttrs: MirrorAttributes;
    bodyAttrs: MirrorAttributes;
    hash: string;
  };
  viewport: {
    width: number;
    height: number;
    deviceScaleFactor?: number;
    scrollX?: number;
    scrollY?: number;
  };
  fidelity: unknown;
  adoptedStyles?: Array<{ hostId: string; css: string; sheetCount: number }>;
};

export type MirrorPatchOperation =
  | { op: 'attributes'; targetId: string; attributes: Record<string, string | null> }
  | { op: 'text'; targetId: string; text: string }
  | { op: 'replace'; targetId: string; html: string }
  | { op: 'remove'; targetId: string }
  | {
      op: 'state';
      targetId: string;
      value?: string;
      checked?: boolean;
      selectedIndex?: number;
      open?: boolean;
    }
  | { op: 'scroll'; targetId?: string; x: number; y: number };

export type MirrorPatch = {
  runId: string;
  seq: number;
  previousSeq: number;
  operations: MirrorPatchOperation[];
};

export type MirrorAction = {
  targetId: string;
  kind: 'click' | 'input' | 'change' | 'key' | 'scroll';
  value?: string;
  checked?: boolean;
  key?: string;
  x?: number;
  y?: number;
  tag?: string;
  role?: string;
  label?: string;
  confirmed?: boolean;
};

export type MirrorInteractionMode = 'observer' | 'interactive';

export type MirrorSemanticSummary = {
  runId: string;
  seq: number;
  url: string;
  title: string;
  headings: Array<{ targetId?: string; level: number; text: string }>;
  landmarks: Array<{ targetId?: string; role: string; label: string }>;
  controls: Array<{
    targetId?: string;
    tag: string;
    kind: string;
    role?: string;
    label: string;
    disabled: boolean;
    checked?: boolean;
  }>;
  links: Array<{ targetId?: string; text: string; href: string }>;
  forms: Array<{ targetId?: string; label: string; controls: number }>;
  counts: { headings: number; landmarks: number; controls: number; links: number; forms: number };
  render: {
    elements: number;
    visibleElements: number;
    styleSheets: number;
    pendingStyleLinks: number;
    resourceEntries: number;
    imageEntries: number;
    scrollWidth: number;
    scrollHeight: number;
    bodyDisplay: string;
    bodyVisibility: string;
    bodyOpacity: string;
    bodyColor: string;
    bodyBackground: string;
    viewportVisibleElements: number;
    firstPainted: Array<{ tag: string; text: string; rect: [number, number, number, number]; color: string; background: string }>;
  };
};

export type MirrorFrameProps = {
  snapshot: MirrorSnapshot | null;
  patches: MirrorPatch[];
  onAction: (action: MirrorAction) => void;
  onSemantic: (summary: MirrorSemanticSummary) => void;
  onResync: (reason: string) => void;
  interactionMode?: MirrorInteractionMode;
  className?: string;
};

type SentPosition = { runId: string; seq: number };

const PARENT_CHANNEL = 'unchained-mirror';
const RENDERER_CHANNEL = 'unchained-mirror-renderer';
const MAX_PATCH_HISTORY = 256;

function createNonce() {
  return globalThis.crypto.randomUUID();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function postToRenderer(frame: HTMLIFrameElement | null, message: unknown) {
  // Sandboxing without allow-same-origin gives the renderer an opaque origin.
  frame?.contentWindow?.postMessage(message, '*');
}

function restoreRenderer(
  frame: HTMLIFrameElement | null,
  nonce: string,
  snapshot: MirrorSnapshot | null,
  history: MirrorPatch[],
  interactionMode: MirrorInteractionMode
): SentPosition | null {
  if (!snapshot) return null;

  postToRenderer(frame, { channel: PARENT_CHANNEL, nonce, kind: 'interaction-mode', mode: interactionMode });
  postToRenderer(frame, { channel: PARENT_CHANNEL, nonce, kind: 'snapshot', snapshot });
  let seq = snapshot.seq;
  const patches = history
    .filter((candidate) => candidate.runId === snapshot.runId && candidate.seq > snapshot.seq)
    .sort((left, right) => left.seq - right.seq);

  for (const candidate of patches) {
    if (candidate.previousSeq !== seq || candidate.seq !== seq + 1) break;
    postToRenderer(frame, { channel: PARENT_CHANNEL, nonce, kind: 'patch', patch: candidate });
    seq = candidate.seq;
  }

  return { runId: snapshot.runId, seq };
}

export function MirrorFrame({
  snapshot,
  patches,
  onAction,
  onSemantic,
  onResync,
  interactionMode = 'interactive',
  className
}: MirrorFrameProps) {
  const [nonce] = useState(createNonce);
  const [ready, setReady] = useState(false);
  const [hostWidth, setHostWidth] = useState(0);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const readyRef = useRef(false);
  const snapshotRef = useRef<MirrorSnapshot | null>(snapshot);
  const historyRef = useRef<MirrorPatch[]>([]);
  const sentPositionRef = useRef<SentPosition | null>(null);
  const seenPatchKeysRef = useRef(new Set<string>());
  const snapshotKeyRef = useRef('');
  const onActionRef = useRef(onAction);
  const onSemanticRef = useRef(onSemantic);
  const onResyncRef = useRef(onResync);
  const interactionModeRef = useRef(interactionMode);

  useEffect(() => {
    onActionRef.current = onAction;
  }, [onAction]);

  useEffect(() => {
    onSemanticRef.current = onSemantic;
  }, [onSemantic]);

  useEffect(() => {
    onResyncRef.current = onResync;
  }, [onResync]);

  useEffect(() => {
    interactionModeRef.current = interactionMode;
    if (readyRef.current) {
      postToRenderer(iframeRef.current, { channel: PARENT_CHANNEL, nonce, kind: 'interaction-mode', mode: interactionMode });
    }
  }, [interactionMode, nonce]);

  useEffect(() => {
    function handleMessage(event: MessageEvent<unknown>) {
      if (event.source !== iframeRef.current?.contentWindow || !isRecord(event.data)) return;
      if (event.data.channel !== RENDERER_CHANNEL || event.data.nonce !== nonce) return;

      if (event.data.kind === 'ready') {
        if (readyRef.current) return;
        readyRef.current = true;
        setReady(true);
        sentPositionRef.current = restoreRenderer(
          iframeRef.current,
          nonce,
          snapshotRef.current,
          historyRef.current,
          interactionModeRef.current
        );
        return;
      }

      if (event.data.kind === 'semantic' && isRecord(event.data.summary)) {
        const summary = event.data.summary as Partial<MirrorSemanticSummary>;
        if (summary.runId === snapshotRef.current?.runId && typeof summary.seq === 'number') {
          onSemanticRef.current(summary as MirrorSemanticSummary);
        }
        return;
      }

      if (event.data.kind === 'action' && isRecord(event.data.action)) {
        if (interactionModeRef.current !== 'interactive') return;
        const action = event.data.action;
        if (typeof action.targetId === 'string' && typeof action.kind === 'string') {
          onActionRef.current(action as MirrorAction);
        }
        return;
      }

      if (event.data.kind === 'resync') {
        onResyncRef.current(typeof event.data.reason === 'string' ? event.data.reason : 'renderer-requested');
      }
    }

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [nonce]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const update = () => setHostWidth(host.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    snapshotRef.current = snapshot;
    if (!snapshot) return;

    historyRef.current = historyRef.current.filter(
      (candidate) => candidate.runId === snapshot.runId && candidate.seq > snapshot.seq
    );
    const snapshotKey = `${snapshot.runId}:${snapshot.seq}:${snapshot.document.hash}`;
    if (snapshotKeyRef.current === snapshotKey) return;
    snapshotKeyRef.current = snapshotKey;
    historyRef.current = [];
    seenPatchKeysRef.current = new Set();

    if (readyRef.current) {
      sentPositionRef.current = restoreRenderer(iframeRef.current, nonce, snapshot, [], interactionModeRef.current);
    }
  }, [nonce, snapshot]);

  useEffect(() => {
    for (const patch of patches) {
      const patchKey = `${patch.runId}:${patch.seq}`;
      if (seenPatchKeysRef.current.has(patchKey)) continue;
      seenPatchKeysRef.current.add(patchKey);
      historyRef.current.push(patch);
      historyRef.current = historyRef.current.slice(-MAX_PATCH_HISTORY);

      const activeSnapshot = snapshotRef.current;
      if (!readyRef.current || !activeSnapshot || patch.runId !== activeSnapshot.runId) continue;
      const sent = sentPositionRef.current;
      if (sent?.runId === patch.runId && patch.seq <= sent.seq) continue;
      if (!sent || sent.runId !== patch.runId || patch.previousSeq !== sent.seq || patch.seq !== sent.seq + 1) {
        onResyncRef.current('parent-sequence-gap');
        break;
      }
      postToRenderer(iframeRef.current, { channel: PARENT_CHANNEL, nonce, kind: 'patch', patch });
      sentPositionRef.current = { runId: patch.runId, seq: patch.seq };
    }
    if (seenPatchKeysRef.current.size > MAX_PATCH_HISTORY * 2) {
      seenPatchKeysRef.current = new Set(Array.from(seenPatchKeysRef.current).slice(-MAX_PATCH_HISTORY));
    }
  }, [nonce, patches]);

  const sourceWidth = Math.max(320, snapshot?.viewport.width || hostWidth || 320);
  const sourceHeight = Math.max(320, snapshot?.viewport.height || 720);
  const scale = hostWidth > 0 ? Math.min(1, hostWidth / sourceWidth) : 1;

  return (
    <div
      ref={hostRef}
      className={className}
      data-mirror-frame=""
      data-interaction-mode={interactionMode}
      aria-busy={!ready}
      style={{ position: 'relative', width: '100%', height: '100%', minHeight: 180 }}
    >
      <div style={{ width: sourceWidth * scale, height: sourceHeight * scale, overflow: 'hidden' }}>
        <iframe
          ref={iframeRef}
          src="/renderer.html"
          name={nonce}
          sandbox="allow-scripts"
          title="Semantic browser mirror"
          onLoad={() => {
            readyRef.current = false;
            sentPositionRef.current = null;
            setReady(false);
          }}
          style={{
            display: 'block',
            width: sourceWidth,
            height: sourceHeight,
            border: 0,
            background: '#fff',
            transform: `scale(${scale})`,
            transformOrigin: 'top left'
          }}
        />
      </div>
      {!ready && (
        <div
          role="status"
          style={{
            position: 'absolute',
            inset: 0,
            display: 'grid',
            placeItems: 'center',
            pointerEvents: 'none',
            color: '#aeb8aa',
            background: '#111511',
            font: '11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace',
            letterSpacing: '0.12em',
            textTransform: 'uppercase'
          }}
        >
          Initializing isolated renderer
        </div>
      )}
    </div>
  );
}

export default MirrorFrame;
