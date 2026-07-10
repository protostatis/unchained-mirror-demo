import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import MirrorFrame, {
  type MirrorAction,
  type MirrorPatch,
  type MirrorSemanticSummary,
  type MirrorSnapshot
} from './MirrorFrame';
import type {
  BrowserHeadlessLaunchResponse,
  BrowserProfile,
  BrowserProfileLaunchResponse,
  BrowserProfilesResponse,
  ControlSession,
  HealthResponse,
  MirrorDocumentPatch,
  MirrorDocumentSnapshot,
  MirrorEvent,
  PageState,
  SourceStatus,
  ViewerMode
} from './types';
import './styles.css';

type ConnectionState = 'connecting' | 'connected' | 'offline';

function eventTime(value: string) {
  return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function wsUrl() {
  return `ws://${window.location.hostname || '127.0.0.1'}:8787/ws`;
}

function TopBar({
  connection,
  mode,
  page,
  sourceStatus,
  profiles,
  profileChoice,
  profileBusy,
  profileError,
  running,
  ready,
  onRun,
  onProfileChoice,
  onRequestProfile,
  onRequestHeadless
}: {
  connection: ConnectionState;
  mode: string;
  page: PageState | null;
  sourceStatus: SourceStatus | null;
  profiles: BrowserProfile[];
  profileChoice: string;
  profileBusy: boolean;
  profileError: string;
  running: boolean;
  ready: boolean;
  onRun: (topic: string) => void;
  onProfileChoice: (profileId: string) => void;
  onRequestProfile: (profileId: string) => void;
  onRequestHeadless: () => void;
}) {
  const [topic, setTopic] = useState('https://www.engadget.com/');
  const selectedProfile = profiles.find((profile) => profile.id === profileChoice);
  const activeProfile = profiles.find((profile) => profile.id === sourceStatus?.profileId);
  const profileIsActive = Boolean(
    profileChoice && sourceStatus?.connected && sourceStatus.headless === false && sourceStatus.profileId === profileChoice
  );
  const localMode = mode === 'local';
  const headlessIsActive = Boolean(sourceStatus?.connected && sourceStatus.headless === true);
  const sourceMode = sourceStatus?.headless === true ? 'headless' : sourceStatus?.headless === false ? 'headed' : 'pending';

  return (
    <header className="topbar">
      <div className="brand-block">
        <div className="eyebrow">Unchained / mirror lab</div>
        <h1>Browse in structure.<br /><em>Render in trust.</em></h1>
        <div className="connection-line">
          <span className={`status-dot ${connection}`} />
          <span>{connection}</span>
          <span className="mode-chip">{mode || 'booting'}</span>
          <span className="mode-chip subtle">{sourceMode}</span>
        </div>
      </div>

      <section className="source-control" aria-labelledby="source-control-label">
        <div className="control-heading">
          <span>01</span>
          <div><strong id="source-control-label">Source identity</strong><small>Profile or isolated sandbox</small></div>
        </div>
        <div className="profile-picker">
          <select
            aria-label="Chrome source profile"
            value={profileChoice}
            disabled={!localMode || profileBusy || running}
            onChange={(event) => onProfileChoice(event.target.value)}
          >
            <option value="">{localMode ? (profiles.length ? 'Choose a Chrome profile' : 'No profiles discovered') : 'Managed by remote adapter'}</option>
            {profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>{profile.name} ({profile.id})</option>
            ))}
          </select>
          <div className="source-launch-actions">
            <button
              type="button"
              className="profile-launch"
              disabled={!localMode || !selectedProfile || profileBusy || running || profileIsActive}
              onClick={() => selectedProfile && onRequestProfile(selectedProfile.id)}
            >
              {profileBusy ? 'Starting...' : profileIsActive ? 'Headed active' : 'Start headed'}
            </button>
            <button
              type="button"
              className="headless-launch"
              disabled={!localMode || profileBusy || running || headlessIsActive}
              onClick={onRequestHeadless}
            >
              {profileBusy ? 'Starting...' : headlessIsActive ? 'Headless active' : 'Start headless'}
            </button>
          </div>
        </div>
        <p className={profileError ? 'control-note error-note' : 'control-note'}>
          {profileError || (headlessIsActive
            ? 'Isolated headless Chrome is attached without saved profile state.'
            : activeProfile
              ? `${activeProfile.name} is attached; cookies stay inside source Chrome.`
              : localMode
                ? 'Choose a signed-in headed profile or an isolated headless browser.'
                : 'Source selection is handled by the connected Unchained agent.')}
        </p>
      </section>

      <form
        className="run-form"
        onSubmit={(event) => {
          event.preventDefault();
          onRun(topic);
        }}
      >
        <div className="control-heading">
          <span>02</span>
          <div><strong>Destination</strong><small>HTTP(S) address</small></div>
        </div>
        <div className="url-command">
          <span aria-hidden="true">URL</span>
          <input
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
            placeholder="engadget.com"
            aria-label="Website URL"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          <button disabled={running || !ready || !topic.trim()}>{running ? 'Mirroring...' : ready ? 'Open mirror' : 'Source offline'}</button>
        </div>
        <div className="run-meta"><span>post-JS DOM</span><span>sanitized</span><span>live patches</span></div>
      </form>

      <div className="status-stack">
        <span>live source</span>
        <strong>{page?.url ? new URL(page.url).hostname : sourceStatus?.title || 'No page loaded'}</strong>
        <small>{sourceStatus?.tabId ? `tab ${sourceStatus.tabId.slice(0, 8)}` : sourceStatus?.source || 'waiting for source browser'}</small>
      </div>
    </header>
  );
}

function SourceDialog({ profile, sourceKind, busy, onCancel, onConfirm }: {
  profile?: BrowserProfile;
  sourceKind: 'headed' | 'headless';
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const headed = sourceKind === 'headed';
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  return (
    <div className="dialog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !busy && onCancel()}>
      <section className="profile-dialog" role="dialog" aria-modal="true" aria-labelledby="profile-dialog-title">
        <div className="dialog-index">Source handoff / 01</div>
        <h2 id="profile-dialog-title">Restart in <em>{headed ? profile?.name : 'headless mode'}</em>?</h2>
        <p>{headed
          ? `The current mirror will stop. A headed Chrome window will open with this profile's cookies and signed-in state available only to the source browser.`
          : 'The current mirror will stop. An isolated headless Chrome session will open without saved logins or profile cookies.'}</p>
        <div className="privacy-ledger">
          <div><span>Identity</span><strong>{headed ? profile?.id : 'Ephemeral sandbox'}</strong></div>
          <div><span>Mirror policy</span><strong>Inputs redacted</strong></div>
          <div><span>Challenge policy</span><strong>Never automated</strong></div>
        </div>
        <div className="dialog-actions">
          <button type="button" className="quiet-button" disabled={busy} onClick={onCancel}>Keep current source</button>
          <button type="button" className="confirm-button" disabled={busy} onClick={onConfirm}>{busy ? 'Starting Chrome...' : headed ? 'Launch headed Chrome' : 'Launch headless Chrome'}</button>
        </div>
      </section>
    </div>
  );
}

function BrowserMirror({ page, snapshot, patches, sourceStatus, interactionMode, onAction, onSemantic, onResync }: {
  page: PageState | null;
  snapshot: MirrorDocumentSnapshot | null;
  patches: MirrorDocumentPatch[];
  sourceStatus: SourceStatus | null;
  interactionMode: 'interactive' | 'observer';
  onAction: (action: MirrorAction) => void;
  onSemantic: (summary: MirrorSemanticSummary) => void;
  onResync: (reason: string) => void;
}) {
  if (!snapshot) {
    return (
      <section className="browser-frame empty-frame">
        <div className="address-strip"><span className="protocol">mirror</span><span>semantic://awaiting-destination</span></div>
        <div className="empty-copy">
          <div className="empty-orbit" aria-hidden="true"><span>DOM</span><i /><b>CSS</b></div>
          <div className="empty-kicker">Source-to-viewer semantic channel</div>
          <h2>The web, carried<br /><em>without its pixels.</em></h2>
          <p>Choose a source identity, enter any public URL, and watch Chrome's rendered structure arrive as a sanitized, interactive mirror.</p>
          <div className="empty-ledger">
            <div><span>01</span><strong>{sourceStatus?.connected ? 'Source ready' : 'Attach Chrome'}</strong><small>{sourceStatus?.headless === false ? 'headed profile' : sourceStatus?.headless ? 'headless session' : 'connection pending'}</small></div>
            <div><span>02</span><strong>Navigate</strong><small>real Chrome + site JS</small></div>
            <div><span>03</span><strong>Recompose</strong><small>DOM + CSS + patches</small></div>
          </div>
          {page && <p className="fallback-note">Semantic state loaded for {page.title}.</p>}
        </div>
      </section>
    );
  }

  return (
    <section className="browser-frame">
      <div className="address-strip">
        <span className="protocol">mirror</span>
        <span className="url-text">{snapshot.document.url}</span>
      </div>
      <div className="mirror-frame-host">
        <MirrorFrame
          snapshot={snapshot as MirrorSnapshot}
          patches={patches as unknown as MirrorPatch[]}
          onAction={onAction}
          onSemantic={onSemantic}
          onResync={onResync}
          interactionMode={interactionMode}
        />
      </div>
    </section>
  );
}

function InspectorPanel({ page, events, semantic, documentSnapshot, sourceStatus, probe }: {
  page: PageState | null;
  events: MirrorEvent[];
  semantic: MirrorSemanticSummary | null;
  documentSnapshot: MirrorDocumentSnapshot | null;
  sourceStatus: SourceStatus | null;
  probe: Record<string, unknown> | null;
}) {
  const lastStep = [...events].reverse().find((event) => event.type === 'agent.step' || event.type === 'agent.done' || event.type === 'agent.error');
  const nodeCount = semantic ? semantic.counts.headings + semantic.counts.landmarks + semantic.counts.controls + semantic.counts.links : 0;
  const provenanceEvent = [...events].reverse().find((event) => 'provenance' in event && event.provenance);
  const provenance = provenanceEvent && 'provenance' in provenanceEvent ? provenanceEvent.provenance : undefined;
  const adoptedCount = documentSnapshot?.adoptedStyles?.reduce((count, entry) => count + entry.sheetCount, 0) ?? 0;
  const remainingOmitted = documentSnapshot?.fidelity.omittedAdoptedStyleSheets ?? 0;
  const fidelityNotes = [
    documentSnapshot?.fidelity.truncated ? 'Document capture reached its size or node budget.' : '',
    adoptedCount > 0 && remainingOmitted > 0
      ? `${adoptedCount} constructed stylesheets captured; ${remainingOmitted} omitted by access or stylesheet budget.`
      : remainingOmitted > 0
        ? `${remainingOmitted} constructed stylesheets omitted by access or stylesheet budget.`
        : '',
    semantic?.render.pendingStyleLinks
      ? `${semantic.render.pendingStyleLinks} mirrored stylesheet links are still unavailable.`
      : '',
    documentSnapshot?.fidelity.crossOriginFrames
      ? `${documentSnapshot.fidelity.crossOriginFrames} cross-origin frames were omitted.`
      : ''
  ].filter(Boolean);
  const sourceSummary = sourceStatus?.mode === 'local'
    ? sourceStatus.headless === true
      ? 'Local headless Chrome driven through the installed unchained CLI.'
      : sourceStatus.headless === false
        ? 'Local headed Chrome driven through the installed unchained CLI.'
        : 'Local Chrome driven through the installed unchained CLI.'
    : page?.source === 'unchained-mcp'
      ? 'Real Chrome controlled through Unchained MCP tools.'
      : page?.source === 'unchained-webcmd'
        ? 'Real Chrome controlled through Unchained /web/cmd.'
        : 'Mock mode. UI only; no browser controlled.';

  return (
    <aside className="inspector">
      <section>
        <div className="panel-label">Source of truth</div>
        <h2>{documentSnapshot?.document.title || page?.title || 'No page loaded'}</h2>
        <p>{sourceSummary}</p>
      </section>
      <section className="metric-grid">
        <div><span>nodes</span><strong>{nodeCount}</strong></div>
        <div><span>controls</span><strong>{semantic?.counts.controls ?? 0}</strong></div>
        <div><span>links</span><strong>{semantic?.counts.links ?? page?.links.length ?? 0}</strong></div>
        <div><span>raw bytes</span><strong>{documentSnapshot ? Math.round(documentSnapshot.transport.rawBytes / 1024) + 'k' : '-'}</strong></div>
      </section>
      <section>
        <div className="panel-label">Source path</div>
        <dl className="source-grid">
          <div><dt>browser</dt><dd>{sourceStatus?.mode === 'local' && sourceStatus.headless !== null ? `Local ${sourceStatus.headless ? 'headless' : 'headed'} Chrome` : sourceStatus?.browser || 'unknown'}</dd></div>
          <div><dt>driver</dt><dd>{sourceStatus?.driver || provenance?.driver || 'unknown'}</dd></div>
          <div><dt>transport</dt><dd>{sourceStatus?.transport || provenance?.transport || 'unknown'}</dd></div>
          <div><dt>tab</dt><dd>{sourceStatus?.tabId || provenance?.tabId || 'auto'}</dd></div>
          <div><dt>data path</dt><dd>compressed sanitized DOM + patches</dd></div>
          <div><dt>pixels</dt><dd>not streamed</dd></div>
          <div><dt>fidelity</dt><dd>{fidelityNotes.length ? 'degraded / inspect notes' : documentSnapshot ? 'post-JS DOM + CSS' : 'waiting'}</dd></div>
        </dl>
        {fidelityNotes.length > 0 && <p className="warning-copy">{fidelityNotes.join(' ')}</p>}
        {sourceStatus?.warning && <p className="warning-copy">{sourceStatus.warning}</p>}
        {sourceStatus?.error && <p className="warning-copy">{sourceStatus.error}</p>}
      </section>
      <section>
        <div className="panel-label">Agent intent</div>
        <p className="current-step">{lastStep ? ('summary' in lastStep ? lastStep.summary : lastStep.type === 'agent.error' ? lastStep.message : lastStep.label) : 'Waiting for run.'}</p>
      </section>
      <section>
        <div className="panel-label">Raw page.state JSON</div>
        <pre className="raw-json">{semantic ? JSON.stringify({ semantic, fidelity: documentSnapshot?.fidelity, probe }, null, 2) : page ? JSON.stringify(page, null, 2) : 'Waiting for mirror state'}</pre>
      </section>
    </aside>
  );
}

function Timeline({ events }: { events: MirrorEvent[] }) {
  return (
    <footer className="timeline">
      <div className="timeline-title">Flight recorder</div>
      <div className="event-rail">
        {events.slice(-24).map((event, index) => {
          const label = event.type === 'agent.step' ? event.label : event.type === 'browser.url' ? 'URL update' : event.type === 'page.state' ? 'Semantic state' : event.type === 'mirror.snapshot' ? 'DOM snapshot' : event.type === 'mirror.patch' ? 'DOM patch' : event.type === 'source.probe' ? 'Unbrowser probe' : event.type === 'mirror.action' ? 'Interaction' : event.type === 'agent.done' ? 'Done' : event.type === 'agent.error' ? 'Error' : event.type === 'session.start' ? 'Session' : 'Visual proof';
          const status = event.type === 'agent.step' ? event.status : event.type === 'agent.error' ? 'error' : 'done';
          return (
            <div className={`event-pill ${status}`} key={`${event.at}-${index}`}>
              <span>{eventTime(event.at)}</span>
              <strong>{label}</strong>
            </div>
          );
        })}
      </div>
    </footer>
  );
}

function App() {
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [events, setEvents] = useState<MirrorEvent[]>([]);
  const [page, setPage] = useState<PageState | null>(null);
  const [running, setRunning] = useState(false);
  const [mode, setMode] = useState('');
  const [documentSnapshot, setDocumentSnapshot] = useState<MirrorDocumentSnapshot | null>(null);
  const [documentPatches, setDocumentPatches] = useState<MirrorDocumentPatch[]>([]);
  const [semantic, setSemantic] = useState<MirrorSemanticSummary | null>(null);
  const [probe, setProbe] = useState<Record<string, unknown> | null>(null);
  const [sourceStatus, setSourceStatus] = useState<SourceStatus | null>(null);
  const [controlToken, setControlToken] = useState('');
  const [viewerMode, setViewerMode] = useState<ViewerMode>('manual');
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [profileChoice, setProfileChoice] = useState('');
  const [pendingProfileId, setPendingProfileId] = useState('');
  const [pendingHeadless, setPendingHeadless] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState('');
  const activeRunId = useRef<string | null>(null);
  const actionTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
    void (async () => {
      try {
        const sessionResponse = await fetch('/api/session');
        if (!sessionResponse.ok) throw new Error(`Session HTTP ${sessionResponse.status}`);
        const session = await sessionResponse.json() as ControlSession;
        if (disposed) return;
        setControlToken(session.token);
        setViewerMode(session.viewerMode || 'manual');

        void fetch('/health')
          .then(async (response) => {
            const data = await response.json() as HealthResponse;
            if (disposed) return;
            setMode(data.mode);
            setSourceStatus(data.source);
            if (data.mode !== 'local') return;
            const profileResponse = await fetch('/api/browser/profiles', {
              headers: { 'X-Mirror-Token': session.token }
            });
            const profileData = await profileResponse.json() as BrowserProfilesResponse;
            if (!profileResponse.ok) throw new Error(profileData.error || `Profiles HTTP ${profileResponse.status}`);
            if (disposed) return;
            setProfiles(profileData.profiles);
            const preferred = profileData.activeProfileId || profileData.profiles.find((profile) => profile.isDefault)?.id || profileData.profiles[0]?.id || '';
            setProfileChoice((current) => current || preferred);
          })
          .catch((error) => {
            if (!disposed) setProfileError(error instanceof Error ? error.message : 'Unable to list Chrome profiles');
          });

        socket = new WebSocket(wsUrl(), ['unchained-mirror-v1', `mirror-token.${session.token}`]);
        socket.onopen = () => setConnection('connected');
        socket.onclose = () => {
          setConnection('offline');
          setRunning(false);
          activeRunId.current = null;
        };
        socket.onerror = () => setConnection('offline');
        socket.onmessage = (message) => {
          const event = JSON.parse(message.data) as MirrorEvent;
          if (event.type === 'session.start') {
            activeRunId.current = event.runId;
            setEvents([event]);
            setMode(event.mode);
            setViewerMode(event.viewerMode || 'manual');
            setRunning(true);
            setPage(null);
            setDocumentSnapshot(null);
            setDocumentPatches([]);
            setSemantic(null);
            setProbe(null);
            for (const timer of actionTimers.current.values()) clearTimeout(timer);
            actionTimers.current.clear();
            return;
          }
          if (event.type === 'opencode.selection') setViewerMode(event.session ? 'opencode-observer' : 'manual');
          if ('runId' in event && event.runId && event.runId !== activeRunId.current) return;
          setEvents((current) => [...current, event].slice(-200));
          if (event.type === 'page.state') setPage(event.page);
          if (event.type === 'source.probe') setProbe(event.probe);
          if (event.type === 'mirror.snapshot') {
            setDocumentSnapshot(event.snapshot);
            setDocumentPatches([]);
          }
          if (event.type === 'mirror.patch') {
            setDocumentPatches((current) => [...current, event.patch].slice(-300));
          }
          if (event.type === 'agent.done' || event.type === 'agent.error') setRunning(false);
        };
      } catch (error) {
        if (disposed) return;
        setConnection('offline');
        setEvents([{ type: 'agent.error', message: `Unable to establish control session: ${(error as Error).message}`, at: new Date().toISOString() }]);
      }
    })();

    return () => {
      disposed = true;
      for (const timer of actionTimers.current.values()) clearTimeout(timer);
      actionTimers.current.clear();
      socket?.close();
    };
  }, []);

  function clearMirrorState() {
    activeRunId.current = null;
    setRunning(false);
    setPage(null);
    setDocumentSnapshot(null);
    setDocumentPatches([]);
    setSemantic(null);
    setProbe(null);
  }

  async function run(topic: string) {
    if (!controlToken) return;
    setRunning(true);
    setEvents([]);
    setPage(null);
    setDocumentSnapshot(null);
    setDocumentPatches([]);
    setSemantic(null);
    setProbe(null);
    setViewerMode('manual');
    try {
      const response = await fetch('/api/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mirror-Token': controlToken },
        body: JSON.stringify({ topic })
      });
      const data = await response.json().catch(() => ({})) as { error?: string; runId?: string };
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      if (data.runId) activeRunId.current = data.runId;
      void fetch('/health').then((health) => health.json()).then((health: HealthResponse) => setSourceStatus(health.source)).catch(() => undefined);
    } catch (error) {
      setRunning(false);
      activeRunId.current = null;
      setEvents([{ type: 'agent.error', message: (error as Error).message, at: new Date().toISOString() }]);
    }
  }

  async function launchProfile(profileId: string) {
    if (!controlToken || !profileId) return;
    setProfileBusy(true);
    setProfileError('');
    try {
      const response = await fetch('/api/browser/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mirror-Token': controlToken },
        body: JSON.stringify({ profileId })
      });
      const data = await response.json().catch(() => ({})) as Partial<BrowserProfileLaunchResponse>;
      if (!response.ok || !data.source || !data.profile) throw new Error(data.error || `Profile launch HTTP ${response.status}`);
      clearMirrorState();
      setSourceStatus(data.source);
      setProfileChoice(data.profile.id);
      setPendingProfileId('');
      setEvents([{ type: 'agent.step', label: 'Headed source ready', detail: `${data.profile.name} is attached to ${data.source.tabId.slice(0, 8)}.`, status: 'done', at: new Date().toISOString() }]);
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : 'Unable to launch Chrome profile');
    } finally {
      setProfileBusy(false);
    }
  }

  async function launchHeadless() {
    if (!controlToken) return;
    setProfileBusy(true);
    setProfileError('');
    try {
      const response = await fetch('/api/browser/headless', { method: 'POST', headers: { 'X-Mirror-Token': controlToken } });
      const data = await response.json().catch(() => ({})) as Partial<BrowserHeadlessLaunchResponse>;
      if (!response.ok || !data.source) throw new Error(data.error || `Headless launch HTTP ${response.status}`);
      clearMirrorState();
      setSourceStatus(data.source);
      setPendingHeadless(false);
      setEvents([{ type: 'agent.step', label: 'Headless source ready', detail: `Isolated Chrome is attached to ${data.source.tabId.slice(0, 8)}.`, status: 'done', at: new Date().toISOString() }]);
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : 'Unable to launch headless Chrome');
    } finally {
      setProfileBusy(false);
    }
  }

  function handleMirrorAction(action: MirrorAction) {
    if (!controlToken || !activeRunId.current || viewerMode !== 'manual') return;
    const scheduledRunId = activeRunId.current;
    const dispatch = async () => {
      if (activeRunId.current !== scheduledRunId) return;
      let confirmed = false;
      const needsConfirmation = action.kind === 'key' || (action.kind === 'click' && (
        action.tag === 'button' || action.role === 'button' || action.tag === 'input'
      ));
      if (needsConfirmation) {
        confirmed = window.confirm(`Send ${action.kind} to ${action.label || action.tag || 'this control'} in the source browser?`);
        if (!confirmed) return;
      }
      try {
        const response = await fetch('/api/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mirror-Token': controlToken },
          body: JSON.stringify({ runId: scheduledRunId, action: { ...action, confirmed } })
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({})) as { error?: string; reason?: string };
          throw new Error(data.error || data.reason || `Action HTTP ${response.status}`);
        }
      } catch (error) {
        const event = { type: 'agent.error', message: `Mirror action failed: ${(error as Error).message}`, runId: scheduledRunId, at: new Date().toISOString() } satisfies MirrorEvent;
        setEvents((current) => [...current, event].slice(-200));
        void requestMirrorResync('action-failed');
      }
    };

    const throttled = action.kind === 'input' || action.kind === 'scroll';
    if (!throttled) {
      void dispatch();
      return;
    }
    const key = `${action.kind}:${action.targetId}`;
    const previous = actionTimers.current.get(key);
    if (previous) clearTimeout(previous);
    actionTimers.current.set(key, setTimeout(() => {
      actionTimers.current.delete(key);
      void dispatch();
    }, 140));
  }

  async function requestMirrorResync(reason: string) {
    const runId = activeRunId.current;
    if (!controlToken || !runId) return;
    try {
      await fetch('/api/resync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mirror-Token': controlToken },
        body: JSON.stringify({ runId, reason })
      });
    } catch {
      // The normal socket/error path reports a disconnected backend.
    }
  }

  const pendingProfile = profiles.find((profile) => profile.id === pendingProfileId);
  return (
    <div className={`app-shell ${running ? 'is-running' : ''}`}>
      <TopBar
        connection={connection}
        mode={mode}
        page={page}
        sourceStatus={sourceStatus}
        profiles={profiles}
        profileChoice={profileChoice}
        profileBusy={profileBusy}
        profileError={profileError}
        running={running}
        ready={connection === 'connected' && Boolean(controlToken) && Boolean(mode) && (mode !== 'local' || Boolean(sourceStatus?.connected))}
        onRun={run}
        onProfileChoice={(profileId) => { setProfileChoice(profileId); setProfileError(''); }}
        onRequestProfile={setPendingProfileId}
        onRequestHeadless={() => setPendingHeadless(true)}
      />
      <main className="app-main">
        <BrowserMirror
          page={page}
          snapshot={documentSnapshot}
          patches={documentPatches}
          sourceStatus={sourceStatus}
          interactionMode={viewerMode === 'manual' ? 'interactive' : 'observer'}
          onAction={handleMirrorAction}
          onSemantic={setSemantic}
          onResync={requestMirrorResync}
        />
        <InspectorPanel
          page={page}
          events={events}
          semantic={semantic}
          documentSnapshot={documentSnapshot}
          sourceStatus={sourceStatus}
          probe={probe}
        />
      </main>
      <Timeline events={events} />
      {pendingProfile && (
        <SourceDialog
          profile={pendingProfile}
          sourceKind="headed"
          busy={profileBusy}
          onCancel={() => setPendingProfileId('')}
          onConfirm={() => void launchProfile(pendingProfile.id)}
        />
      )}
      {pendingHeadless && (
        <SourceDialog
          sourceKind="headless"
          busy={profileBusy}
          onCancel={() => setPendingHeadless(false)}
          onConfirm={() => void launchHeadless()}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
