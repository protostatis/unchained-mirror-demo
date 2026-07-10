import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import { config } from './env.js';
import type { BrowserController, BrowserHeadlessLaunch, BrowserProfile, BrowserProfileLaunch, PageState, SourceStatus } from './types.js';
import { PAGE_STATE_EXPRESSION } from './pageExtract.js';

const execFileAsync = promisify(execFile);

type ExecFailure = Error & { code?: string | number; killed?: boolean; stderr?: string };

function cliError(command: string, error: unknown) {
  const failure = error as ExecFailure;
  const detail = typeof failure?.stderr === 'string'
    ? failure.stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1)?.slice(0, 500)
    : '';
  if (failure?.killed) return new Error(`unchained ${command} timed out`);
  if (detail) return new Error(`unchained ${command} failed: ${detail}`);
  return new Error(`unchained ${command} failed${failure?.code !== undefined ? ` with exit code ${failure.code}` : ''}`);
}

function parseStdout(stdout: string): unknown {
  const text = stdout.trim();
  if (!text) return '';
  return JSON.parse(text);
}

function stringifyForStep(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

type CliStatus = {
  Browser?: string;
  'Protocol-Version'?: string;
  'User-Agent'?: string;
  webSocketDebuggerUrl?: string;
};

type CliTab = {
  id: string;
  title?: string;
  url?: string;
  type?: string;
};

type ChromeLocalState = {
  profile?: {
    info_cache?: Record<string, { name?: unknown }>;
  };
};

function chromeUserDataDir() {
  if (config.chromeUserDataDir) return path.resolve(config.chromeUserDataDir);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || os.homedir(), 'Google', 'Chrome', 'User Data');
  return path.join(os.homedir(), '.config', 'google-chrome');
}

function profileSort(left: string, right: string) {
  if (left === 'Default') return -1;
  if (right === 'Default') return 1;
  return left.localeCompare(right, undefined, { numeric: true });
}

export class LocalUnchainedClient implements BrowserController {
  readonly mode = 'local' as const;
  private selectedTabId = config.tabId || 'auto';
  private selectedPort = config.localChromePort;
  private selectedProfileId: string | undefined;

  private async unchained(args: string[]): Promise<unknown> {
    const baseArgs = ['--port', String(this.selectedPort), '--tab', this.selectedTabId, '--json', ...args];
    try {
      const { stdout } = await execFileAsync('unchained', baseArgs, {
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024
      });
      return parseStdout(stdout);
    } catch (error) {
      throw cliError(args[0] || 'command', error);
    }
  }

  provenance() {
    return {
      driver: 'unchained-cli' as const,
      transport: `Chrome CDP localhost:${this.selectedPort} via local unchained CLI`,
      browser: 'local Chrome CDP',
      source: 'local-chrome',
      tabId: this.selectedTabId
    };
  }

  private async unchainedUntargeted(args: string[], port = this.selectedPort): Promise<unknown> {
    try {
      const { stdout } = await execFileAsync('unchained', ['--port', String(port), '--json', ...args], {
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024
      });
      return parseStdout(stdout);
    } catch (error) {
      throw cliError(args[0] || 'command', error);
    }
  }

  async sourceStatus(): Promise<SourceStatus> {
    try {
      const status = await this.unchainedUntargeted(['status']) as CliStatus;
      const tabs = await this.unchainedUntargeted(['tabs']) as CliTab[];
      const selectedTab = this.selectedTabId === 'auto'
        ? tabs.find((tab) => tab.type === 'page') || tabs[0]
        : tabs.find((tab) => tab.id === this.selectedTabId);
      const headless = Boolean(status['User-Agent']?.includes('HeadlessChrome'));
      return {
        mode: this.mode,
        ...this.provenance(),
        headless,
        connected: true,
        tabId: selectedTab?.id || this.selectedTabId,
        title: selectedTab?.title,
        url: selectedTab?.url,
        userAgent: status['User-Agent'],
        profileId: this.selectedProfileId,
        warning: this.selectedTabId === 'auto' ? 'UNCHAINED_TAB_ID=auto can reuse the visible demo tab. Prefer a dedicated source tab.' : undefined
      };
    } catch (err) {
      return {
        mode: this.mode,
        ...this.provenance(),
        headless: null,
        connected: false,
        tabId: this.selectedTabId,
        profileId: this.selectedProfileId,
        error: (err as Error).message
      };
    }
  }

  async pinCurrentTab(): Promise<SourceStatus> {
    if (this.selectedTabId === 'auto') {
      const tabs = await this.unchainedUntargeted(['tabs']) as CliTab[];
      const selectedTab = tabs.find((tab) => tab.type === 'page') || tabs[0];
      if (!selectedTab?.id) throw new Error('Local Chrome has no controllable page tab');
      this.selectedTabId = selectedTab.id;
    }
    return this.sourceStatus();
  }

  async listProfiles(): Promise<BrowserProfile[]> {
    const userDataDir = chromeUserDataDir();
    const [entries, localStateText] = await Promise.all([
      fs.readdir(userDataDir, { withFileTypes: true }),
      fs.readFile(path.join(userDataDir, 'Local State'), 'utf8').catch(() => '{}')
    ]);
    let localState: ChromeLocalState = {};
    try {
      localState = JSON.parse(localStateText) as ChromeLocalState;
    } catch {
      // Directory names remain usable when Chrome's display-name cache is unavailable.
    }
    const infoCache = localState.profile?.info_cache || {};
    return entries
      .filter((entry) => entry.isDirectory() && (entry.name === 'Default' || /^Profile \d+$/.test(entry.name)))
      .map((entry) => {
        const cachedName = infoCache[entry.name]?.name;
        const name = typeof cachedName === 'string'
          ? cachedName.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80)
          : '';
        return {
          id: entry.name,
          name: name || (entry.name === 'Default' ? 'Default' : entry.name),
          isDefault: entry.name === 'Default'
        };
      })
      .sort((left, right) => profileSort(left.id, right.id));
  }

  private async launchDedicated(args: string[], missingTabMessage: string, profileId?: string): Promise<SourceStatus> {
    if (config.profileChromePort === config.localChromePort) {
      throw new Error('UNCHAINED_PROFILE_PORT must differ from the viewer/source Chrome port');
    }
    const profilePort = config.profileChromePort;
    let browserRunning = false;
    try {
      await this.unchainedUntargeted(['status'], profilePort);
      browserRunning = true;
    } catch {
      // No dedicated source browser is currently running on this port.
    }
    if (browserRunning) await this.unchainedUntargeted(['kill'], profilePort);
    await this.unchainedUntargeted(['launch', ...args, 'about:blank'], profilePort);
    const tabs = await this.unchainedUntargeted(['tabs'], profilePort) as CliTab[];
    const selectedTab = tabs.find((tab) => tab.type === 'page') || tabs[0];
    if (!selectedTab?.id) throw new Error(missingTabMessage);

    this.selectedPort = profilePort;
    this.selectedTabId = selectedTab.id;
    this.selectedProfileId = profileId;
    return this.sourceStatus();
  }

  async launchProfile(profileId: string): Promise<BrowserProfileLaunch> {
    const profiles = await this.listProfiles();
    const profile = profiles.find((candidate) => candidate.id === profileId);
    if (!profile) throw new Error('Chrome profile is not available');

    const source = await this.launchDedicated(
      ['--use-profile', '--profile', profile.id],
      'Headed Chrome launched without a controllable page tab',
      profile.id
    );
    return { profile, source };
  }

  async launchHeadless(): Promise<BrowserHeadlessLaunch> {
    const source = await this.launchDedicated(
      ['--headless'],
      'Headless Chrome launched without a controllable page tab'
    );
    return { source };
  }

  async navigate(url: string): Promise<string> {
    const result = await this.unchained(['navigate', url]);
    return stringifyForStep(result);
  }

  async evaluate(expression: string): Promise<string> {
    const result = await this.unchained(['js', expression]);
    return typeof result === 'string' ? result : JSON.stringify(result);
  }

  async extractPageState(): Promise<PageState> {
    const result = await this.unchained(['js', PAGE_STATE_EXPRESSION]);
    const parsed = typeof result === 'string' ? JSON.parse(result) as PageState : result as PageState;
    return { ...parsed, source: 'unchained-local' };
  }
}
