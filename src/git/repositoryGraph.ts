import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import type { GitDirectoryIdentity, TaskGitWorkspace, TaskRepository } from '../shared/execution';
import { artifactPath, validCommit } from './artifactFiles';
import { sameLocalPath } from './pathIdentity';
import { checkGitCancellation, GitProcess, GitTaskError } from './process';

export type GitConfirmation =
  | { kind: 'fetchSubmodule'; path: string; commit: string; source: string }
  | {
      kind: 'switchRepositories';
      repositories: { path: string; commit: string; branch?: string }[];
    };

export const repositoryHash = (relative: string) =>
  createHash('sha256').update(relative).digest('hex');
export const repositoryDirectory = (root: string, relative: string) =>
  relative ? artifactPath(root, relative) : root;
export const objectDirectory = (record: TaskGitWorkspace, relative: string) =>
  path.join(`${record.directory}.git-data`, 'repos', repositoryHash(relative));
export const relativeToRepository = (repository: TaskRepository, relative: string) =>
  repository.path ? relative.slice(repository.path.length + 1) : relative;
export const repositoryPath = (repository: TaskRepository, name: string) =>
  repository.path ? `${repository.path}/${name}` : name;
export const repositoryForPath = (repositories: TaskRepository[], relative: string) =>
  repositories.reduce((best, repository) =>
    repository.path.length > best.path.length &&
    (relative === repository.path || relative.startsWith(`${repository.path}/`))
      ? repository
      : best,
  );

export function graphError(
  code: ConstructorParameters<typeof GitTaskError>[0],
  details: string,
): never {
  throw new GitTaskError(code, details);
}

const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const recordText = (record: Buffer) => decode.decode(record);

export async function optionalStat(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      throw error;
    }
    return undefined;
  }
}

export async function repositoryIdentity(
  git: GitProcess,
  directory: string,
  signal?: AbortSignal,
): Promise<GitDirectoryIdentity | undefined> {
  const stat = await optionalStat(directory);
  if (
    !stat?.isDirectory() ||
    stat.isSymbolicLink() ||
    !sameLocalPath(await realpath(directory), directory)
  ) {
    return undefined;
  }
  const query = await git
    .run(
      ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'],
      directory,
      signal,
    )
    .catch((error: unknown) => {
      if (error instanceof GitTaskError && error.code === 'outputTooLarge') {
        return { code: 0, stdout: '' };
      }
      if (error instanceof GitTaskError && error.code === 'gitFailed') {
        return undefined;
      }
      throw error;
    });
  if (!query || query.code) {
    return undefined;
  }
  const paths = query.stdout.replace(/\r?\n$/, '').split(/\r?\n/);
  // Git prints raw paths here. Query separately when a path itself contains a newline.
  if (paths.length !== 3) {
    paths.length = 0;
    for (const flag of ['--show-toplevel', '--absolute-git-dir', '--git-common-dir']) {
      paths.push((await git.checked(['rev-parse', flag], directory, signal)).replace(/\r?\n$/, ''));
    }
  }
  const [top, gitDir, commonDir] = paths;
  if (!top || !gitDir || !commonDir || !sameLocalPath(top, directory)) {
    return undefined;
  }
  return {
    directory,
    gitDir: await realpath(path.resolve(directory, gitDir)),
    commonDir: await realpath(path.resolve(directory, commonDir)),
  };
}

export const sameGitIdentity = (left?: GitDirectoryIdentity, right?: GitDirectoryIdentity) =>
  Boolean(
    left &&
    right &&
    sameLocalPath(left.directory, right.directory) &&
    sameLocalPath(left.commonDir, right.commonDir) &&
    sameLocalPath(left.gitDir, right.gitDir),
  );

export async function gitRef(
  git: GitProcess,
  directory: string,
  ref: string,
  signal?: AbortSignal,
) {
  const result = await git.run(['rev-parse', '--verify', ref], directory, signal);
  const value = result.stdout.trim();
  return !result.code && validCommit(value) ? value : undefined;
}

export async function gitHead(git: GitProcess, directory: string, signal?: AbortSignal) {
  const head = await gitRef(git, directory, 'HEAD^{commit}', signal);
  if (!head) {
    graphError('noCommit', `No checked out commit at ${directory}.`);
  }
  return head;
}

export async function gitBranch(git: GitProcess, directory: string, signal?: AbortSignal) {
  const result = await git.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], directory, signal);
  return result.code ? undefined : result.stdout.trim();
}

export async function hasCommit(
  git: GitProcess,
  directory: string,
  commit: string,
  signal?: AbortSignal,
) {
  return (
    (await gitRef(git, directory, `${commit}^{commit}`, signal)) === commit &&
    !(await git.run(['cat-file', '-e', `${commit}^{tree}`], directory, signal)).code
  );
}

export async function gitlinks(
  git: GitProcess,
  directory: string,
  commit: string,
  signal?: AbortSignal,
) {
  const links = new Map<string, string>();
  await git.checkedRecords(
    ['ls-tree', '-r', '-z', commit],
    directory,
    (record) => {
      if (record.toString('latin1', 0, 7) !== '160000 ') {
        return;
      }
      const tab = record.indexOf(9);
      const sha = record.toString('latin1', 14, tab);
      if (tab < 0 || record.toString('latin1', 7, 14) !== 'commit ' || !validCommit(sha)) {
        throw new Error('Invalid gitlink');
      }
      links.set(recordText(record.subarray(tab + 1)), sha);
    },
    signal,
  );
  return links;
}

export async function registeredSubmodules(
  git: GitProcess,
  directory: string,
  commit: string,
  signal?: AbortSignal,
) {
  const links = await gitlinks(git, directory, commit, signal);
  if (!links.size) {
    return [];
  }
  const config = await git.run(
    [
      'config',
      '--null',
      '--no-includes',
      `--blob=${commit}:.gitmodules`,
      '--get-regexp',
      '^submodule\\..*\\.(path|url)$',
    ],
    directory,
    signal,
  );
  const entries = new Map<string, { path?: string; url?: string }>();
  if (!config.code) {
    for (const line of config.stdout.split('\0').filter(Boolean)) {
      const separator = line.indexOf('\n');
      const key = /^submodule\.(.+)\.(path|url)$/.exec(line.slice(0, separator));
      if (!key || !['path', 'url'].includes(key[2])) {
        graphError('workspaceConflict', 'The selected commit has an invalid .gitmodules entry.');
      }
      const entry = entries.get(key[1]) ?? {};
      const field = key[2] as 'path' | 'url';
      if (entry[field] !== undefined) {
        graphError('workspaceConflict', 'The selected commit has a duplicate .gitmodules entry.');
      }
      entry[field] = line.slice(separator + 1);
      entries.set(key[1], entry);
    }
  }
  return [...links].map(([relative, baseCommit]) => {
    artifactPath(directory, relative);
    const matches = [...entries].filter(([, entry]) => entry.path === relative);
    if (matches.length > 1) {
      graphError(
        'workspaceConflict',
        `Gitlink ${relative} at ${commit} has duplicate registrations.`,
      );
    }
    const name = matches[0]?.[0] ?? relative;
    artifactPath(directory, name);
    return { path: relative, baseCommit, name, url: matches[0]?.[1].url || undefined };
  });
}

export async function registeredWorktrees(
  git: GitProcess,
  directory: string,
  signal?: AbortSignal,
) {
  const entries = (await git.checked(['worktree', 'list', '--porcelain'], directory, signal))
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const lines = block.split('\n');
      return {
        directory: lines.find((line) => line.startsWith('worktree '))?.slice(9) ?? '',
        branch: lines.find((line) => line.startsWith('branch refs/heads/'))?.slice(18),
        head: lines.find((line) => line.startsWith('HEAD '))?.slice(5),
      };
    });
  // Git 2.25 lists the Git directory as the primary submodule worktree.
  const worktree = await git.run(
    ['config', '--local', '--get', 'core.worktree'],
    directory,
    signal,
  );
  if (entries[0] && !worktree.code && worktree.stdout.trimEnd()) {
    const commonDir = path.resolve(
      directory,
      (await git.checked(['rev-parse', '--git-common-dir'], directory, signal)).trimEnd(),
    );
    if (sameLocalPath(entries[0].directory, commonDir)) {
      entries[0].directory = path.resolve(commonDir, worktree.stdout.trimEnd());
      if (!(await optionalStat(entries[0].directory))) {
        entries.shift();
      }
    }
  }
  return entries;
}

export async function switchable(
  git: GitProcess,
  directory: string,
  branch: string,
  signal?: AbortSignal,
) {
  if (
    (await registeredWorktrees(git, directory, signal)).some(
      (entry) => entry.branch === branch && !sameLocalPath(entry.directory, directory),
    )
  ) {
    graphError('workspaceConflict', `Branch ${branch} is already checked out in another worktree.`);
  }
}

export async function verifyGraph(
  git: GitProcess,
  record: TaskGitWorkspace,
  signal?: AbortSignal,
  strict = false,
) {
  for (const repo of record.graph!.repositories) {
    checkGitCancellation(signal);
    const directory = repositoryDirectory(record.directory, repo.path);
    if (
      !sameGitIdentity(repo.checkout, await repositoryIdentity(git, directory, signal)) ||
      (await gitBranch(git, directory, signal)) !== repo.branch
    ) {
      graphError('workspaceChanged', `Task repository identity changed at ${repo.path || '.'}.`);
    }
    const head = await gitHead(git, directory, signal);
    if (
      (strict && head !== repo.baseCommit) ||
      (record.repositoryHeads?.[repo.path] && record.repositoryHeads[repo.path] !== head) ||
      (!repo.path && record.headCommit && head !== record.headCommit) ||
      (await git.run(['merge-base', '--is-ancestor', repo.baseCommit, head], directory, signal))
        .code
    ) {
      graphError('workspaceChanged', `Task repository HEAD changed at ${repo.path || '.'}.`);
    }
  }
}

export function validGraph(record: TaskGitWorkspace): boolean {
  const graph = record.graph;
  if (!graph) {
    return true;
  }
  if (
    graph.mode !== ((record.strategy?.mode ?? 'managed') === 'managed' ? 'isolated' : 'direct') ||
    !Array.isArray(graph.repositories) ||
    graph.repositories[0]?.path !== '' ||
    graph.repositories[0]?.baseCommit !== record.baseCommit
  ) {
    return false;
  }
  const seen = new Set<string>();
  try {
    for (const repo of graph.repositories) {
      const directory = repositoryDirectory(record.directory, repo.path);
      const parent =
        repo.parent === undefined
          ? undefined
          : graph.repositories.find((entry) => entry.path === repo.parent);
      if (
        !validCommit(repo.baseCommit) ||
        seen.has(repo.path) ||
        (repo.path
          ? !parent ||
            !seen.has(parent.path) ||
            (parent.path !== '' && !repo.path.startsWith(`${parent.path}/`)) ||
            !repo.name
          : repo.parent !== undefined) ||
        [repo.checkout, repo.source].some(
          (id) =>
            id &&
            ![id.directory, id.gitDir, id.commonDir].every(
              (value) => typeof value === 'string' && path.isAbsolute(value),
            ),
        ) ||
        (repo.checkout &&
          (!sameLocalPath(repo.checkout.directory, directory) ||
            (graph.mode === 'isolated' &&
              !sameLocalPath(repo.checkout.commonDir, objectDirectory(record, repo.path))))) ||
        (record.phase === 'ready' && !repo.checkout)
      ) {
        return false;
      }
      seen.add(repo.path);
    }
    return true;
  } catch {
    return false;
  }
}
