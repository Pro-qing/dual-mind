import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import {
  taskFileLimit,
  type FileDiffUnavailable,
  type TaskFileChange,
  type TaskFileChanges,
  type TaskFileDiff,
} from '../shared/editor';
import { OperationError } from '../shared/errors';
import { artifactHash, artifactPath, validCommit } from './artifactFiles';
import { sameLocalPath } from './pathIdentity';
import type { GitProcess } from './process';

interface TreeFile {
  mode: string;
  hash: string;
  bytes: number;
}

interface WorkFile {
  fingerprint: string;
  executable?: boolean;
  bytes?: Buffer;
  unavailable?: FileDiffUnavailable;
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function text(bytes: Buffer): string | undefined {
  if (!bytes.includes(0)) {
    try {
      return decoder.decode(bytes);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

async function paths(git: GitProcess, args: string[], directory: string): Promise<string[]> {
  const output = textPaths(await git.checkedBytes(args, directory));
  return output.split('\0').filter(Boolean);
}

function textPaths(bytes: Buffer): string {
  try {
    return decoder.decode(bytes);
  } catch {
    throw new OperationError('editorDiffUnavailable');
  }
}

const regularMode = (mode: string) => mode === '100644' || mode === '100755';

function statKey(stat: Stats): string {
  return [stat.dev, stat.ino, stat.mode, stat.nlink, stat.size, stat.mtimeMs, stat.ctimeMs].join(
    ':',
  );
}

async function statAt(file: string): Promise<Stats | undefined> {
  return lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return undefined;
    }
    throw error;
  });
}

async function workingFile(directory: string, name: string): Promise<WorkFile | undefined> {
  const filename = artifactPath(directory, name);
  let parent = directory;
  for (const component of name.split('/').slice(0, -1)) {
    parent = join(parent, component);
    const stat = await statAt(parent);
    if (!stat) {
      return undefined;
    }
    if (!stat.isDirectory()) {
      return stat.isSymbolicLink()
        ? { fingerprint: statKey(stat), unavailable: 'notRegular' }
        : undefined;
    }
  }
  const stat = await statAt(filename);
  if (!stat || stat.isDirectory()) {
    return undefined;
  }
  const fingerprint = statKey(stat);
  if (!stat.isFile() || stat.nlink !== 1) {
    return { fingerprint, unavailable: 'notRegular' };
  }
  if (stat.size > taskFileLimit) {
    return { fingerprint, unavailable: 'tooLarge' };
  }
  const handle = await open(
    filename,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => {
    throw new OperationError('artifactChanged');
  });
  try {
    if (
      statKey(await handle.stat()) !== fingerprint ||
      !sameLocalPath(await realpath(filename), filename)
    ) {
      throw new OperationError('artifactChanged');
    }
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) {
        throw new OperationError('artifactChanged');
      }
      offset += bytesRead;
    }
    const latest = await statAt(filename);
    if (
      !latest ||
      statKey(latest) !== fingerprint ||
      statKey(await handle.stat()) !== fingerprint
    ) {
      throw new OperationError('artifactChanged');
    }
    return {
      fingerprint: createHash('sha256').update(bytes).update(fingerprint).digest('hex'),
      executable: Boolean(stat.mode & 0o111),
      bytes,
    };
  } finally {
    await handle.close();
  }
}

async function baseFiles(git: GitProcess, directory: string, commit: string, names: Set<string>) {
  const files = new Map<string, TreeFile>();
  await git.checkedRecords(['ls-tree', '-r', '-l', '-z', commit], directory, (record) => {
    const entry = textPaths(record);
    const tab = entry.indexOf('\t');
    const name = entry.slice(tab + 1);
    if (!names.has(name)) {
      return;
    }
    const [mode, , hash, size] = entry.slice(0, tab).trim().split(/ +/);
    if (tab < 0 || !validCommit(hash)) {
      throw new OperationError('editorDiffUnavailable');
    }
    files.set(name, { mode, hash, bytes: Number(size) });
  });
  return files;
}

async function changedPaths(git: GitProcess, directory: string, commit: string) {
  const delta = await paths(
    git,
    [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--find-renames',
      '--name-status',
      '-z',
      commit,
      '--',
    ],
    directory,
  );
  const names = new Set<string>();
  const renames = new Map<string, string>();
  for (let index = 0; index < delta.length;) {
    const status = delta[index++];
    const first = delta[index++];
    if (!first) {
      throw new OperationError('editorDiffUnavailable');
    }
    if (/^[RC]/.test(status)) {
      const second = delta[index++];
      if (!second) {
        throw new OperationError('editorDiffUnavailable');
      }
      names.add(second);
      if (status.startsWith('R')) {
        renames.set(second, first);
        names.add(first);
      }
    } else {
      names.add(first);
    }
  }
  for (const untracked of await paths(
    git,
    ['ls-files', '--others', '--exclude-standard', '-z'],
    directory,
  )) {
    names.add(untracked);
  }
  return { names, renames };
}

export async function collectTaskFileDiffs(
  git: GitProcess,
  taskId: string,
  directory: string,
  baseline: string,
  head: string,
  selected?: string,
): Promise<{ changes: TaskFileChanges; diff?: TaskFileDiff }> {
  const { names, renames } = await changedPaths(git, directory, baseline);
  const base = names.size
    ? await baseFiles(git, directory, baseline, names)
    : new Map<string, TreeFile>();
  for (const [target, previous] of renames) {
    if (
      base.has(target) ||
      !base.has(previous) ||
      (await statAt(artifactPath(directory, previous)))
    ) {
      renames.delete(target);
    } else {
      names.delete(previous);
    }
  }
  const files: TaskFileChange[] = [];
  const stamps: string[] = [];
  let diff: TaskFileDiff | undefined;
  for (const name of [...names].sort()) {
    const previousPath = renames.get(name);
    const before = base.get(previousPath ?? name);
    const after = await workingFile(directory, name);
    if (!before && !after) {
      continue;
    }
    const file: TaskFileChange = {
      path: name,
      status: previousPath ? 'renamed' : !before ? 'added' : !after ? 'deleted' : 'modified',
      ...(previousPath ? { previousPath } : {}),
    };
    let original = '';
    let modified = '';
    if ((before && !regularMode(before.mode)) || after?.unavailable === 'notRegular') {
      file.unavailable = 'notRegular';
    } else if ((before && before.bytes > taskFileLimit) || after?.unavailable === 'tooLarge') {
      file.unavailable = 'tooLarge';
    } else {
      const oldBytes = before
        ? await git.checkedBytes(['cat-file', 'blob', before.hash], directory)
        : Buffer.alloc(0);
      const newBytes = after?.bytes ?? Buffer.alloc(0);
      if (
        before &&
        after &&
        !previousPath &&
        (before.mode === '100755') === after.executable &&
        oldBytes.equals(newBytes)
      ) {
        continue;
      }
      const oldText = text(oldBytes);
      const newText = text(newBytes);
      if (oldText === undefined || newText === undefined) {
        file.unavailable = 'binary';
      } else {
        original = oldText;
        modified = newText;
      }
    }
    files.push(file);
    stamps.push(after?.fingerprint ?? 'missing');
    if (name === selected && !file.unavailable) {
      diff = { file, original, modified };
    }
  }
  return {
    changes: { files, token: artifactHash({ taskId, directory, baseline, head, files, stamps }) },
    diff,
  };
}
