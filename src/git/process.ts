import { OperationError } from '../shared/errors';
import { spawn } from 'node:child_process';
import { getGitVersionError } from '../../scripts/check-git.cjs';

export type GitErrorCode =
  | 'gitUnavailable'
  | 'gitVersion'
  | 'gitFailed'
  | 'gitTimeout'
  | 'outputTooLarge'
  | 'executionStopped'
  | 'workspaceUntrusted'
  | 'workspaceUnsupported'
  | 'taskNotFound'
  | 'notRepository'
  | 'noCommit'
  | 'detachedHead'
  | 'submodulesUnsupported'
  | 'submoduleObjectMissing'
  | 'submoduleLayoutChanged'
  | 'dirtyRepository'
  | 'workspaceConflict'
  | 'workspaceChanged'
  | 'invalidPath'
  | 'accessDenied'
  | 'storageFailed';

type GitDiagnostic = {
  gitCommand: string;
  gitPhase: 'preflight' | 'command';
  stdoutBytes: number;
  stderrBytes: number;
  limitBytes: number;
};

export class GitTaskError extends OperationError {
  constructor(
    public readonly code: GitErrorCode,
    message: string,
    public readonly diagnostic?: GitDiagnostic,
  ) {
    super(
      code,
      diagnostic,
      diagnostic
        ? `${message}\nGit ${diagnostic.gitPhase} (${diagnostic.gitCommand}) observed ${diagnostic.stdoutBytes} stdout bytes and ${diagnostic.stderrBytes} stderr bytes with a ${diagnostic.limitBytes}-byte limit.`
        : message,
    );
  }
}

export function checkGitCancellation(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new OperationError('executionStopped');
  }
}

export interface GitResult {
  code: number;
  stdout: string;
  diagnostic?: GitDiagnostic;
}

interface GitBytes {
  code: number;
  stdout: Buffer;
  diagnostic: GitDiagnostic;
}

const gitCommands = new Set([
  '--version',
  'add',
  'cat-file',
  'check-ref-format',
  'commit',
  'config',
  'commit-tree',
  'checkout-index',
  'diff-tree',
  'fetch',
  'init',
  'read-tree',
  'reset',
  'update-index',
  'write-tree',
  'diff',
  'for-each-ref',
  'hash-object',
  'log',
  'ls-files',
  'ls-tree',
  'merge',
  'merge-base',
  'reflog',
  'rev-parse',
  'show-ref',
  'stash',
  'status',
  'switch',
  'symbolic-ref',
  'update-ref',
  'worktree',
]);
const filterKey = /^(filter\..*\.(clean|smudge|process|required)|merge\..*\.driver)$/;
const indexEntry = /^([0-7]{6}) [0-9a-f]{40}(?:[0-9a-f]{24})? [0-3]$/;
const treeEntry = /^([0-7]{6}) (?:blob|tree|commit) [0-9a-f]{40}(?:[0-9a-f]{24})?$/;

class GitRecordError extends Error {
  constructor(
    readonly code: 'gitFailed' | 'outputTooLarge',
    message: string,
  ) {
    super(message);
  }
}

function invalidRecord(): never {
  throw new GitRecordError('gitFailed', 'Git returned an invalid NUL-delimited record.');
}

function gitlink(record: Buffer, format: RegExp): boolean {
  const tab = record.indexOf(9);
  const fields = tab > 0 && format.exec(record.toString('latin1', 0, tab));
  if (!fields || tab === record.length - 1) {
    invalidRecord();
  }
  return fields[1] === '160000';
}

/** Retain only the record crossing a chunk boundary. Paths remain raw bytes. */
class NulRecords {
  private pending = Buffer.alloc(0);
  private used = 0;

  constructor(
    private readonly limit: number,
    private readonly accept: (record: Buffer) => void,
  ) {}

  write(chunk: Buffer): void {
    for (let start = 0; start < chunk.length;) {
      const end = chunk.indexOf(0, start);
      const part = chunk.subarray(start, end === -1 ? chunk.length : end);
      const size = this.used + part.length;
      if (size > this.limit) {
        throw new GitRecordError('outputTooLarge', 'A Git output record exceeds the size limit.');
      }
      if (!this.used && end !== -1) {
        this.accept(part);
      } else {
        if (size > this.pending.length) {
          const next = Buffer.allocUnsafe(
            Math.min(this.limit, Math.max(size, this.pending.length * 2)),
          );
          this.pending.copy(next, 0, 0, this.used);
          this.pending = next;
        }
        part.copy(this.pending, this.used);
        this.used = size;
        if (end === -1) {
          return;
        }
        this.accept(this.pending.subarray(0, this.used));
        this.used = 0;
      }
      start = end + 1;
    }
  }

  finish(): void {
    if (this.used) {
      invalidRecord();
    }
  }
}

function recordFailure(error: unknown, diagnostic: GitDiagnostic): OperationError {
  if (error instanceof OperationError) {
    return error;
  }
  return error instanceof GitRecordError
    ? new GitTaskError(error.code, error.message, diagnostic)
    : new GitTaskError('gitFailed', 'Cannot process Git output.', diagnostic);
}

/** Host-only process adapter. Never expose arbitrary commands to role tools or the Webview. */
export class GitProcess {
  constructor(
    private readonly options: {
      executable?: string;
      timeoutMs?: number;
      maxBytes?: number;
      maxStreamBytes?: number;
      env?: NodeJS.ProcessEnv;
    } = {},
  ) {}
  get maxBytes(): number {
    return this.options.maxBytes ?? 2 * 1024 * 1024;
  }
  async version(signal?: AbortSignal): Promise<string> {
    const result = await this.runBytes(['--version'], undefined, signal);
    const version = result.stdout.toString('utf8').trim();
    const error = getGitVersionError(version);
    if (result.code || error) {
      throw new GitTaskError('gitVersion', 'Cannot verify Git version.', result.diagnostic);
    }
    return version;
  }
  async run(args: readonly string[], cwd?: string, signal?: AbortSignal): Promise<GitResult> {
    const { code, stdout, diagnostic } = await this.runBytes(args, cwd, signal);
    return { code, stdout: stdout.toString('utf8'), ...(code !== 0 ? { diagnostic } : {}) };
  }
  private async runBytes(
    args: readonly string[],
    cwd?: string,
    signal?: AbortSignal,
    records?: NulRecords,
    long = false,
    input?: Buffer,
  ): Promise<GitBytes> {
    const overrides: string[] = [];
    if (
      cwd &&
      ![
        'config',
        'rev-parse',
        'symbolic-ref',
        'merge-base',
        'for-each-ref',
        'show-ref',
        'check-ref-format',
        'ls-tree',
      ].includes(args[0]) &&
      !(args[0] === 'cat-file' && ['blob', '--batch', '-e', '-t', '-s'].includes(args[1]))
    ) {
      // Checkout, status and diff can invoke clean/smudge/process filters too.
      // Discover names without running repository code, then override every configured filter.
      const config = await this.execute(
        'config',
        ['config', '--null', '--name-only', '--get-regexp', filterKey.source],
        cwd,
        signal,
        'preflight',
      );
      if (config.code !== 0 && config.code !== 1) {
        throw new GitTaskError(
          'gitFailed',
          'Cannot inspect Git content filters.',
          config.diagnostic,
        );
      }
      for (const key of new Set(config.stdout.toString('utf8').split('\0').filter(Boolean))) {
        if (!filterKey.test(key) || key.includes('=')) {
          throw new GitTaskError(
            'gitFailed',
            'Cannot safely disable a Git content filter.',
            config.diagnostic,
          );
        }
        overrides.push(
          '-c',
          `${key}=${key.endsWith('.required') || key.startsWith('merge.') ? 'false' : ''}`,
        );
      }
    }
    const command =
      args.find((item, index) => item !== '-c' && args[index - 1] !== '-c') ?? 'other';
    return this.execute(
      command,
      [...overrides, ...args],
      cwd,
      signal,
      'command',
      records,
      long,
      input,
    );
  }
  private execute(
    command: string,
    args: readonly string[],
    cwd: string | undefined,
    signal: AbortSignal | undefined,
    phase: GitDiagnostic['gitPhase'],
    records?: NulRecords,
    long = false,
    input?: Buffer,
  ): Promise<GitBytes> {
    checkGitCancellation(signal);
    const diagnostic: GitDiagnostic = {
      gitCommand: gitCommands.has(command) ? command : 'other',
      gitPhase: phase,
      stdoutBytes: 0,
      stderrBytes: 0,
      limitBytes: this.maxBytes,
    };
    const env = { ...process.env, ...this.options.env };
    // A terminal's Git environment must not redirect commands to another repository/index.
    for (const key of Object.keys(env)) {
      if (
        key.startsWith('GIT_') &&
        !['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM'].includes(key)
      ) {
        delete env[key];
      }
    }
    Object.assign(env, {
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_PAGER: 'cat',
      LC_ALL: 'C',
    });
    return new Promise((resolve, reject) => {
      const unavailable = () =>
        new GitTaskError(
          'gitUnavailable',
          'Git is unavailable. Install Git 2.25+ on PATH and retry.',
          diagnostic,
        );
      let child;
      try {
        child = spawn(
          this.options.executable || 'git',
          [
            '-c',
            `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
            '-c',
            'core.fsmonitor=false',
            '-c',
            'diff.external=',
            '-c',
            'submodule.recurse=false',
            '-c',
            'commit.gpgSign=false',
            '-c',
            'merge.autoStash=false',
            '-c',
            'gc.auto=0',
            '-c',
            'fetch.recurseSubmodules=false',
            ...args,
          ],
          {
            cwd,
            env,
            shell: false,
            detached: process.platform !== 'win32',
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        );
      } catch {
        reject(unavailable());
        return;
      }
      const buffers: Buffer[] = [];
      let failure: OperationError | undefined;
      const fail = (error: OperationError) => {
        if (failure) {
          return;
        }
        failure = error;
        try {
          if (process.platform !== 'win32' && child.pid) {
            process.kill(-child.pid, 'SIGKILL');
          } else {
            child.kill('SIGKILL');
          }
        } catch {
          /* The process may have exited before its pipes closed. */
        }
      };
      const abort = () =>
        fail(new GitTaskError('executionStopped', 'Git operation cancelled.', diagnostic));
      const timer = setTimeout(
        () => {
          fail(
            new GitTaskError(
              'gitTimeout',
              'Git operation timed out; inspect the task workspace before retrying.',
              diagnostic,
            ),
          );
        },
        this.options.timeoutMs ?? (long ? 600_000 : 20_000),
      );
      const collect = (data: Buffer, channel: 'stdoutBytes' | 'stderrBytes') => {
        if (failure) {
          return;
        }
        diagnostic[channel] += data.length;
        const limitedBytes = records
          ? diagnostic.stderrBytes
          : diagnostic.stdoutBytes + diagnostic.stderrBytes;
        const streamLimit = this.options.maxStreamBytes ?? 256 * 1024 * 1024;
        if (records && diagnostic.stdoutBytes > streamLimit) {
          fail(
            new GitTaskError('outputTooLarge', 'Git record stream exceeds its total size limit.', {
              ...diagnostic,
              limitBytes: streamLimit,
            }),
          );
          return;
        }
        if (limitedBytes > diagnostic.limitBytes) {
          fail(
            new GitTaskError(
              'outputTooLarge',
              records
                ? 'Git stderr exceeds the size limit.'
                : 'Git output exceeds the size limit; no partial result was returned.',
              diagnostic,
            ),
          );
        } else if (channel === 'stdoutBytes' && records) {
          try {
            records.write(data);
          } catch (error) {
            fail(recordFailure(error, diagnostic));
          }
        } else if (channel === 'stdoutBytes') {
          buffers.push(data);
        }
      };
      const stdout = (data: Buffer) => collect(data, 'stdoutBytes');
      const stderr = (data: Buffer) => collect(data, 'stderrBytes');
      const outputFailure = () =>
        fail(new GitTaskError('gitFailed', 'Cannot read Git output.', diagnostic));
      child.stdin.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') {
          outputFailure();
        }
      });
      child.stdin.end(input);
      child.stdout.on('data', stdout);
      child.stderr.on('data', stderr);
      child.stdout.on('error', outputFailure);
      child.stderr.on('error', outputFailure);
      child.once('error', () => fail(unavailable()));
      child.once('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        child.stdout.off('data', stdout);
        child.stderr.off('data', stderr);
        child.stdout.off('error', outputFailure);
        child.stderr.off('error', outputFailure);
        if (failure) {
          reject(failure);
        } else {
          resolve({ code: code ?? -1, stdout: Buffer.concat(buffers), diagnostic });
        }
      });
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  async checked(args: readonly string[], cwd: string, signal?: AbortSignal): Promise<string> {
    const result = await this.run(args, cwd, signal);
    this.requireSuccess(result);
    return result.stdout;
  }
  async checkedBytes(
    args: readonly string[],
    cwd: string,
    signal?: AbortSignal,
    input?: Buffer,
  ): Promise<Buffer> {
    const result = await this.runBytes(args, cwd, signal, undefined, false, input);
    this.requireSuccess(result);
    return result.stdout;
  }
  async checkedLong(args: readonly string[], cwd: string, signal?: AbortSignal): Promise<void> {
    this.requireSuccess(await this.runBytes(args, cwd, signal, undefined, true));
  }
  private requireSuccess({ code, diagnostic }: Pick<GitResult, 'code' | 'diagnostic'>): void {
    if (code !== 0) {
      throw new GitTaskError(
        'gitFailed',
        'Git exited unsuccessfully. Inspect repository state and retry.',
        diagnostic,
      );
    }
  }
  private async hasMatchingRecord(
    args: readonly string[],
    cwd: string,
    matches: (record: Buffer) => boolean,
    signal?: AbortSignal,
    finish?: () => void,
  ): Promise<boolean> {
    let found = false;
    await this.checkedRecords(
      args,
      cwd,
      (record) => {
        if (matches(record)) {
          found = true;
        }
      },
      signal,
      finish,
    );
    return found;
  }
  async checkedRecords(
    args: readonly string[],
    cwd: string,
    accept: (record: Buffer) => void,
    signal?: AbortSignal,
    finish?: () => void,
  ): Promise<void> {
    const records = new NulRecords(this.maxBytes, accept);
    const result = await this.runBytes(args, cwd, signal, records);
    this.requireSuccess(result);
    try {
      records.finish();
      finish?.();
    } catch (error) {
      throw recordFailure(error, result.diagnostic);
    }
  }
  hasIndexSubmodules(cwd: string, signal?: AbortSignal): Promise<boolean> {
    return this.hasMatchingRecord(
      ['ls-files', '--stage', '-z'],
      cwd,
      (record) => gitlink(record, indexEntry),
      signal,
    );
  }
  hasTreeSubmodules(cwd: string, commit: string, signal?: AbortSignal): Promise<boolean> {
    return this.hasMatchingRecord(
      ['ls-tree', '-r', '-z', commit],
      cwd,
      (record) => gitlink(record, treeEntry),
      signal,
    );
  }
  hasChanges(cwd: string, signal?: AbortSignal): Promise<boolean> {
    let previousPath = false;
    return this.hasMatchingRecord(
      ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
      cwd,
      (record) => {
        if (previousPath) {
          previousPath = false;
          if (!record.length) {
            invalidRecord();
          }
          return false;
        }
        const status = record.toString('latin1', 0, 2);
        if (
          record.length < 4 ||
          record[2] !== 32 ||
          status === '  ' ||
          !/^(?:[ MTADRCU]{2}|\?\?|!!)$/.test(status)
        ) {
          invalidRecord();
        }
        previousPath = /[RC]/.test(status);
        return true;
      },
      signal,
      () => {
        if (previousPath) {
          invalidRecord();
        }
      },
    );
  }
}
