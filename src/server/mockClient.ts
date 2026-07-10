import type { BrowserController, PageState, SourceStatus } from './types.js';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class MockBrowserClient implements BrowserController {
  readonly mode = 'mock' as const;
  private currentUrl = 'https://www.engadget.com/';

  provenance() {
    return {
      driver: 'mock' as const,
      transport: 'in-process mock events',
      browser: 'none',
      source: 'mock'
    };
  }

  async sourceStatus(): Promise<SourceStatus> {
    return {
      mode: this.mode,
      ...this.provenance(),
      tabId: 'mock',
      headless: null,
      connected: true,
      title: 'Mock semantic state',
      url: this.currentUrl,
      warning: 'Mock mode does not control a real browser.'
    };
  }

  async navigate(url: string): Promise<string> {
    await delay(550);
    this.currentUrl = url;
    return `Mock navigation complete: ${url}`;
  }

  async evaluate(): Promise<string> {
    throw new Error('Mock mode does not provide a source DOM mirror');
  }

  async extractPageState(): Promise<PageState> {
    await delay(800);
    const hostname = new URL(this.currentUrl).hostname;
    return {
      url: this.currentUrl,
      title: `Mock preview - ${hostname}`,
      heading: 'A semantic mirror, in rehearsal',
      description: 'Deterministic mock state for developing the mirror cockpit without a connected browser.',
      lead: [
        'This preview is generated locally. It demonstrates the event timeline and semantic inspector, but it is not content fetched from the destination.',
        'Connect local or remote Chrome to transport a sanitized post-JavaScript document and live mutation patches from the real page.'
      ],
      sections: [
        {
          id: 'source',
          title: 'Source browser',
          paragraphs: [
            'Real mode drives Chrome through Unchained and keeps browser cookies, JavaScript execution, and navigation state in the source process.',
            'A headed Chrome profile can provide an ordinary signed-in browsing context while the viewer remains isolated.'
          ]
        },
        {
          id: 'transport',
          title: 'Semantic transport',
          paragraphs: [
            'The initial document is sanitized, assigned stable node identifiers, and sent as compressed HTML and CSS references rather than a pixel stream.',
            'Subsequent source changes arrive as bounded mutation patches.'
          ]
        },
        {
          id: 'renderer',
          title: 'Isolated renderer',
          paragraphs: [
            'The viewer reconstructs the page in an opaque sandbox where source scripts cannot execute. Safe interactions route back to source Chrome.'
          ]
        }
      ],
      links: [
        { text: 'Requested destination', href: this.currentUrl }
      ],
      infobox: [
        { label: 'Mode', value: 'Mock / UI development only' },
        { label: 'Destination', value: hostname },
        { label: 'Pixels streamed', value: 'None' }
      ],
      extractedAt: new Date().toISOString(),
      source: 'mock'
    };
  }
}
