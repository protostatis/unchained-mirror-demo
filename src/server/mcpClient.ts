import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { config } from './env.js';
import type { BrowserController, PageState, SourceStatus } from './types.js';
import { parseToolText, PAGE_STATE_EXPRESSION } from './pageExtract.js';

type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType?: string }
  | Record<string, unknown>;

type McpToolResult = {
  content?: McpContent[];
  isError?: boolean;
};

function toolText(result: unknown): string {
  const maybe = result as McpToolResult;
  if (maybe?.isError) {
    throw new Error(parseToolText(result));
  }
  const firstText = maybe?.content?.find((item): item is { type: 'text'; text: string } => (
    item.type === 'text' && typeof (item as { text?: unknown }).text === 'string'
  ));
  if (firstText) return firstText.text;
  return parseToolText(result);
}

function toolImage(result: unknown): { mime: string; data: string } {
  const maybe = result as McpToolResult;
  const firstImage = maybe?.content?.find((item): item is { type: 'image'; data: string; mimeType?: string } => (
    item.type === 'image' && typeof (item as { data?: unknown }).data === 'string'
  ));
  if (!firstImage) throw new Error('MCP screenshot did not return image content');
  return { mime: firstImage.mimeType || 'image/png', data: firstImage.data };
}

export class UnchainedMcpClient implements BrowserController {
  readonly mode = 'mcp' as const;
  private client: Client | null = null;

  provenance() {
    return {
      driver: 'unchained-mcp' as const,
      transport: config.mcpUrl,
      browser: 'remote Chrome CDP via Unchained MCP',
      source: 'remote-mcp-browser',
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

  private async getClient(): Promise<Client> {
    if (this.client) return this.client;
    if (!config.apiKey) {
      throw new Error('UNCHAINED_API_KEY is required when UNCHAINED_MODE=mcp');
    }
    const client = new Client({ name: 'unchained-mirror-demo', version: '0.1.0' });
    const transport = new StreamableHTTPClientTransport(new URL(config.mcpUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${config.apiKey}`
        }
      }
    });
    await client.connect(transport);
    this.client = client;
    return client;
  }

  private async callTool(name: string, args: Record<string, unknown>) {
    const client = await this.getClient();
    const result = await client.callTool({ name, arguments: args });
    return result;
  }

  private toolArgs(extra: Record<string, unknown> = {}) {
    const args: Record<string, unknown> = { tab_id: config.tabId || 'auto', ...extra };
    if (config.bridgeAgentId) args.agent_id = config.bridgeAgentId;
    return args;
  }

  async navigate(url: string): Promise<string> {
    const result = await this.callTool('cdp_navigate', this.toolArgs({ url }));
    return toolText(result);
  }

  async evaluate(expression: string): Promise<string> {
    return toolText(await this.callTool('js_eval', this.toolArgs({ expression })));
  }

  async extractPageState(): Promise<PageState> {
    const result = await this.callTool('js_eval', this.toolArgs({ expression: PAGE_STATE_EXPRESSION }));
    const raw = toolText(result);
    try {
      const parsed = JSON.parse(raw) as PageState;
      return { ...parsed, source: 'unchained-mcp' };
    } catch (err) {
      throw new Error(`Failed to parse semantic state from MCP js_eval result: ${(err as Error).message}. Raw: ${raw.slice(0, 300)}`);
    }
  }

  async screenshot(): Promise<{ mime: string; data: string }> {
    const result = await this.callTool('cdp_screenshot', this.toolArgs());
    return toolImage(result);
  }
}
