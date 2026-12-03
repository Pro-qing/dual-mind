import { createHash } from 'node:crypto';
import { lstatSync, type Stats } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { OperationError } from '../shared/errors';
import type { ArtifactFile, RepositoryChange } from '../shared/artifacts';
import type { TaskGitWorkspace, TaskRepository } from '../shared/execution';
import {
  artifactHash,
  artifactPath,
  generatedDirectories,
  objectFormat,
  readArtifactFile,
} from './artifactFiles';
import type { GitProcess } from './process';
import {
  gitHead,
  recordText,
  repositoryDirectory,
  repositoryForPath,
  repositoryPath,
  relativeToRepository,
} from './repositoryGraph';

export function taskRepositories(record: TaskGitWorkspace): TaskRepository[] {
  return record.graph?.repositories ?? [{ path: '', baseCommit: record.baseCommit }];
}

export interface RepositoryDelta {
  repo: TaskRepository;
  directory: string;
  head: string;
  files: ArtifactFile[];
  changes: RepositoryChange[];
  revision: string;
  index: string;
  content: string;
  excluded: string[];
  changeFingerprints?: [string, string][];
}

function treeRecord(record: Buffer) {
  const tab = record.indexOf(9);
  const [mode, , hash] = record.toString('ascii', 0, tab).split(' ');
  return { mode, hash, name: recordText(record.subarray(tab + 1)) };
}

export async function captureRepository(
  git: GitProcess,
  record: TaskGitWorkspace,
  repo: TaskRepository,
  signal?: AbortSignal,
  options: {
    ignored?: boolean;
    base?: string;
    removed?: ReadonlyMap<string, string>;
    origins?: boolean;
    requireMerged?: boolean;
  } = {},
): Promise<RepositoryDelta> {
  const directory = repositoryDirectory(record.directory, repo.path);
  const head = await gitHead(git, directory, signal);
  const base = options.base ?? repo.baseCommit;
  const names = new Map<string, string>();
  const links = new Map<string, string>();
  const children = taskRepositories(record).filter((item) => item.parent === repo.path);
  const childNames = new Map(
    children.map((child) => [relativeToRepository(repo, child.path), child]),
  );
  const index = createHash('sha256');
  const entries = options.origins ? new Map<string, string>() : undefined;
  let unmerged = false;
  const trackedDirectories = new Set<string>();
  await git.checkedRecords(
    ['ls-files', '--stage', '-z'],
    directory,
    (entry) => {
      index.update(entry).update('\0');
      const tab = entry.indexOf(9);
      const [mode, hash, stage] = entry.toString('ascii', 0, tab).split(' ');
      const name = recordText(entry.subarray(tab + 1));
      unmerged ||= stage !== '0';
      entries?.set(name, `${mode} ${hash}`);
      if (mode === '160000' && stage === '0') {
        links.set(name, hash);
      }
      if (options.ignored) {
        const parts = name.split('/');
        for (let i = 1; i < parts.length; i++) {
          trackedDirectories.add(parts.slice(0, i).join('/'));
        }
      }
    },
    signal,
  );
  if (options.requireMerged && unmerged) {
    throw new OperationError(
      'workspaceConflict',
      undefined,
      `Resolve unmerged files at ${repo.path || '.'} before starting.`,
    );
  }
  if (links.size !== childNames.size || [...links.keys()].some((name) => !childNames.has(name))) {
    throw new OperationError(
      'submoduleLayoutChanged',
      undefined,
      `Gitlink paths changed at ${repo.path || '.'}.`,
    );
  }
  let diffStatus: string | undefined;
  if (head !== base) {
    await git.checkedRecords(
      ['diff', '--no-ext-diff', '--name-status', '--no-renames', '-z', base, head, '--'],
      directory,
      (entry) => {
        if (diffStatus === undefined) {
          diffStatus = recordText(entry);
        } else {
          names.set(recordText(entry), diffStatus);
          diffStatus = undefined;
        }
      },
      signal,
      () => {
        if (diffStatus !== undefined) {
          throw new Error('Incomplete diff');
        }
      },
    );
  }
  const status = createHash('sha256');
  await git.checkedRecords(
    [
      'status',
      '--porcelain=v1',
      '-z',
      '--no-renames',
      '--untracked-files=all',
      '--ignore-submodules=dirty',
    ],
    directory,
    (entry) => {
      status.update(entry).update('\0');
      if (entry.length < 4 || entry[2] !== 32) {
        throw new Error('Invalid status entry');
      }
      const statusKey = entry.toString('ascii', 0, 2);
      const name = recordText(entry.subarray(3));
      names.set(name, statusKey);
    },
    signal,
  );
  const excluded = new Set<string>();
  if (options.ignored) {
    await git.checkedRecords(
      ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'],
      directory,
      (entry) => {
        const name = recordText(entry);
        const generated = ignoredGeneratedDirectory(name, trackedDirectories);
        if (generated) {
          excluded.add(generated);
        } else {
          names.set(name, '!!');
        }
      },
      signal,
    );
  }
  if (options.ignored) {
    const directories = [''];
    while (directories.length) {
      const parent = directories.pop()!;
      for (const entry of await readdir(repositoryDirectory(directory, parent), {
        withFileTypes: true,
      })) {
        const name = parent ? `${parent}/${entry.name}` : entry.name;
        if (entry.name.toLowerCase() === '.git') {
          if (parent) {
            throw new OperationError('artifactUnsafe');
          }
        } else if (entry.isDirectory() && !childNames.has(name)) {
          if (generatedDirectories.has(entry.name) && !trackedDirectories.has(name)) {
            excluded.add(name);
          }
          directories.push(name);
        }
      }
    }
    for (const [name, label] of names) {
      if (label === '??' || label === '!!') {
        const generated = ignoredGeneratedDirectory(name, trackedDirectories);
        if (generated) {
          names.delete(name);
        }
      }
    }
  }
  const baseline = new Map<string, { mode: string; hash: string }>();
  if (names.size || childNames.size) {
    await git.checkedRecords(
      ['ls-tree', '-r', '-z', base],
      directory,
      (entry) => {
        const { mode, hash, name } = treeRecord(entry);
        if (names.has(name) || mode === '160000') {
          baseline.set(name, { mode, hash });
        }
      },
      signal,
    );
  }
  const algorithm = await objectFormat(git, directory);
  const files: ArtifactFile[] = [];
  const changes: RepositoryChange[] = [];
  const fingerprints = options.origins ? new Map<string, string>() : undefined;
  for (const [name, label] of [...names].sort(([a], [b]) => a.localeCompare(b))) {
    if (childNames.has(name)) {
      continue;
    }
    const before = baseline.get(name);
    const file = await readArtifactFile(directory, name, algorithm, true);
    const changed = before
      ? before.hash !== file.hash || before.mode !== fileMode(file)
      : file.kind !== 'missing';
    if (changed) {
      files.push(file);
    }
    if (changed || label.length === 2) {
      changes.push({ path: name, status: label });
      fingerprints?.set(name, artifactHash([label, entries?.get(name), file.hash, fileMode(file)]));
    }
  }
  const pins: string[][] = [];
  for (const [name, child] of childNames) {
    const before = baseline.get(name)?.hash;
    const indexPin = links.get(name)!;
    const after =
      options.removed?.get(child.path) ??
      (await gitHead(git, repositoryDirectory(record.directory, child.path), signal));
    pins.push([name, indexPin, after]);
    if (before !== after || before !== indexPin) {
      changes.push({ path: name, status: 'M', gitlink: true, before, after, index: indexPin });
      fingerprints?.set(name, artifactHash([indexPin, after]));
    }
  }
  if ((await gitHead(git, directory, signal)) !== head) {
    throw new OperationError('artifactChanged');
  }
  const indexHash = index.digest('hex');
  const content = artifactHash({
    base,
    files: files.map(({ path, kind, hash, mode }) => [path, kind, hash, fileMode({ kind, mode })]),
  });
  return {
    repo,
    directory,
    head,
    files,
    changes,
    ...(fingerprints ? { changeFingerprints: [...fingerprints] } : {}),
    content,
    index: indexHash,
    excluded: [...excluded].sort(),
    revision: artifactHash({ head, content, pins, status: status.digest('hex'), index: indexHash }),
  };
}

export function artifactChanges(
  record: TaskGitWorkspace,
  delta: RepositoryDelta,
): RepositoryChange[] {
  const start = record.startingChanges?.[delta.repo.path];
  if (!start || !delta.changeFingerprints) {
    return delta.changes;
  }
  const original = new Map(start);
  const fingerprints = new Map(delta.changeFingerprints);
  const changes = delta.changes.map((change): RepositoryChange => {
    const before = original.get(change.path);
    original.delete(change.path);
    return {
      ...change,
      origin:
        before === undefined
          ? 'new'
          : before === fingerprints.get(change.path)
            ? 'existing'
            : 'modified',
    };
  });
  for (const path of original.keys()) {
    changes.push({ path, status: '', origin: 'restored' });
  }
  return changes.sort((left, right) => left.path.localeCompare(right.path));
}

export async function startingChanges(
  git: GitProcess,
  record: TaskGitWorkspace,
  signal?: AbortSignal,
) {
  const entries = [];
  for (const repo of taskRepositories(record)) {
    const delta = await captureRepository(git, record, repo, signal, {
      origins: true,
      requireMerged: true,
    });
    entries.push([repo.path, delta.changeFingerprints!]);
  }
  return Object.fromEntries(entries) as NonNullable<TaskGitWorkspace['startingChanges']>;
}

function ignoredGeneratedDirectory(name: string, tracked: Set<string>) {
  const parts = name.split('/');
  return parts
    .slice(0, -1)
    .map((part, index) => ({ part, relative: parts.slice(0, index + 1).join('/') }))
    .find(({ part, relative }) => generatedDirectories.has(part) && !tracked.has(relative))
    ?.relative;
}

function fileMode(file: Pick<ArtifactFile, 'kind' | 'mode'>) {
  return file.kind === 'missing'
    ? ''
    : file.kind === 'link'
      ? '120000'
      : file.mode & 0o111
        ? '100755'
        : '100644';
}

export async function captureGraph(
  git: GitProcess,
  record: TaskGitWorkspace,
  signal?: AbortSignal,
  ignored = false,
) {
  const deltas = [];
  for (const repo of taskRepositories(record)) {
    deltas.push(
      await captureRepository(git, record, repo, signal, {
        ignored,
        origins: Boolean(record.startingChanges),
      }),
    );
  }
  return {
    deltas,
    revision: artifactHash(deltas.map((delta) => [delta.repo.path, delta.revision])),
  };
}

export async function graphRevision(
  git: GitProcess,
  record: TaskGitWorkspace,
  signal?: AbortSignal,
) {
  return (await captureGraph(git, record, signal)).revision;
}

function readable(directory: string, name: string) {
  try {
    artifactPath(directory, name);
    let current = directory;
    const components = name.split('/');
    let stat: Stats | undefined;
    for (const part of components) {
      current = artifactPath(current, part);
      stat = lstatSync(current);
      if (stat.isSymbolicLink()) {
        return false;
      }
    }
    return stat?.isFile() && stat.nlink === 1;
  } catch (error) {
    if (
      error instanceof OperationError ||
      ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '')
    ) {
      return false;
    }
    throw error;
  }
}

export async function repositoryFilePage(
  git: GitProcess,
  record: TaskGitWorkspace,
  offset: number,
  limit: number,
  signal?: AbortSignal,
) {
  const repositories = taskRepositories(record);
  const files: string[] = [];
  let total = 0;
  for (const repo of repositories) {
    const directory = repositoryDirectory(record.directory, repo.path);
    let previous: string | undefined;
    await git.checkedRecords(
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      directory,
      (entry) => {
        const name = recordText(entry);
        const filename = repositoryPath(repo, name);
        if (
          name !== previous &&
          repositoryForPath(repositories, filename) === repo &&
          readable(directory, name)
        ) {
          if (total >= offset && files.length < limit) {
            files.push(filename);
          }
          total++;
        }
        previous = name;
      },
      signal,
    );
  }
  return { files, total };
}

export async function repositoryStatus(
  git: GitProcess,
  record: TaskGitWorkspace,
  signal?: AbortSignal,
) {
  if (!record.graph) {
    return git.checked(
      ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
      record.directory,
      signal,
    );
  }
  const result: string[] = [];
  for (const repo of record.graph.repositories) {
    const directory = repositoryDirectory(record.directory, repo.path);
    let count = 0;
    await git.checkedRecords(
      [
        'status',
        '--porcelain=v1',
        '-z',
        '--no-renames',
        '--untracked-files=all',
        '--ignore-submodules=dirty',
      ],
      directory,
      (entry) => {
        count++;
        if (result.length < 500) {
          result.push(
            `${entry.toString('ascii', 0, 2)} ${repositoryPath(repo, recordText(entry.subarray(3)))}`,
          );
        }
      },
      signal,
    );
    if (count && result.length >= 500) {
      result.push(
        `[${repo.path || '.'}] ${count} changes. Use list_files and read_file for details.`,
      );
    }
  }
  return result.length ? `${result.join('\0')}\0` : '';
}

export async function repositoryDiff(
  git: GitProcess,
  record: TaskGitWorkspace,
  signal?: AbortSignal,
) {
  const parts = [];
  let bytes = 0;
  for (const repo of taskRepositories(record)) {
    const directory = repositoryDirectory(record.directory, repo.path);
    const diff = await git.checked(
      ['diff', '--no-ext-diff', '--no-textconv', '--no-color', repo.baseCommit, '--'],
      directory,
      signal,
    );
    if (diff) {
      bytes += Buffer.byteLength(diff);
      if (bytes > 2 * 1024 * 1024) {
        throw new OperationError('outputTooLarge');
      }
      parts.push(repo.path ? `Repository ${repo.path}\n${diff}` : diff);
    }
  }
  return parts.join('\n');
}
