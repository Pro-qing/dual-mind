import { readdir, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import type { TaskGitWorkspace, TaskRepository } from '../shared/execution';
import type { SavedArtifact } from '../shared/artifacts';
import { sameLocalPath } from './pathIdentity';
import { checkGitCancellation, type GitProcess } from './process';
import {
  gitBranch,
  gitHead,
  gitlinks,
  gitRef,
  graphError,
  hasCommit,
  objectDirectory,
  optionalStat,
  recordText,
  registeredSubmodules,
  repositoryDirectory,
  repositoryIdentity,
  repositoryPath,
  sameGitIdentity,
  switchable,
  verifyGraph,
  type GitConfirmation,
} from './repositoryGraph';

interface PreparationPorts {
  ensureDirectory(directory: string): Promise<void>;
  save(record: TaskGitWorkspace, signal?: AbortSignal): Promise<void>;
  confirm?: (confirmation: GitConfirmation) => Promise<boolean>;
}

function resolvedUrl(url: string, base: string | undefined, directory: string): string {
  if (/^\.\.?\//.test(url)) {
    if (base?.includes('://')) {
      return new URL(url, `${base.replace(/\/$/, '')}/`).toString();
    }
    const scp = base && /^([^/:]+:)(.*)$/.exec(base);
    if (scp && !path.win32.isAbsolute(base!)) {
      return scp[1] + path.posix.normalize(`${scp[2]}/${url}`);
    }
    return path.resolve(directory, base ?? '.', url);
  }
  return url;
}

function protocol(url: string): string {
  if (!url || /^[\s-]|[\r\n\0]/.test(url) || /^[a-zA-Z][a-zA-Z0-9+.-]*::/.test(url)) {
    graphError('workspaceConflict', 'Invalid registered submodule source.');
  }
  const scheme = /^([a-zA-Z]+):\/\//.exec(url)?.[1]?.toLowerCase();
  if (scheme) {
    if (!['http', 'https', 'ssh', 'git', 'file'].includes(scheme)) {
      graphError(
        'workspaceConflict',
        'The registered submodule source uses an unsupported Git transport.',
      );
    }
    return scheme;
  }
  return /^(?:[^/:]+):/.test(url) && !path.win32.isAbsolute(url) ? 'ssh' : 'file';
}

export async function fetchObject(
  git: GitProcess,
  directory: string,
  source: string,
  commit: string,
  signal?: AbortSignal,
) {
  const transport = protocol(source);
  await git.checkedLong(
    [
      '-c',
      'protocol.allow=never',
      '-c',
      `protocol.${transport}.allow=always`,
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-recurse-submodules',
      '--no-auto-gc',
      ...(path.isAbsolute(source)
        ? ['--upload-pack=git -c uploadpack.allowAnySHA1InWant=true upload-pack']
        : []),
      '--',
      source,
      commit,
    ],
    directory,
    signal,
  );
}

export class GraphPreparation {
  constructor(
    private readonly git: GitProcess,
    private readonly ports: PreparationPorts,
  ) {}

  private async localSubmodule(
    parent: TaskRepository,
    child: TaskRepository,
    signal?: AbortSignal,
  ) {
    const source = parent.source;
    if (source) {
      const relative = parent.path ? child.path.slice(parent.path.length + 1) : child.path;
      const directory = repositoryDirectory(source.directory, relative);
      const checkout = await repositoryIdentity(this.git, directory, signal);
      if (checkout) {
        child.source = checkout;
        child.sourceBranch = await gitBranch(this.git, directory, signal);
        if (await hasCommit(this.git, checkout.commonDir, child.baseCommit, signal)) {
          return checkout.commonDir;
        }
      }
    }
    const parentDirs = source
      ? [source.gitDir, source.commonDir]
      : parent.localGitDir
        ? [parent.localGitDir]
        : [];
    for (const parentDir of new Set(parentDirs)) {
      const metadata = repositoryDirectory(path.join(parentDir, 'modules'), child.name!);
      const stat = await optionalStat(metadata);
      if (
        !stat?.isDirectory() ||
        stat.isSymbolicLink() ||
        !sameLocalPath(await realpath(metadata), metadata)
      ) {
        continue;
      }
      const dir = await this.git.run(['rev-parse', '--absolute-git-dir'], metadata, signal);
      if (!dir.code && sameLocalPath(dir.stdout.trim(), metadata)) {
        child.localGitDir = metadata;
        if (await hasCommit(this.git, metadata, child.baseCommit, signal)) {
          return metadata;
        }
      }
    }
    return undefined;
  }

  private async setupObjects(
    record: TaskGitWorkspace,
    repo: TaskRepository,
    snapshot: SavedArtifact | undefined,
    signal?: AbortSignal,
  ) {
    const git = this.git;
    const objects = objectDirectory(record, repo.path);
    await this.ports.ensureDirectory(objects);
    if (!(await optionalStat(path.join(objects, 'HEAD')))) {
      await git.checked(
        ['init', '--quiet', '--bare', '--template=', '--', objects],
        objects,
        signal,
      );
    }
    if (
      (await git.checked(['rev-parse', '--is-bare-repository'], objects, signal)).trim() !==
        'true' ||
      !sameLocalPath(
        (await git.checked(['rev-parse', '--absolute-git-dir'], objects, signal)).trim(),
        objects,
      )
    ) {
      graphError('workspaceChanged', `Unexpected object directory for ${repo.path || '.'}.`);
    }
    if (await hasCommit(git, objects, repo.baseCommit, signal)) {
      return;
    }
    const saved = snapshot?.repositories?.find((item) => item.path === repo.path);
    if (saved) {
      await fetchObject(git, objects, saved.objects, saved.anchor, signal);
    } else if (!repo.parent && !repo.path) {
      await fetchObject(git, objects, record.commonDir, repo.baseCommit, signal);
    } else {
      const parent = record.graph!.repositories.find((item) => item.path === repo.parent)!;
      const local = await this.localSubmodule(parent, repo, signal);
      if (local) {
        await this.ports.save(record, signal);
        await fetchObject(git, objects, local, repo.baseCommit, signal);
      } else {
        if (!repo.url) {
          graphError(
            'submoduleObjectMissing',
            `Gitlink ${repo.path} requires local commit ${repo.baseCommit}. It has no registered URL.`,
          );
        }
        const sourceDir = parent.source?.directory ?? parent.localGitDir ?? record.repository;
        const origin = await git.run(['config', '--get', 'remote.origin.url'], sourceDir, signal);
        const source = (repo.fetchSource ??= resolvedUrl(
          repo.url,
          parent.fetchSource || (!origin.code ? origin.stdout.trim() : undefined),
          sourceDir,
        ));
        if (!repo.remoteApproved) {
          await this.ports.save(record, signal);
          if (
            !(await this.ports.confirm?.({
              kind: 'fetchSubmodule',
              path: repo.path,
              commit: repo.baseCommit,
              source,
            }))
          ) {
            graphError('submoduleObjectMissing', `Missing ${repo.path} at ${repo.baseCommit}.`);
          }
          checkGitCancellation(signal);
          repo.remoteApproved = true;
          await this.ports.save(record, signal);
        }
        try {
          await fetchObject(git, objects, source, repo.baseCommit, signal);
        } catch (error) {
          checkGitCancellation(signal);
          if (error instanceof Error && 'code' in error && error.code !== 'gitFailed') {
            throw error;
          }
          graphError(
            'submoduleObjectMissing',
            `Cannot fetch ${repo.path} at ${repo.baseCommit} from its registered source.`,
          );
        }
      }
    }
    for (const key of ['user.name', 'user.email']) {
      const value = await git.run(
        ['config', '--get', key],
        repo.source?.directory ?? record.repository,
        signal,
      );
      if (!value.code && value.stdout.trim()) {
        await git.checked(['config', '--local', key, value.stdout.trimEnd()], objects, signal);
      }
    }
    if (!(await hasCommit(git, objects, repo.baseCommit, signal))) {
      graphError('submoduleObjectMissing', `Missing ${repo.path || '.'} at ${repo.baseCommit}.`);
    }
  }

  async isolated(record: TaskGitWorkspace, snapshot?: SavedArtifact, signal?: AbortSignal) {
    const git = this.git;
    const graph = record.graph!;
    for (let index = 0; index < graph.repositories.length; index++) {
      checkGitCancellation(signal);
      const repo = graph.repositories[index];
      const objects = objectDirectory(record, repo.path);
      const directory = repositoryDirectory(record.directory, repo.path);
      await this.setupObjects(record, repo, snapshot, signal);
      const children = snapshot?.repositories
        ? snapshot.repositories
            .filter((child) => child.parent === repo.path)
            .map((child) => ({
              path: child.path,
              parent: child.parent,
              baseCommit: child.head,
              name: child.name,
              url: child.url,
              source: child.source,
              sourceBranch: child.sourceBranch,
              localGitDir: child.localGitDir,
            }))
        : (await registeredSubmodules(git, objects, repo.baseCommit, signal)).map((child) => ({
            ...child,
            path: repositoryPath(repo, child.path),
            parent: repo.path,
          }));
      for (const child of children) {
        const previous = graph.repositories.find((entry) => entry.path === child.path);
        if (!previous) {
          graph.repositories.push(child);
        } else if (previous.baseCommit !== child.baseCommit || previous.parent !== child.parent) {
          graphError(
            'workspaceChanged',
            `Preparation no longer matches the recorded pin for ${child.path}.`,
          );
        }
        await git.checked(
          ['config', '--local', `submodule.${child.name}.active`, 'true'],
          objects,
          signal,
        );
      }
      if (repo.checkout) {
        if (!sameGitIdentity(repo.checkout, await repositoryIdentity(git, directory, signal))) {
          graphError('workspaceChanged', `Prepared repository moved: ${repo.path || '.'}.`);
        }
        continue;
      }
      repo.branch = record.branch;
      await this.ports.save(record, signal);
      const before = await repositoryIdentity(git, directory, signal);
      if (!before) {
        await this.ports.ensureDirectory(path.dirname(directory));
        const stat = await optionalStat(directory);
        if (
          stat &&
          (!stat.isDirectory() || stat.isSymbolicLink() || (await readdir(directory)).length)
        ) {
          graphError('workspaceConflict', `The task path is already occupied: ${directory}.`);
        }
        // Perform the atomic HEAD registration separately from the potentially large checkout.
        const branch = await gitRef(git, objects, `refs/heads/${repo.branch}`, signal);
        if (branch && branch !== repo.baseCommit) {
          graphError(
            'workspaceChanged',
            `Task branch changed before checkout at ${repo.path || '.'}.`,
          );
        }
        await git.checked(
          [
            'worktree',
            'add',
            '--quiet',
            '--no-checkout',
            '--no-track',
            ...(branch ? [] : ['-b', repo.branch]),
            '--',
            directory,
            branch ? repo.branch : repo.baseCommit,
          ],
          objects,
          signal,
        );
      }
      const checkout = await repositoryIdentity(git, directory, signal);
      if (
        !checkout ||
        !sameLocalPath(checkout.commonDir, objects) ||
        (await gitHead(git, directory, signal)) !== repo.baseCommit ||
        (await gitBranch(git, directory, signal)) !== repo.branch
      ) {
        graphError('workspaceChanged', `Cannot verify ownership of ${directory}.`);
      }
      if (
        !before ||
        (await git.hasChanges(directory, signal)) ||
        !(await optionalStat(path.join(checkout.gitDir, 'index')))
      ) {
        // This checkout belongs to an unready task. Git refuses to overwrite a conflicting untracked path.
        await git.checkedLong(['read-tree', '-m', '-u', repo.baseCommit], directory, signal);
        if (await git.hasChanges(directory, signal)) {
          graphError('workspaceChanged', `Interrupted checkout has changes at ${directory}.`);
        }
      }
      repo.checkout = checkout;
      await this.ports.save(record, signal);
    }
    await verifyGraph(git, record, signal, true);
    for (const repo of graph.repositories) {
      if (!snapshot && (await git.hasChanges(repo.checkout!.directory, signal))) {
        graphError('workspaceChanged', `Prepared repository is dirty at ${repo.path || '.'}.`);
      }
    }
  }

  async directPlan(
    record: TaskGitWorkspace,
    currentHead: string,
    currentBranch: string | undefined,
    signal?: AbortSignal,
  ) {
    const git = this.git;
    const scan = async (repo: TaskRepository, previousHead: string, previousBranch?: string) => {
      const directory = repositoryDirectory(record.repository, repo.path);
      const identity = await repositoryIdentity(git, directory, signal);
      if (
        !identity ||
        (await gitHead(git, directory, signal)) !== previousHead ||
        (await git.hasChanges(directory, signal))
      ) {
        graphError(
          'dirtyRepository',
          `Initialize ${repo.path || '.'} and check out its recorded commit in a clean directory.`,
        );
      }
      if (!(await hasCommit(git, directory, repo.baseCommit, signal))) {
        graphError('submoduleObjectMissing', `Missing ${repo.path || '.'} at ${repo.baseCommit}.`);
      }
      const before = await registeredSubmodules(git, directory, previousHead, signal);
      const after = await registeredSubmodules(git, directory, repo.baseCommit, signal);
      if (
        JSON.stringify(before.map((child) => [child.path, child.name, child.url])) !==
        JSON.stringify(after.map((child) => [child.path, child.name, child.url]))
      ) {
        graphError('submoduleLayoutChanged', `Submodule layout differs at ${repo.path || '.'}.`);
      }
      const actualBranch = repo.path ? await gitBranch(git, directory, signal) : previousBranch;
      repo.source = repo.checkout = identity;
      repo.previousHead = previousHead;
      repo.previousBranch = actualBranch;
      repo.sourceBranch = actualBranch;
      if (repo.path) {
        repo.branch = repo.baseCommit === previousHead ? actualBranch : undefined;
      }
      if (repo.branch) {
        await switchable(git, directory, repo.branch, signal);
      }
      await this.checkIgnoredConflicts(directory, previousHead, repo.baseCommit, signal);
      record.graph!.repositories.push(repo);
      for (const [index, child] of after.entries()) {
        await scan(
          { ...child, path: repositoryPath(repo, child.path), parent: repo.path },
          before[index].baseCommit,
        );
      }
    };
    await scan(
      {
        path: '',
        baseCommit: record.baseCommit,
        branch: record.strategy?.mode === 'branch' ? record.strategy.branch : currentBranch,
      },
      currentHead,
      currentBranch,
    );
    if (
      record.strategy?.mode === 'branch' &&
      this.ports.confirm &&
      !(await this.ports.confirm({
        kind: 'switchRepositories',
        repositories: record.graph!.repositories.map(({ path, baseCommit, branch }) => ({
          path,
          commit: baseCommit,
          branch,
        })),
      }))
    ) {
      graphError('executionStopped', 'Branch switch was cancelled.');
    }
    await this.ports.save(record, signal);
  }

  async inPlace(record: TaskGitWorkspace, signal?: AbortSignal) {
    const scan = async (relative: string, parent?: TaskRepository, name?: string, url?: string) => {
      const directory = repositoryDirectory(record.directory, relative);
      const identity = await repositoryIdentity(this.git, directory, signal);
      if (!identity) {
        graphError('workspaceChanged', `Initialize and verify ${relative || '.'} before starting.`);
      }
      const baseCommit = await gitHead(this.git, directory, signal);
      const branch = await gitBranch(this.git, directory, signal);
      if (
        !parent &&
        (baseCommit !== record.baseCommit ||
          branch !== (record.branch === '(detached HEAD)' ? undefined : record.branch))
      ) {
        graphError('workspaceChanged', 'The source checkout changed during preparation.');
      }
      if (
        (await optionalStat(path.join(identity.gitDir, 'MERGE_HEAD'))) ||
        (await optionalStat(path.join(identity.gitDir, 'rebase-merge'))) ||
        (await optionalStat(path.join(identity.gitDir, 'rebase-apply'))) ||
        (await optionalStat(path.join(identity.gitDir, 'CHERRY_PICK_HEAD'))) ||
        (await optionalStat(path.join(identity.gitDir, 'REVERT_HEAD')))
      ) {
        graphError(
          'workspaceConflict',
          `Complete the Git operation at ${relative || '.'} before starting.`,
        );
      }
      const repo: TaskRepository = {
        path: relative,
        parent: parent?.path,
        name,
        url,
        baseCommit,
        branch,
        sourceBranch: branch,
        source: identity,
        checkout: identity,
      };
      record.graph!.repositories.push(repo);
      if (await this.git.hasTreeSubmodules(directory, baseCommit, signal)) {
        for (const child of await registeredSubmodules(this.git, directory, baseCommit, signal)) {
          await scan(repositoryPath(repo, child.path), repo, child.name, child.url);
        }
      }
    };
    record.graph = { mode: 'direct', repositories: [] };
    await scan('');
    await verifyGraph(this.git, record, signal, true);
  }

  private async checkIgnoredConflicts(
    directory: string,
    before: string,
    after: string,
    signal?: AbortSignal,
  ) {
    if (before === after) {
      return;
    }
    const changes = new Set<string>();
    await this.git.checkedRecords(
      ['diff', '--no-ext-diff', '--name-only', '--no-renames', '-z', before, after, '--'],
      directory,
      (record) => {
        changes.add(recordText(record));
      },
      signal,
    );
    let conflict: string | undefined;
    await this.git.checkedRecords(
      ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'],
      directory,
      (record) => {
        const name = recordText(record);
        if (
          [...changes].some(
            (changed) =>
              name === changed || name.startsWith(`${changed}/`) || changed.startsWith(`${name}/`),
          )
        ) {
          conflict = name;
        }
      },
      signal,
    );
    if (conflict) {
      graphError(
        'workspaceConflict',
        `The switch overlaps ignored file ${conflict} in ${directory}.`,
      );
    }
  }

  async direct(record: TaskGitWorkspace, signal?: AbortSignal) {
    const git = this.git;
    // Git leaves nested checkouts in place. A detached child can then be moved to the new pin.
    for (const repo of record.graph!.repositories) {
      const directory = repo.checkout!.directory;
      if (!sameGitIdentity(repo.checkout, await repositoryIdentity(git, directory, signal))) {
        graphError('workspaceChanged', `Checkout changed at ${repo.path || '.'}.`);
      }
      const head = await gitHead(git, directory, signal);
      const branch = await gitBranch(git, directory, signal);
      if (head === repo.baseCommit && branch === repo.branch) {
        continue;
      }
      if (head !== repo.previousHead || branch !== repo.previousBranch) {
        graphError('workspaceChanged', `Interrupted switch changed at ${repo.path || '.'}.`);
      }
      if (repo.branch) {
        await switchable(git, directory, repo.branch, signal);
        if (
          (await gitRef(git, directory, `refs/heads/${repo.branch}`, signal)) !== repo.baseCommit
        ) {
          graphError('workspaceChanged', `Target branch moved at ${repo.path || '.'}.`);
        }
      }
      const permitted = await gitlinks(git, directory, head, signal);
      let dirty = false;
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
          if (
            !permitted.has(recordText(entry.subarray(3))) ||
            entry.toString('ascii', 0, 2) !== ' M'
          ) {
            dirty = true;
          }
        },
        signal,
      );
      if (dirty) {
        graphError('dirtyRepository', `New changes were found at ${repo.path || '.'}.`);
      }
      await this.checkIgnoredConflicts(directory, head, repo.baseCommit, signal);
      await git.checkedLong(
        [
          'switch',
          '--no-guess',
          '--no-overwrite-ignore',
          ...(repo.branch ? ['--', repo.branch] : ['--detach', repo.baseCommit]),
        ],
        directory,
        signal,
      );
    }
    await verifyGraph(git, record, signal, true);
    for (const repo of record.graph!.repositories) {
      if (await git.hasChanges(repo.checkout!.directory, signal)) {
        graphError('dirtyRepository', `Repository is dirty at ${repo.path || '.'}.`);
      }
    }
  }
}
