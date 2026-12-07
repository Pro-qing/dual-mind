import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import {
  taskFileLimit,
  type FileDiffUnavailable,
  type TaskFileChange,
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

async function paths(git: GitProcess, args: string[], directory: string): Promise<string[]> {
  const result: string[] = [];
  await git.checkedRecords(args, directory, (record) => {
    result.push(textPaths(record));
  });
  return result;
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
      fingerprint,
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

/** Bound each batch by GitProcess's complete-output budget, including object headers. */
async function* blobGroups(
  git: GitProcess,
  directory: string,
  files: Map<string, TreeFile>,
  names: string[],
) {
  let group: string[] = [],
    bytes = 0;
  async function read(group: string[]) {
    const objects = new Map<string, TreeFile>();
    for (const name of group) {
      const file = files.get(name);
      if (file && regularMode(file.mode) && file.bytes <= taskFileLimit) {
        objects.set(file.hash, file);
      }
    }
    const blobs = new Map<string, Buffer>();
    if (objects.size === 1) {
      const hash = objects.keys().next().value!;
      blobs.set(hash, await git.checkedBytes(['cat-file', 'blob', hash], directory));
    } else if (objects.size) {
      const input = Buffer.from([...objects.keys()].join('\n') + '\n');
      const data = await git.checkedBytes(['cat-file', '--batch'], directory, undefined, input);
      let offset = 0;
      for (const [hash, file] of objects) {
        const header = Buffer.from(`${hash} blob ${file.bytes}\n`);
        if (!data.subarray(offset, offset + header.length).equals(header)) {
          throw new OperationError('editorDiffUnavailable');
        }
        offset += header.length;
        blobs.set(hash, data.subarray(offset, offset + file.bytes));
        offset += file.bytes;
        if (data[offset++] !== 10) {
          throw new OperationError('editorDiffUnavailable');
        }
      }
    }
    return { group, blobs };
  }
  for (const name of names) {
    const file = files.get(name);
    const size =
      file && regularMode(file.mode) && file.bytes <= taskFileLimit ? file.bytes + 96 : 0;
    if (group.length && (group.length >= 256 || bytes + size > git.maxBytes)) {
      yield await read(group);
      group = [];
      bytes = 0;
    }
    group.push(name);
    bytes += size;
  }
  if (group.length) {
    yield await read(group);
  }
}

export async function collectTaskFileDiffs(
  git: GitProcess,
  taskId: string,
  directory: string,
  baseline: string,
  head: string,
) {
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
  const versions = new Map<string, DiffVersion>();
  const ordered = [...names].sort();
  const originals = new Map(
    ordered.flatMap((name) => {
      const file = base.get(renames.get(name) ?? name);
      return file ? [[name, file] as const] : [];
    }),
  );
  for await (const { group, blobs } of blobGroups(git, directory, originals, ordered)) {
    for (const name of group) {
      const previousPath = renames.get(name);
      const before = originals.get(name);
      const after = await workingFile(directory, name);
      if (!before && !after) {
        continue;
      }
      const file: TaskFileChange = {
        path: name,
        status: previousPath ? 'renamed' : !before ? 'added' : !after ? 'deleted' : 'modified',
        ...(previousPath ? { previousPath } : {}),
      };
      if ((before && !regularMode(before.mode)) || after?.unavailable === 'notRegular') {
        file.unavailable = 'notRegular';
      } else if ((before && before.bytes > taskFileLimit) || after?.unavailable === 'tooLarge') {
        file.unavailable = 'tooLarge';
      } else {
        const oldBytes = before ? blobs.get(before.hash)! : Buffer.alloc(0);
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
        if (
          oldBytes.includes(0) ||
          newBytes.includes(0) ||
          !isUtf8(oldBytes) ||
          !isUtf8(newBytes)
        ) {
          file.unavailable = 'binary';
        }
      }
      versions.set(name, {
        file,
        head,
        before,
        fingerprint: after?.fingerprint,
        digest: digest(after?.bytes),
      });
    }
  }
  return {
    versions,
    token: artifactHash([taskId, directory, baseline, head, [...versions.values()]]),
  };
}

export interface DiffVersion {
  file: TaskFileChange;
  head: string;
  before?: TreeFile;
  fingerprint?: string;
  digest?: string;
}

function digest(bytes?: Buffer) {
  return bytes && createHash('sha256').update(bytes).digest('hex');
}

export async function readTaskFileDiff(
  git: GitProcess,
  directory: string,
  name: string,
  version: DiffVersion,
): Promise<TaskFileDiff> {
  if (version.file.unavailable) {
    throw new OperationError('editorDiffUnavailable');
  }
  const original = version.before
    ? await git.checkedBytes(['cat-file', 'blob', version.before.hash], directory)
    : Buffer.alloc(0);
  const after = await workingFile(directory, name);
  if (after?.fingerprint !== version.fingerprint || digest(after?.bytes) !== version.digest) {
    throw new OperationError('artifactChanged');
  }
  return {
    file: version.file,
    original: decoder.decode(original),
    modified: decoder.decode(after?.bytes),
  };
}
