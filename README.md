# Unchained Mirror Demo

A small standalone demo for exploring a **semantic mirror** of an
Unchained-controlled browser.

Instead of streaming browser pixels, the backend drives a real Chrome tab
through Unchained control surfaces, captures a sanitized post-JavaScript DOM,
and streams a compressed initial snapshot plus small mutation patches. The UI
re-renders the source HTML and CSS in an isolated iframe while deriving compact
semantic state locally for the inspector.

No Playwright/Puppeteer/Selenium is used.

## What It Demonstrates

```text
Real Chrome controlled by Unchained/CDP
  -> navigate any permitted HTTP(S) page
  -> sanitize and identify the rendered DOM
  -> emit one snapshot plus live mutation patches
  -> isolated iframe re-renders original HTML/CSS
  -> interactions route back to source Chrome
```

The browser remains the source of truth. The web UI is only the mirror.

## OpenCode Observer

The backend can attach the mirror to an active OpenCode CLI session without
navigating or operating the source page itself. OpenCode remains the browser
actor; this app supplies local chat/session context and a read-only semantic
perspective of the Chrome tab the agent is using.

Start the active OpenCode TUI on a stable loopback server, then run this demo in
local mode:

```bash
opencode --port 4096

OPENCODE_OBSERVER_ENABLED=1 \
OPENCODE_SERVER_URL=http://127.0.0.1:4096 \
UNCHAINED_MODE=local \
npm run dev
```

The observer consumes OpenCode's local event, session, and message APIs. It does
not forward OpenCode credentials, raw tool output, reasoning, or mirrored DOM to
the browser UI. Selecting a session through `POST /api/opencode/selection`
attaches the current local Chrome tab. Completed Unchained browser tools trigger
a debounced mirror resynchronization.

Observer mode is enforced read-only by `POST /api/action` and the sandbox
renderer. Selecting a headed Chrome profile still uses the dedicated
`UNCHAINED_PROFILE_PORT`; the observer pins that source tab and reattaches after
launch.

## Quick Start

```bash
cd ~/Projects/unchained-mirror-demo
npm install
cp .env.example .env
npm run dev
```

Open:

```text
http://127.0.0.1:8787
```

Port `8787` is the stable cockpit entry point. `npm run dev` redirects it to
Vite on `5173`; `npm start` builds the frontend and serves it directly from the
local backend. In OpenCode observer mode, a new viewer automatically attaches
to the most recently updated local OpenCode session.

In local mode, the source control offers either a headed `Default` / `Profile N`
identity or an isolated headless sandbox. Confirming either handoff stops the
current mirror, launches Chrome through `unchained` on the dedicated
`UNCHAINED_PROFILE_PORT` (default `9333`), and pins the newly created source tab
for subsequent runs. Keeping that port separate from the default viewer/source
port (`9222`) prevents a source handoff from closing the UI that requested it.
Profile names come from Chrome's local profile registry; arbitrary filesystem
paths are never accepted from the browser UI.

By default, `.env.example` uses `UNCHAINED_MODE=mock`, which shows the UI without
controlling a real browser.

## Local Chrome Demo

The most direct demo path uses the installed `unchained` CLI to drive local
Chrome over CDP. For sites that challenge headless browsers, use a headed
Chrome window backed by an existing profile:

```bash
npm run browser:headed -- --profile "Default" about:blank
```

`--use-profile` gives the source browser that profile's cookies and login state.
Use a dedicated profile whose authenticated pages you are comfortable exposing
to this local demo. A headed profile removes the explicit `HeadlessChrome`
signal, but it does not guarantee that a site will allow automated navigation,
and the demo does not automate bot challenges.

If an Unchained-managed Chrome is already running and you intend to replace it,
`unchained kill` closes that source browser before launching the headed profile.

For the isolated headless workflow instead:

```bash
npm run browser:headless
```

After either launch mode, select a dedicated source tab and run the demo:

```bash
unchained --json tabs
UNCHAINED_MODE=local UNCHAINED_TAB_ID=<tab_id> npm run dev
```

Optional smoke check against the running backend:

```bash
npm run smoke
```

Request trip in `local` mode:

```text
React demo page
  -> GET /api/session for an ephemeral control token
  -> POST /api/run
  -> local Node backend on :8787
  -> local `unchained` CLI
  -> local Chrome CDP on localhost:9222
  -> Chrome fetches the target directly
  -> backend installs a bounded source serializer and observer
  -> large evaluation results are read in bounded CDP chunks
  -> backend emits mirror.snapshot then mirror.patch events
  -> isolated renderer loads original DOM/CSS without source scripts
  -> safe interactions route back through POST /api/action
```

The backend accepts browser requests only from `MIRROR_ALLOWED_ORIGINS`
(defaults to the local Vite origins), requires the ephemeral token for browser
control and WebSocket access, binds authenticated page data to the initiating
viewer socket, and permits only one source-tab navigation at a time.

Headed-profile and headless-source switching are available only in `local` mode
and require the same ephemeral control token as navigation. A source switch is
serialized against active runs and replaces only the Chrome process on the
dedicated profile port.

Existing input values are redacted from snapshots. Password, OTP, payment,
hidden, and file controls cannot be operated through the mirror. Button and
form-like actions require confirmation in the viewer.

## Using Real Unchained Browser Control

Edit `.env`:

```bash
UNCHAINED_MODE=local
UNCHAINED_TAB_ID=<dedicated_source_tab_id>

# Or use remote adapters instead:
# UNCHAINED_MODE=mcp
UNCHAINED_MCP_URL=https://api.unchainedsky.com/mcp
UNCHAINED_API_URL=https://api.unchainedsky.com
UNCHAINED_API_KEY=uc_live_...

# Optional routing hints if you need a specific bridge/profile/session.
UNCHAINED_SESSION_ID=
UNCHAINED_BRIDGE_AGENT_ID=
```

Requirements for remote adapters:

1. A valid Unchained API key.
2. A connected Unchained bridge/agent with a reachable Chrome/CDP session.
3. A tab/profile you are comfortable using for the demo.

For `mcp`, the backend connects only from Node to the MCP endpoint and calls:

```text
cdp_navigate
js_eval
cdp_screenshot
```

The key is never sent to the browser frontend.

### Alternate Direct HTTP Mode

For adapter comparison, `UNCHAINED_MODE=webcmd` calls Unchained's direct
`/web/cmd` browser-control boundary. This is not the primary MCP demo path.

### Infra Verification

The backend exposes `GET /api/opencode/infra-verify` (requires the mirror
control token) that checks every integration surface an infra installer or
provider-specific setup route needs:

| Check | What it verifies |
|---|---|
| `observerEnabled` | `OPENCODE_OBSERVER_ENABLED` is on |
| `localAdapter` | `UNCHAINED_MODE=local` so mirror DOM stays on-machine |
| `openCodeConnection` | SSE event stream is connected to the active TUI |
| `openCodeHealth` | OpenCode `/global/health` returns `healthy` |
| `openCodeSessions` | At least one session exists in the configured directory |
| `sourceBrowser` | Local Chrome is reachable via `unchained` CLI |
| `tabPinned` | Auto tab resolved to a concrete page tab |
| `mcpNames` | At least one UnchainedSky MCP name is configured |

Returns `200` when all checks pass, `422` with per-check details when any fail.
This endpoint is what `unchainsky.com/local?provider=opencode-cli` or a future
infra installer should call after agent install to confirm the local stack is
ready before deep-linking into the cockpit.

```bash
# Example verification against a running backend
curl -s -H "X-Mirror-Token: <token>" http://127.0.0.1:8787/api/opencode/infra-verify | python3 -m json.tool
```

### Infra Integration Surface

| Endpoint | Method | Purpose |
|---|---|---|
| `/health` | GET | Backend mode, source status, OpenCode connection |
| `/api/session` | GET | Ephemeral viewer credential |
| `/api/opencode/status` | GET | OpenCode health, event state, selected session |
| `/api/opencode/sessions` | GET | Loadable OpenCode sessions |
| `/api/opencode/sessions/:id/messages` | GET | Session transcript (text + tool parts) |
| `/api/opencode/selection` | POST | Select/deselect OpenCode session for observer |
| `/api/opencode/prompt` | POST | Send prompt to selected OpenCode session |
| `/api/opencode/infra-verify` | GET | Full integration readiness check |
| `/api/browser/profiles` | GET | Local Chrome profile list |
| `/api/browser/profile` | POST | Launch headed Chrome with profile |
| `/api/browser/headless` | POST | Launch isolated headless Chrome |
| `/ws` | WebSocket | Mirror events, patches, OpenCode notifications |

## Event Protocol

The backend emits WebSocket events on `ws://127.0.0.1:8787/ws`:

```ts
session.start
agent.step
source.probe
browser.url
page.state
mirror.snapshot
mirror.patch
mirror.action
browser.snapshot
agent.done
agent.error
opencode.connection
opencode.selection
opencode.activity
opencode.tool
```

The primary visual event is `mirror.snapshot`, which includes:

- sanitized post-JS head and body HTML
- absolute stylesheet, image, font, and media references
- stable source node IDs
- viewport and scroll state
- fidelity and sensitive-field omission counts
- raw transport byte telemetry

`mirror.patch` sends only changed attributes, text, subtrees, control state, or
scroll positions. The renderer derives headings, landmarks, links, forms, and
controls locally, avoiding a second transport copy of the page body.

Large source snapshots and patches are staged in source Chrome and read through
bounded evaluation chunks. This keeps individual CDP WebSocket frames below the
local CLI limit without lowering the mirror's document-size budget.

## Repo Layout

```text
src/server/
  index.ts            # HTTP + WebSocket backend
  localClient.ts      # local unchained CLI adapter for Chrome CDP
  mcpClient.ts        # MCP adapter using Unchained MCP tools
  unchainedClient.ts  # alternate /web/cmd adapter
  mockClient.ts       # UI-only fallback adapter
  mirrorCapture.ts    # sanitized DOM snapshot, observer, patches, actions
  pageExtract.ts      # generic URL normalization + compact semantic fallback
  smoke.ts            # backend smoke test against a running demo server
  unbrowserClient.ts  # cheap public-page preflight and routing signals
  openCodeClient.ts   # local OpenCode HTTP/SSE session adapter
  openCodeClient.test.ts  # OpenCode normalization and tool classification tests
  infraVerify.test.ts     # infra-facing integration verification tests
  types.ts            # shared backend event/page types

src/web/
  main.tsx            # React app
  MirrorFrame.tsx     # parent bridge for isolated renderer
  renderer.html       # opaque sandbox renderer entry
  renderer.ts         # sanitizer, patch applier, semantics, interactions
  openCodeApi.ts      # client API wrappers for OpenCode observer endpoints
  styles.css          # technical-manuscript cockpit design
  types.ts            # frontend event/page types
```

## Commands

```bash
npm run dev       # backend :8787 + Vite :5173
npm run server    # backend only
npm run browser:headed -- --profile "Default" about:blank
npm run browser:headless
npm run build     # TypeScript check + Vite production build
npm run test      # OpenCode normalization and infra verification tests
npm run smoke     # verify a live local Chrome run end-to-end
```

For a large-page transport check without requiring the target to expose a plain
text input:

```bash
MIRROR_SMOKE_TOPIC=https://www.reddit.com/ MIRROR_SMOKE_SKIP_INTERACTION=1 npm run smoke
```

## Notes

- `local` mode is the fastest one-machine demo path: it calls the installed
  `unchained` CLI, which talks to local Chrome CDP.
- The UI exposes source provenance and raw `page.state` JSON so it is clear
  that sanitized DOM state, not pixels, is being mirrored.
- Unbrowser provides a cookie-free public-page preflight. Authenticated state
  always comes from source Chrome; cookies are never copied to Unbrowser.
- A headed existing profile can reduce obvious headless-browser signals, but it
  is not a bot-detection bypass and does not guarantee access to protected sites.
- In `local` mode, prefer a dedicated `UNCHAINED_TAB_ID`; `auto` can navigate
  the visible demo tab.
- `mcp` mode remains supported for the remote MCP path.
- `webcmd` mode is intentionally thin and kept only as an alternate adapter.
- `mock` mode is intentionally labeled and should not be presented as real
  browser mirroring.
- DOM/CSS sites and many post-rendered SPAs are supported. Canvas, WebGL,
  video frames, closed shadow roots, and cross-origin iframe contents remain
  explicit fidelity gaps; optional screenshot fallback is disabled by default.
- Constructed `adoptedStyleSheets` inside shadow roots are now captured when
  accessible and applied in the renderer. Some may be omitted by CSSOM access
  restrictions or the stylesheet capture budget. Protected stylesheet/image
  URLs can also fail when the isolated renderer cannot reuse source-browser
  cookies or referrer context.
- Canvas, video, object and embed elements are replaced with labeled dimension
  placeholders in the mirror since they require runtime JS or media streams.
- Capture preserves source DOM order while reserving part of the byte budget
  for viewport-visible branches, including fixed portals and their ancestors.
