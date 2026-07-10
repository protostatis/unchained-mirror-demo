import { config } from './env.js';
import type { BrowserController, PageState, SourceStatus } from './types.js';
import { parseToolText, PAGE_STATE_EXPRESSION } from './pageExtract.js';

type WebCmdResponse = {
  type?: string;
  data?: unknown;
  error?: string;
};

export class UnchainedWebCmdClient implements BrowserController {
  readonly mode = 'webcmd' as const;

  provenance() {
    return {
      driver: 'unchained-webcmd' as const,
      transport: `${config.apiUrl}/web/cmd`,
      browser: 'remote Chrome CDP via Unchained /web/cmd',
      source: 'remote-webcmd-browser',
      tabId: config.tabId || 'auto'
    };
  }

  async sourceStatus(): Promise<SourceStatus> {
    return {
      mode: this.mode,
      ...this.provenance(),
      headless: null,
      connected: true,
      tabId: config.tabId || 'auto'
    };
  }

  private async cmd(action: string, extra: Record<string, unknown> = {}): Promise<WebCmdResponse> {
    if (!config.apiKey) {
      throw new Error('UNCHAINED_API_KEY is required when UNCHAINED_MODE=webcmd');
    }
    const body: Record<string, unknown> = {
      action,
      tab_id: config.tabId || 'auto',
      ...extra
    };
    if (config.sessionId) body.session_id = config.sessionId;
    if (config.bridgeAgentId) body.bridge_agent_id = config.bridgeAgentId;

    const response = await fetch(`${config.apiUrl}/web/cmd`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify(body)
    });

    let data: WebCmdResponse;
    try {
      data = (await response.json()) as WebCmdResponse;
    } catch (_err) {
      throw new Error(`Unchained /web/cmd returned non-JSON HTTP ${response.status}`);
    }
    if (!response.ok || data.error) {
      throw new Error(data.error || `Unchained /web/cmd HTTP ${response.status}`);
    }
    return data;
  }

  async navigate(url: string): Promise<string> {
    const result = await this.cmd('navigate', { url });
    return parseToolText(result);
  }

  async evaluate(expression: string): Promise<string> {
    return parseToolText(await this.cmd('js', { expression }));
  }

  async extractPageState(): Promise<PageState> {
    const result = await this.cmd('js', { expression: PAGE_STATE_EXPRESSION });
    const raw = parseToolText(result);
    try {
      const parsed = JSON.parse(raw) as PageState;
      return { ...parsed, source: 'unchained-webcmd' };
    } catch (err) {
      throw new Error(`Failed to parse semantic state from Unchained js result: ${(err as Error).message}. Raw: ${raw.slice(0, 300)}`);
    }
  }

  async screenshot(): Promise<{ mime: string; data: string }> {
    const result = await this.cmd('screenshot');
    return { mime: 'image/png', data: parseToolText(result) };
  }
}
