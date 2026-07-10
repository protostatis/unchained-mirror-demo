# AGENTS.md

Guidance for coding agents working in this demo repo.

## Purpose

This repository is a standalone UX experiment for **Unchained semantic browser
mirroring**. A real browser is controlled by Unchained/CDP via the existing
`/web/cmd` browser-control boundary, while this app streams semantic state to a
web UI and re-renders that state instead of showing raw browser pixels.

## Non-Negotiables

- Do **not** use Playwright, Puppeteer, Selenium, or another browser automation
  stack. Browser control must go through Unchained's in-house browser-control
  surface.
- Keep Unchained API keys server-side only. Never expose them to frontend code.
- Treat `mock` mode as a UI-development fallback only; label it clearly in UI
  and docs.
- Keep the demo small and understandable. It is a product/UX prototype, not a
  production browser runtime.

## Architecture

```text
Vite/React frontend
  -> POST /api/run
  -> WebSocket /ws
Node backend
  -> Unchained /web/cmd adapter
  -> real CDP Chrome through connected Unchained bridge/agent
```

Primary adapter mode:

- `UNCHAINED_MODE=mcp` connects to `UNCHAINED_MCP_URL` and calls MCP tools such
  as `cdp_navigate`, `js_eval`, and `cdp_screenshot`.

Alternate adapter mode:

- `UNCHAINED_MODE=webcmd` posts to `${UNCHAINED_API_URL}/web/cmd` with
  `Authorization: Bearer ${UNCHAINED_API_KEY}`.

Fallback adapter mode:

- `UNCHAINED_MODE=mock` emits deterministic Wikipedia-like events for frontend
  work when no Unchained bridge is connected.

## Commands

```bash
npm install
npm run dev       # backend on :8787, Vite on :5173
npm run build     # TypeScript check + Vite build
npm run server    # backend only
```

## Environment

Copy `.env.example` to `.env` and configure:

```bash
UNCHAINED_MODE=webcmd
UNCHAINED_MCP_URL=https://api.unchainedsky.com/mcp
UNCHAINED_API_URL=https://api.unchainedsky.com
UNCHAINED_API_KEY=uc_live_...
UNCHAINED_TAB_ID=auto
UNCHAINED_BRIDGE_AGENT_ID=
UNCHAINED_SESSION_ID=
```

## Design Direction

The UI should feel like a **technical manuscript cockpit**:

- dark operational shell
- warm paper semantic page surface
- monospace timeline/inspector
- no fake browser chrome beyond URL/title context
- emphasize semantic state, agent steps, and source-of-truth provenance
