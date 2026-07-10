import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { StringDecoder } from 'node:string_decoder';

export type UnbrowserProbe = {
  available: boolean;
  url: string;
  status?: number;
  title?: string;
  challenge?: unknown;
  browserRoute?: unknown;
  likelyJsFilled?: boolean;
  jsonScripts?: number;
  toolRecommendations?: string[];
  elapsedMs?: number;
  error?: string;
};

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 512 * 1024;
const MAX_ERROR_DETAIL_CHARS = 4_096;

type JsonObject = Record<string, unknown>;

type PendingCall = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

function validatedUnbrowserPath(candidate: string | undefined): string {
  const requestedPath = candidate?.trim();
  if (!requestedPath) return '';

  try {
    const realPath = fs.realpathSync(requestedPath);
    if (path.basename(realPath) !== 'unbrowser') return '';
    if (!fs.statSync(realPath).isFile()) return '';
    fs.accessSync(realPath, fs.constants.X_OK);
    return realPath;
  } catch {
    return '';
  }
}

export function resolveUnbrowserPath(): string {
  const candidates = [
    process.env.UNBROWSER_PATH,
    path.resolve(process.cwd(), '../unchained_browser/target/release/unbrowser'),
    path.resolve(process.cwd(), '../unchained_browser/python/unbrowser/_bin/unbrowser')
  ];

  for (const candidate of candidates) {
    const executable = validatedUnbrowserPath(candidate);
    if (executable) return executable;
  }

  return 'unbrowser';
}

function commandTimeoutMs(): number {
  const parsed = Number.parseInt(process.env.UNBROWSER_PROBE_TIMEOUT_MS || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
}

function asObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : undefined;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function rpcError(method: string, value: unknown): Error {
  const message = asObject(value)?.message;
  const detail = typeof message === 'string' ? message : errorMessage(value);
  return new Error(`unbrowser ${method} failed: ${detail}`);
}

function navigationProbe(requestedUrl: string, value: unknown): UnbrowserProbe {
  const result = asObject(value);
  if (!result) {
    return {
      available: true,
      url: requestedUrl,
      error: 'unbrowser navigate returned a non-object result'
    };
  }

  const blockmap = asObject(result.blockmap);
  const density = asObject(blockmap?.density);
  const probe: UnbrowserProbe = {
    available: true,
    url: typeof result.url === 'string' && result.url ? result.url : requestedUrl
  };

  if (typeof result.status === 'number' && Number.isFinite(result.status)) {
    probe.status = result.status;
  }
  if (typeof blockmap?.title === 'string') probe.title = blockmap.title;
  if (Object.prototype.hasOwnProperty.call(result, 'challenge')) {
    probe.challenge = result.challenge;
  }
  if (Object.prototype.hasOwnProperty.call(result, 'browser_route')) {
    probe.browserRoute = result.browser_route;
  }
  if (typeof density?.likely_js_filled === 'boolean') {
    probe.likelyJsFilled = density.likely_js_filled;
  }
  if (typeof density?.json_scripts === 'number' && Number.isFinite(density.json_scripts)) {
    probe.jsonScripts = density.json_scripts;
  }
  if (Array.isArray(result.tool_recommendations)) {
    probe.toolRecommendations = result.tool_recommendations.filter(
      (item): item is string => typeof item === 'string'
    );
  }

  return probe;
}

export async function probeWithUnbrowser(url: string): Promise<UnbrowserProbe> {
  const startedAt = Date.now();
  const executable = resolveUnbrowserPath();
  const timeoutMs = commandTimeoutMs();

  return new Promise<UnbrowserProbe>((resolve) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({
        available: false,
        url,
        elapsedMs: Date.now() - startedAt,
        error: `Unable to launch unbrowser (${executable}): ${errorMessage(error)}`
      });
      return;
    }

    const pending = new Map<number, PendingCall>();
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    let nextId = 1;
    let launched = false;
    let closed = false;
    let settled = false;
    let stdoutEnded = false;
    let stderrEnded = false;
    let stdoutBuffer = '';
    let stderr = '';
    let outputBytes = 0;

    const processAvailable = () => launched || typeof child.pid === 'number';

    const terminate = () => {
      try {
        child.stdin.end();
      } catch {
        // The process may already have closed its input.
      }
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill();
        } catch {
          // There is nothing else to clean up if the process disappeared.
        }
      }
    };

    const settle = (probe: UnbrowserProbe, pendingError?: Error) => {
      if (settled) return;
      settled = true;
      for (const call of pending.values()) {
        clearTimeout(call.timer);
        call.reject(pendingError || new Error('unbrowser process stopped'));
      }
      pending.clear();
      terminate();
      resolve({ ...probe, elapsedMs: Date.now() - startedAt });
    };

    const withStderr = (error: Error): Error => {
      const detail = stderr.trim().slice(-MAX_ERROR_DETAIL_CHARS);
      return detail && !error.message.includes(detail)
        ? new Error(`${error.message}: ${detail}`)
        : error;
    };

    const fail = (error: Error, available = processAvailable()) => {
      const detailedError = withStderr(error);
      settle({ available, url, error: detailedError.message }, detailedError);
    };

    const accountForOutput = (chunk: Buffer): boolean => {
      outputBytes += chunk.length;
      if (outputBytes <= MAX_OUTPUT_BYTES) return true;
      fail(new Error(`unbrowser output exceeded ${MAX_OUTPUT_BYTES} bytes`), true);
      return false;
    };

    const handleLine = (rawLine: string) => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (!line.trim()) return;

      let message: JsonObject | undefined;
      try {
        message = asObject(JSON.parse(line));
      } catch {
        return;
      }
      if (!message) return;

      const id = typeof message.id === 'number' ? message.id : Number(message.id);
      if (!Number.isFinite(id)) return;
      const call = pending.get(id);
      if (!call) return;

      clearTimeout(call.timer);
      pending.delete(id);
      if (message.error !== undefined && message.error !== null) {
        call.reject(rpcError(call.method, message.error));
      } else {
        call.resolve(message.result);
      }
    };

    const drainStdout = (final = false) => {
      let newline = stdoutBuffer.indexOf('\n');
      while (newline !== -1) {
        handleLine(stdoutBuffer.slice(0, newline));
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        newline = stdoutBuffer.indexOf('\n');
      }
      if (final && stdoutBuffer.trim()) {
        handleLine(stdoutBuffer);
        stdoutBuffer = '';
      }
    };

    const endStdout = () => {
      if (stdoutEnded) return;
      stdoutEnded = true;
      stdoutBuffer += stdoutDecoder.end();
      drainStdout(true);
    };

    const endStderr = () => {
      if (stderrEnded) return;
      stderrEnded = true;
      stderr += stderrDecoder.end();
    };

    const call = (method: string, params: JsonObject = {}): Promise<unknown> => (
      new Promise((resolveCall, rejectCall) => {
        if (settled || closed) {
          rejectCall(new Error(`unbrowser closed before ${method}`));
          return;
        }

        const id = nextId;
        nextId += 1;
        const timer = setTimeout(() => {
          fail(new Error(`unbrowser ${method} timed out after ${timeoutMs}ms`), true);
        }, timeoutMs);
        pending.set(id, { method, resolve: resolveCall, reject: rejectCall, timer });

        const request = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
        child.stdin.write(request, 'utf8', (error) => {
          if (error && !settled) {
            fail(new Error(`unbrowser ${method} write failed: ${error.message}`));
          }
        });
      })
    );

    child.stdout.on('data', (rawChunk: Buffer) => {
      if (settled) return;
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      if (!accountForOutput(chunk)) return;
      stdoutBuffer += stdoutDecoder.write(chunk);
      drainStdout();
    });
    child.stdout.once('end', endStdout);
    child.stdout.once('error', (error) => {
      if (!settled) fail(new Error(`unbrowser stdout failed: ${error.message}`), true);
    });

    child.stderr.on('data', (rawChunk: Buffer) => {
      if (settled) return;
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      if (!accountForOutput(chunk)) return;
      stderr += stderrDecoder.write(chunk);
    });
    child.stderr.once('end', endStderr);
    child.stderr.once('error', (error) => {
      if (!settled) fail(new Error(`unbrowser stderr failed: ${error.message}`), true);
    });

    child.stdin.once('error', (error) => {
      if (!settled) fail(new Error(`unbrowser stdin failed: ${error.message}`));
    });

    child.once('error', (error) => {
      if (settled) return;
      const prefix = processAvailable() ? 'unbrowser process failed' : `Unable to launch unbrowser (${executable})`;
      fail(new Error(`${prefix}: ${error.message}`), processAvailable());
    });

    child.once('close', (code, signal) => {
      closed = true;
      endStdout();
      endStderr();
      queueMicrotask(() => {
        if (settled) return;
        const exit = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`;
        fail(new Error(`unbrowser exited with ${exit}`), true);
      });
    });

    child.once('spawn', () => {
      launched = true;
      void (async () => {
        let result: unknown;
        let navigateError: Error | undefined;

        try {
          result = await call('navigate', { url });
        } catch (error) {
          if (settled) return;
          navigateError = error instanceof Error ? error : new Error(errorMessage(error));
        }

        try {
          await call('close');
        } catch (error) {
          if (settled) return;
          const closeError = error instanceof Error ? error : new Error(errorMessage(error));
          fail(navigateError
            ? new Error(`${navigateError.message}; ${closeError.message}`)
            : closeError, true);
          return;
        }

        if (navigateError) {
          fail(navigateError, true);
          return;
        }
        settle(navigationProbe(url, result));
      })();
    });
  });
}
