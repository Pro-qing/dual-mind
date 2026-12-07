import { GraphPreparation } from './graphPreparation';
import {
  gitHead,
  gitBranch,
  gitRef,
  hasCommit,
  repositoryIdentity,
  verifyGraph,
  validGraph,
  switchable,
  repositoryForPath,
  relativeToRepository,
  optionalStat,
  type GitConfirmation,
} from './repositoryGraph';
import {
  graphRevision,
  repositoryFilePage,
  repositoryStatus,
  repositoryDiff,
  startingChanges,
} from './repositoryChanges';
import { TaskArtifacts } from './taskArtifacts';
import type { SavedArtifact } from '../shared/artifacts';
import {
  taskBranchSlug,
  taskBranchName,
  branchSuffixLengths,
  validManagedBranch,
  validCustomBranch,
  refsOverlap,
} from './branchNames';
import { OperationError } from '../shared/errors';
import { randomUUID, createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import * as path from 'node:path';
import type { GitStrategy, RepositoryInfo } from '../shared/model';
import type { StateStorage } from '../core/store';
import { checkGitCancellation, GitProcess, GitTaskError } from './process';
import { localPathKey, sameLocalPath } from './pathIdentity';
import { taskFileLimit } from '../shared/editor';
import {
  checkoutResources,
  liveRunOwner,
  releaseBranchReservation,
  reservedBranches,
  WorkspaceClaim,
} from './workspaceClaims';

export const taskGitStorageKey = 'dualMind.git.workspaces.v1';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type { TaskGitWorkspace } from '../shared/execution';
import type { TaskGitWorkspace } from '../shared/execution';
interface Registry {
  version: 1;
  entries: TaskGitWorkspace[];
}
interface Ports {
  state: StateStorage;
  folders(): readonly string[];
  storageRoot(): string | undefined;
  claimsRoot?(): string | undefined;
  trusted(): boolean;
  taskExists(taskId: string): Promise<boolean>;
  confirm?(confirmation: GitConfirmation): Promise<boolean>;
}
type RepositoryPaths = Pick<TaskGitWorkspace, 'repository' | 'commonDir'>;
type TaskSource = RepositoryPaths & { storage: string };
export interface TaskReader {
  commandDirectory(relativePath: string): Promise<string>;
  commandContext?(relativePath: string): Promise<{ directory: string; before: string }>;
  listFiles(): Promise<string[]>;
  filePage?(offset: number, limit: number): Promise<{ files: string[]; total: number }>;
  readFile(relativePath: string): Promise<string>;
  status(): Promise<string>;
  diff(): Promise<string>;
  fingerprint(): Promise<string>;
}
export interface TaskWriter extends TaskReader {
  writeFile(relativePath: string, contents: string): Promise<void>;
  deleteFile(relativePath: string): Promise<void>;
}
const queues = new Map<string, Promise<unknown>>();
export async function serialized<T>(key: string, action: () => Promise<T>): Promise<T> {
  const result = (queues.get(key) || Promise.resolve()).catch(() => undefined).then(action);
  queues.set(key, result);
  try {
    return await result;
  } finally {
    if (queues.get(key) === result) {
      queues.delete(key);
    }
  }
}
function fail(code: ConstructorParameters<typeof GitTaskError>[0], message: string): never {
  throw new GitTaskError(code, message);
}
function preparationFailed(error: unknown, message: string): never {
  if (error instanceof OperationError && error.code !== 'gitFailed') {
    throw error;
  }
  if (error instanceof GitTaskError) {
    throw new GitTaskError(error.code, message, error.diagnostic);
  }
  fail('gitFailed', message);
}
async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}
async function canonicalStorage(directory: string): Promise<string> {
  const existing = await optionalStat(directory);
  if (existing) {
    return realpath(directory);
  }
  return path.join(await canonicalStorage(path.dirname(directory)), path.basename(directory));
}
async function ensureDirectory(directory: string): Promise<void> {
  let current = path.parse(directory).root;
  for (const part of path.relative(current, directory).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      await mkdir(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }
    const stat = await lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      fail('invalidPath', 'Task storage must use ordinary directories without symbolic links.');
    }
  }
}
function within(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    !relative ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

function sameRepository(left: RepositoryPaths, right: RepositoryPaths): boolean {
  return (
    sameLocalPath(left.repository, right.repository) &&
    sameLocalPath(left.commonDir, right.commonDir)
  );
}

function managedDirectory(storage: string, recordedCommonDir: string, taskId: string): string {
  return path.join(
    storage,
    'task-worktrees',
    createHash('sha256').update(recordedCommonDir).digest('hex').slice(0, 16),
    taskId,
  );
}

function boundDirectory(source: TaskSource, record: TaskGitWorkspace): string {
  return (record.strategy?.mode ?? 'managed') === 'managed'
    ? managedDirectory(source.storage, record.commonDir, record.taskId)
    : source.repository;
}

/** Lazy host foundation. Nothing runs until prepare()/files() is explicitly called by the host. */
export class TaskWorkspaces {
  readonly artifacts: TaskArtifacts;
  private readonly graphPreparation: GraphPreparation;
  constructor(
    private readonly ports: Ports,
    private readonly git = new GitProcess(),
  ) {
    this.graphPreparation = new GraphPreparation(git, {
      ensureDirectory,
      save: (record, signal) => this.save(record, signal),
      confirm: ports.confirm,
    });
    this.artifacts = new TaskArtifacts(
      {
        state: ports.state,
        source: () => this.source(),
        registered: (id) => this.registered(id),
        ensureDirectory,
        savedDirectory: async (commonDir, id) =>
          managedDirectory((await this.source()).storage, commonDir, id),
        fingerprint: async (id) => (await this.files(id, 'reviewer')).fingerprint(),
        markCleaned: async (id, snapshotId) => {
          const record = await this.registered(id);
          await this.save({ ...record, lifecycle: 'cleaned', snapshotId });
          await releaseBranchReservation(this.claimsDirectory(), id);
        },
        prepareSnapshot: (id, name, saved, lease) =>
          this.prepare(id, { mode: 'managed' }, name, saved, undefined, lease),
        claim: (taskId) => this.claim(taskId),
      },
      git,
    );
  }
  private claimsDirectory() {
    const storage = this.ports.storageRoot();
    if (!storage) {
      throw new OperationError('executionStorageUnavailable');
    }
    return this.ports.claimsRoot?.() ?? path.join(storage, 'resource-claims');
  }
  claim(taskId: string, taskName = taskId, runId?: string) {
    const root = this.ports.storageRoot();
    return new WorkspaceClaim(this.claimsDirectory(), {
      taskId,
      taskName,
      runId,
      recoveryDirectory: runId && root ? path.join(root, 'recovery') : undefined,
    });
  }
  async hasLiveOwner(runId: string) {
    return Boolean(this.ports.storageRoot() && (await liveRunOwner(this.claimsDirectory(), runId)));
  }
  async claimBinding(lease: WorkspaceClaim, record: TaskGitWorkspace) {
    await lease.extend(checkoutResources(record));
  }
  /** Ownership check for lifecycle operations; execution binding remains stricter about HEAD. */
  async registered(taskId: string): Promise<TaskGitWorkspace> {
    const source = await this.source(taskId);
    const record = this.registry().entries.find((entry) => entry.taskId === taskId);
    if (
      !record ||
      record.phase !== 'ready' ||
      !sameRepository(record, source) ||
      !sameLocalPath(record.directory, boundDirectory(source, record))
    ) {
      throw new OperationError('workspaceChanged');
    }
    return structuredClone(record);
  }
  private async source(taskId?: string, signal?: AbortSignal): Promise<TaskSource> {
    checkGitCancellation(signal);
    if (!this.ports.trusted()) {
      fail('workspaceUntrusted', 'Trust this workspace before preparing development files.');
    }
    if (taskId !== undefined && (!uuid.test(taskId) || !(await this.ports.taskExists(taskId)))) {
      fail('taskNotFound', 'Save a task before preparing its development workspace.');
    }
    const folders = this.ports.folders();
    const storage = this.ports.storageRoot();
    if (folders.length !== 1 || !folders[0] || !storage) {
      fail(
        'workspaceUnsupported',
        'Open one local repository folder; multi-folder workspaces are not supported yet.',
      );
    }
    await this.git.version(signal);
    const folder = await realpath(folders[0]);
    const top = await this.git.run(['rev-parse', '--show-toplevel'], folder, signal);
    if (top.code) {
      fail(
        'notRepository',
        'This folder is not a working Git repository. Initialize and commit it manually first.',
      );
    }
    const repository = await realpath(top.stdout.trim());
    if (!sameLocalPath(folder, repository)) {
      fail('workspaceUnsupported', 'Open the Git repository root as the workspace folder.');
    }
    const commonDir = await realpath(
      path.resolve(
        repository,
        (await this.git.checked(['rev-parse', '--git-common-dir'], repository, signal)).trim(),
      ),
    );
    if ((await optionalStat(path.resolve(storage)))?.isSymbolicLink()) {
      fail('invalidPath', 'Task storage root is a symbolic link.');
    }
    const resolvedStorage = await canonicalStorage(path.resolve(storage));
    if (within(repository, resolvedStorage)) {
      fail('workspaceUnsupported', 'Task storage must be outside the source repository.');
    }
    return { repository, commonDir, storage: resolvedStorage };
  }
  async editorProject(taskId?: string): Promise<string> {
    return (await this.source(taskId)).repository;
  }
  async editorTaskDirectory(taskId: string): Promise<string> {
    const record = await this.registered(taskId);
    if (record.lifecycle === 'cleaned') {
      throw new OperationError('workspaceArchived');
    }
    await this.verify({ ...record, headCommit: undefined });
    return record.directory;
  }
  private registry(): Registry {
    const data = this.ports.state.get<Registry>(taskGitStorageKey, { version: 1, entries: [] });
    if (data?.version !== 1 || !Array.isArray(data.entries)) {
      fail('storageFailed', 'Invalid task Git registry; existing records were preserved.');
    }
    const ids = new Set<string>();
    for (const entry of data.entries) {
      if (
        !entry ||
        !uuid.test(entry.taskId) ||
        ids.has(entry.taskId) ||
        !['repository', 'commonDir', 'directory'].every(
          (key) =>
            typeof entry[key as keyof TaskGitWorkspace] === 'string' &&
            path.isAbsolute(entry[key as keyof TaskGitWorkspace] as string),
        ) ||
        typeof entry.sourceBranch !== 'string' ||
        !entry.sourceBranch ||
        !/^[0-9a-f]{40,64}$/.test(entry.baseCommit) ||
        (entry.strategy !== undefined &&
          !['managed', 'current', 'branch'].includes(entry.strategy.mode)) ||
        ((entry.strategy?.mode ?? 'managed') === 'managed'
          ? !validManagedBranch(entry)
          : entry.branchNaming !== undefined ||
            !entry.branch ||
            !sameLocalPath(entry.directory, entry.repository)) ||
        (entry.lifecycle !== undefined && entry.lifecycle !== 'cleaned') ||
        (entry.snapshotId !== undefined && !uuid.test(entry.snapshotId)) ||
        !['preparing', 'ready'].includes(entry.phase) ||
        !validGraph(entry)
      ) {
        fail('storageFailed', 'Invalid task Git registry; existing records were preserved.');
      }
      ids.add(entry.taskId);
    }
    return structuredClone(data);
  }
  private async save(record: TaskGitWorkspace, signal?: AbortSignal): Promise<void> {
    await serialized(`workspace-save:${this.ports.storageRoot()}`, async () => {
      checkGitCancellation(signal);
      const data = this.registry();
      data.entries = [
        ...data.entries.filter((entry) => entry.taskId !== record.taskId),
        structuredClone(record),
      ];
      try {
        await this.ports.state.update(taskGitStorageKey, data);
      } catch {
        fail(
          'storageFailed',
          `Cannot save task Git state. Preserve and inspect ${record.branch} at ${record.directory} before retrying.`,
        );
      }
    });
  }
  private async verify(record: TaskGitWorkspace, signal?: AbortSignal): Promise<void> {
    checkGitCancellation(signal);
    if (record.graph) {
      return verifyGraph(this.git, record, signal);
    }
    const directory = record.directory;
    if (
      !(await exists(directory)) ||
      (await lstat(directory)).isSymbolicLink() ||
      !sameLocalPath(await realpath(directory), directory)
    ) {
      fail(
        'workspaceChanged',
        `Task directory is missing or redirected: ${directory}. Nothing was reset or removed.`,
      );
    }
    const top = await this.git.run(['rev-parse', '--show-toplevel'], directory, signal);
    const common = await this.git.run(['rev-parse', '--git-common-dir'], directory, signal);
    const branch = await this.git.run(
      ['symbolic-ref', '--quiet', '--short', 'HEAD'],
      directory,
      signal,
    );
    if (
      top.code ||
      common.code ||
      branch.code ||
      !sameLocalPath(path.resolve(top.stdout.trim()), directory) ||
      !sameLocalPath(
        await realpath(path.resolve(directory, common.stdout.trim())),
        record.commonDir,
      ) ||
      branch.stdout.trim() !== record.branch
    ) {
      fail('workspaceChanged', `Task Git ownership changed at ${directory}; inspect it manually.`);
    }
    if (
      record.headCommit &&
      (await this.git.checked(['rev-parse', 'HEAD'], directory, signal)).trim() !==
        record.headCommit
    ) {
      fail(
        'workspaceChanged',
        `Execution HEAD changed at ${directory}; start a new execution after handling changes.`,
      );
    }
    const ancestry = await this.git.run(
      ['merge-base', '--is-ancestor', record.baseCommit, 'HEAD'],
      directory,
      signal,
    );
    if (ancestry.code) {
      fail(
        'workspaceChanged',
        `Task history no longer descends from its baseline at ${directory}.`,
      );
    }
    const registered = (
      await this.git.checked(['worktree', 'list', '--porcelain'], directory, signal)
    ).split('\n\n');
    if (
      !registered.some(
        (block) =>
          block
            .split('\n')
            .some(
              (line) =>
                line.startsWith('worktree ') &&
                sameLocalPath(path.resolve(line.slice(9)), directory),
            ) && block.split('\n').includes(`branch refs/heads/${record.branch}`),
      )
    ) {
      fail('workspaceChanged', `Git no longer registers the task directory ${directory}.`);
    }
  }
  preparedTaskIds(): string[] {
    return this.registry().entries.map((entry) => entry.taskId);
  }
  assertStrategy(taskId: string, strategy?: GitStrategy): void {
    const record = this.registry().entries.find((entry) => entry.taskId === taskId);
    if (
      record &&
      strategy &&
      JSON.stringify(record.strategy ?? { mode: 'managed' }) !== JSON.stringify(strategy)
    ) {
      fail(
        'workspaceConflict',
        'Development strategy is locked after preparation; create a new task to change it.',
      );
    }
  }
  async branches(): Promise<RepositoryInfo> {
    const { repository } = await this.source();
    const current = await this.git.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], repository);
    const commits: NonNullable<RepositoryInfo['commits']> = [];
    const headCommit = await gitHead(this.git, repository);
    await this.git.checkedRecords(
      ['log', '-z', '-30', '--format=%H%x09%s', headCommit, '--'],
      repository,
      (entry) => {
        const tab = entry.indexOf(9);
        commits.push({
          id: entry.toString('ascii', 0, tab),
          subject: entry.toString('utf8', tab + 1),
        });
      },
    );
    return {
      commits,
      headCommit,
      branchHeads: Object.fromEntries(
        (
          await this.git.checked(
            ['for-each-ref', '--format=%(refname:strip=2) %(objectname)', 'refs/heads/'],
            repository,
          )
        )
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => line.split(' ')),
      ),
      dirty: await this.git.hasChanges(repository),
      currentBranch: current.stdout.trim(),
      branches: (
        await this.git.checked(
          ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/'],
          repository,
        )
      )
        .trim()
        .split('\n')
        .filter(Boolean),
    };
  }
  async resolveBase(hash: string): Promise<string> {
    if (typeof hash !== 'string' || !/^[a-f0-9]{4,64}$/i.test(hash)) {
      fail('workspaceConflict', 'Enter a valid local commit ID.');
    }
    const { repository } = await this.source();
    const matches = (
      await this.git.checked(['rev-parse', `--disambiguate=${hash.toLowerCase()}`], repository)
    )
      .trim()
      .split('\n')
      .filter(Boolean);
    if (matches.length !== 1 || !(await hasCommit(this.git, repository, matches[0]))) {
      fail('workspaceConflict', 'Choose a commit ID that uniquely identifies a local commit.');
    }
    return matches[0];
  }
  async validateStrategy(strategy: GitStrategy | undefined, taskId?: string) {
    if (strategy?.mode !== 'managed' || (taskId && this.preparedTaskIds().includes(taskId))) {
      return;
    }
    if (strategy.branchName === undefined && !strategy.baseCommit) {
      return;
    }
    const source = await this.source();
    if (strategy.branchName !== undefined) {
      await this.assertBranchAvailable(source, strategy.branchName);
    }
    if (
      strategy.baseCommit &&
      !(await hasCommit(this.git, source.repository, strategy.baseCommit))
    ) {
      fail('workspaceConflict', 'The selected local commit is unavailable.');
    }
  }
  private async assertBranchAvailable(source: RepositoryPaths, name: string, signal?: AbortSignal) {
    if (
      !validCustomBranch(name) ||
      (await this.git.run(['check-ref-format', '--branch', name], source.repository, signal)).code
    ) {
      fail('workspaceConflict', 'Enter a valid new Git branch name.');
    }
    const conflict = (await this.occupiedBranches(source, signal)).find((branch) =>
      refsOverlap(branch, name),
    );
    if (conflict) {
      fail('workspaceConflict', `Branch ${name} conflicts with ${conflict}.`);
    }
  }
  private async occupiedBranches(source: RepositoryPaths, signal?: AbortSignal) {
    const branches = (
      await this.git.checked(
        ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/'],
        source.repository,
        signal,
      )
    )
      .trim()
      .split('\n');
    const registered = this.registry().entries.filter(
      (entry) =>
        entry.strategy?.mode === 'managed' &&
        entry.lifecycle !== 'cleaned' &&
        sameLocalPath(entry.commonDir, source.commonDir),
    );
    const reserved = await reservedBranches(this.claimsDirectory(), source.commonDir);
    return [...branches, ...registered.map((entry) => entry.branch), ...reserved];
  }
  async binding(
    taskId: string,
    expected?: TaskGitWorkspace,
    signal?: AbortSignal,
  ): Promise<TaskGitWorkspace> {
    const source = await this.source(taskId, signal);
    const registered = this.registry().entries.find((entry) => entry.taskId === taskId);
    const record = expected ?? registered;
    if (registered?.lifecycle === 'cleaned') {
      throw new OperationError('workspaceArchived');
    }
    if (
      !record ||
      !registered ||
      record.taskId !== taskId ||
      record.phase !== 'ready' ||
      !sameRepository(record, source) ||
      !sameRepository(registered, source) ||
      !sameLocalPath(record.directory, registered.directory) ||
      record.branch !== registered.branch ||
      JSON.stringify(record.graph) !== JSON.stringify(registered.graph) ||
      JSON.stringify(record.branchNaming) !== JSON.stringify(registered.branchNaming) ||
      JSON.stringify(record.strategy ?? { mode: 'managed' }) !==
        JSON.stringify(registered.strategy ?? { mode: 'managed' })
    ) {
      fail('workspaceChanged', 'Task directory binding is unavailable or changed.');
    }
    if (!sameLocalPath(record.directory, boundDirectory(source, registered))) {
      fail('workspaceChanged', 'Task directory changed.');
    }
    await this.verify(record, signal);
    return structuredClone(record);
  }
  private async prepareDirect(
    taskId: string,
    strategy: GitStrategy,
    source: RepositoryPaths,
    signal?: AbortSignal,
    lease?: WorkspaceClaim,
  ): Promise<TaskGitWorkspace> {
    const repository = source.repository;
    const previous = this.registry().entries.find((entry) => entry.taskId === taskId);
    if (
      previous &&
      (!sameRepository(previous, source) || !sameLocalPath(previous.directory, repository))
    ) {
      fail(
        'workspaceConflict',
        `Task is already bound to ${previous.directory}; it cannot be moved automatically.`,
      );
    }
    const head = await this.git.run(['rev-parse', '--verify', 'HEAD^{commit}'], repository, signal);
    if (head.code) {
      fail('noCommit', 'Commit the repository before preparing a task.');
    }
    const current = await gitBranch(this.git, repository, signal);
    const currentHead = head.stdout.trim();
    const branch = strategy.mode === 'branch' ? strategy.branch : current;
    await lease?.extend([
      { directory: repository },
      ...(branch ? [{ commonDir: source.commonDir, ref: `refs/heads/${branch}` }] : []),
    ]);
    if (previous?.graph?.mode === 'direct' && previous.phase === 'preparing') {
      await lease?.extend(checkoutResources(previous));
      await this.graphPreparation.direct(previous, signal);
      previous.phase = 'ready';
      await this.save(previous, signal);
      return this.executionBinding(previous, signal);
    }
    if (
      branch &&
      (branch.startsWith('-') ||
        (await this.git.run(['check-ref-format', `refs/heads/${branch}`], repository, signal)).code)
    ) {
      fail('workspaceConflict', 'Choose a valid existing local branch.');
    }
    const baseCommit =
      branch && branch !== current
        ? await gitRef(this.git, repository, `refs/heads/${branch}^{commit}`, signal)
        : currentHead;
    if (!baseCommit) {
      fail('workspaceConflict', 'Choose a valid existing local branch.');
    }
    if (
      previous?.phase === 'preparing' &&
      (previous.branch !== (branch ?? '(detached HEAD)') ||
        previous.baseCommit !== baseCommit ||
        ![previous.sourceBranch, previous.branch].includes(current ?? '(detached HEAD)'))
    ) {
      fail(
        'workspaceChanged',
        `Interrupted preparation no longer matches ${previous.branch} at ${previous.directory}.`,
      );
    }
    if (
      previous?.phase === 'preparing' &&
      !previous.graph &&
      previous.sourceBranch !== previous.branch &&
      current === previous.branch
    ) {
      if (await this.git.hasChanges(repository, signal)) {
        fail('dirtyRepository', 'Interrupted branch preparation requires a clean checkout.');
      }
      await this.verify(previous, signal);
      await lease?.extend(checkoutResources(previous));
      previous.phase = 'ready';
      await this.save(previous, signal);
      return this.executionBinding(previous, signal);
    }
    const record: TaskGitWorkspace = {
      taskId,
      strategy,
      repository,
      commonDir: source.commonDir,
      directory: repository,
      branch: branch ?? '(detached HEAD)',
      sourceBranch: current ?? '(detached HEAD)',
      baseCommit,
      headCommit: baseCommit,
      phase: 'preparing',
    };
    if (branch === current) {
      await this.graphPreparation.inPlace(record, signal);
      record.startingChanges = await startingChanges(this.git, record, signal);
      await verifyGraph(this.git, record, signal, true);
    } else if (
      !current ||
      (await this.git.hasTreeSubmodules(repository, baseCommit, signal)) ||
      (await this.git.hasTreeSubmodules(repository, currentHead, signal))
    ) {
      record.graph = { mode: 'direct', repositories: [] };
      await this.graphPreparation.directPlan(record, currentHead, current, signal);
      await lease?.extend(checkoutResources(record));
      await this.graphPreparation.direct(record, signal);
    } else {
      const clean = async () => {
        if (await this.git.hasChanges(repository, signal)) {
          fail('dirtyRepository', 'Every direct execution requires a clean directory.');
        }
      };
      await clean();
      await switchable(this.git, repository, branch!, signal);
      if (
        branch !== current &&
        previous?.phase !== 'preparing' &&
        this.ports.confirm &&
        !(await this.ports.confirm({
          kind: 'switchRepositories',
          repositories: [{ path: '', commit: baseCommit, branch }],
        }))
      ) {
        fail('executionStopped', 'Branch switch was cancelled.');
      }
      if (
        (await gitBranch(this.git, repository, signal)) !== current ||
        (await gitHead(this.git, repository, signal)) !== currentHead ||
        (await gitRef(this.git, repository, `refs/heads/${branch}^{commit}`, signal)) !== baseCommit
      ) {
        fail(
          'workspaceChanged',
          'The checkout or target changed after preview. Refresh and retry.',
        );
      }
      await clean();
      await switchable(this.git, repository, branch!, signal);
      await this.save(record, signal);
      if (branch !== current) {
        try {
          await this.git.checked(
            ['switch', '--no-guess', '--no-overwrite-ignore', '--', branch!],
            repository,
            signal,
          );
        } catch (error) {
          preparationFailed(
            error,
            'Cannot switch branches. Check ignored-file conflicts and branch occupancy. The preparation record was retained.',
          );
        }
      }
      await clean();
      await this.verify(record, signal);
    }
    await lease?.extend(checkoutResources(record));
    record.phase = 'ready';
    await this.save(record, signal);
    return this.executionBinding(record, signal);
  }
  private async executionBinding(
    record: TaskGitWorkspace,
    signal?: AbortSignal,
  ): Promise<TaskGitWorkspace> {
    if (!record.graph) {
      return structuredClone(record);
    }
    const heads = await Promise.all(
      record.graph.repositories.map(
        async (repo) =>
          [repo.path, await gitHead(this.git, repo.checkout!.directory, signal)] as const,
      ),
    );
    return { ...structuredClone(record), repositoryHeads: Object.fromEntries(heads) };
  }
  async prepare(
    taskId: string,
    strategy?: GitStrategy,
    taskName = 'task',
    snapshot?: SavedArtifact,
    signal?: AbortSignal,
    runClaim?: WorkspaceClaim,
  ): Promise<TaskGitWorkspace> {
    const source = await this.source(taskId, signal);
    const lease = runClaim ?? this.claim(taskId, taskName);
    try {
      return await serialized(`workspace:${localPathKey(source.storage)}:${taskId}`, async () => {
        checkGitCancellation(signal);
        // Recheck task/trust after waiting, before any filesystem or Git mutation.
        if (!this.ports.trusted() || !(await this.ports.taskExists(taskId))) {
          fail('accessDenied', 'Task or workspace access changed while preparing.');
        }
        this.assertStrategy(taskId, strategy);
        if (
          this.registry().entries.find((entry) => entry.taskId === taskId)?.lifecycle === 'cleaned'
        ) {
          throw new OperationError('workspaceArchived');
        }
        const selected = strategy ??
          this.registry().entries.find((entry) => entry.taskId === taskId)?.strategy ?? {
            mode: 'managed' as const,
          };
        if (selected.mode !== 'managed') {
          return this.prepareDirect(taskId, selected, source, signal, lease);
        }
        let record = this.registry().entries.find((entry) => entry.taskId === taskId);
        if (
          record &&
          (!sameRepository(record, source) ||
            !sameLocalPath(record.directory, boundDirectory(source, record)))
        ) {
          fail(
            'workspaceConflict',
            `The task is already bound to ${record.directory}; it cannot be rebound automatically.`,
          );
        }
        const directory =
          record?.directory ?? managedDirectory(source.storage, source.commonDir, taskId);
        await lease.extend(record ? checkoutResources(record) : [{ directory }]);
        if (snapshot && record && record.snapshotId !== snapshot.id) {
          throw new OperationError('artifactChanged');
        }
        if (record?.graph && record.phase === 'preparing') {
          if (selected.branchName) {
            await lease.reserve({
              commonDir: source.commonDir,
              ref: `refs/heads/${record.branch}`,
            });
          }
          await this.graphPreparation.isolated(record, snapshot, signal);
          record.phase = 'ready';
          await this.save(record, signal);
          return this.executionBinding({ ...record, headCommit: record.baseCommit }, signal);
        }
        if (record && (await exists(directory))) {
          await this.verify(record, signal);
          const headCommit = (
            await this.git.checked(['rev-parse', 'HEAD'], directory, signal)
          ).trim();
          // A partial checkout is never promoted to ready automatically.
          if (
            record.phase === 'preparing' &&
            (headCommit !== record.baseCommit || (await this.git.hasChanges(directory, signal)))
          ) {
            fail(
              'workspaceChanged',
              `Interrupted preparation has changes at ${directory}; inspect it manually before retrying.`,
            );
          }
          record.phase = 'ready';
          await this.save(record, signal);
          return this.executionBinding({ ...record, headCommit }, signal);
        }
        if (record?.phase === 'ready') {
          fail(
            'workspaceChanged',
            `Task directory was removed: ${directory}. It will not be recreated automatically.`,
          );
        }
        const head = await this.git.run(
          ['rev-parse', '--verify', 'HEAD^{commit}'],
          source.repository,
          signal,
        );
        if (head.code) {
          fail('noCommit', 'Commit the repository before preparing a task.');
        }
        const branch = await this.git.run(
          ['symbolic-ref', '--quiet', '--short', 'HEAD'],
          source.repository,
          signal,
        );
        const baseBranch =
          snapshot?.sourceBranch ??
          selected.baseBranch ??
          (branch.code ? '(detached HEAD)' : branch.stdout.trim());
        if (
          selected.baseBranch &&
          (selected.baseBranch.startsWith('-') ||
            (
              await this.git.run(
                ['check-ref-format', `refs/heads/${selected.baseBranch}`],
                source.repository,
                signal,
              )
            ).code)
        ) {
          fail('workspaceConflict', 'Choose a valid existing local base branch.');
        }
        if (
          snapshot &&
          (!sameRepository(snapshot, source) ||
            snapshot.headRef !== `refs/dualmind/snapshots/${snapshot.id}/head`)
        ) {
          throw new OperationError('artifactChanged');
        }
        const base =
          record?.baseCommit ??
          snapshot?.head ??
          selected.baseCommit ??
          (selected.baseBranch
            ? await gitRef(
                this.git,
                source.repository,
                `refs/heads/${selected.baseBranch}^{commit}`,
                signal,
              )
            : head.stdout.trim());
        if (!base) {
          fail('workspaceConflict', 'The selected local base branch no longer exists.');
        }
        if (selected.baseCommit && !(await hasCommit(this.git, source.repository, base, signal))) {
          fail('workspaceConflict', 'The selected local commit is unavailable.');
        }
        if (
          snapshot &&
          !snapshot.repositories &&
          (await gitRef(this.git, source.repository, `${snapshot.headRef}^{commit}`, signal)) !==
            base
        ) {
          throw new OperationError('artifactChanged');
        }
        const isolated =
          Boolean(snapshot?.repositories) ||
          (await this.git.hasTreeSubmodules(source.repository, base, signal));
        if (!record) {
          if (await exists(directory)) {
            fail('workspaceConflict', `Unregistered task directory already exists: ${directory}.`);
          }
          const slug = taskBranchSlug(taskName);
          let selectedBranch: { branch: string; suffixLength: 8 | 12 | 32 } | undefined;
          const customName = selected.branchName;
          if (customName !== undefined) {
            await this.assertBranchAvailable(source, customName, signal);
          }
          const occupied =
            customName === undefined ? await this.occupiedBranches(source, signal) : [];
          for (const suffixLength of customName === undefined ? branchSuffixLengths : []) {
            const candidate = taskBranchName(taskId, slug, suffixLength);
            const conflict = occupied.find((name) => refsOverlap(candidate, name));
            if (!conflict) {
              selectedBranch = { branch: candidate, suffixLength };
              break;
            }
            if (candidate.startsWith(`${conflict}/`)) {
              fail('workspaceConflict', `Branch ${candidate} conflicts with ${conflict}.`);
            }
          }
          if (!selectedBranch && customName === undefined) {
            fail(
              'workspaceConflict',
              `All generated branch names are occupied for task ${taskId}.`,
            );
          }
          record = {
            taskId,
            repository: source.repository,
            commonDir: source.commonDir,
            directory,
            branch: customName ?? selectedBranch!.branch,
            ...(selectedBranch
              ? { branchNaming: { version: 2, slug, suffixLength: selectedBranch.suffixLength } }
              : {}),
            strategy: selected,
            ...(snapshot ? { snapshotId: snapshot.id } : {}),
            sourceBranch: baseBranch,
            baseCommit: base,
            ...(isolated
              ? {
                  graph: {
                    mode: 'isolated',
                    repositories: [
                      {
                        path: '',
                        baseCommit: base,
                        source: await repositoryIdentity(this.git, source.repository, signal),
                        sourceBranch: baseBranch,
                      },
                    ],
                  },
                }
              : {}),
            phase: 'preparing',
          };
          await lease.extend([{ commonDir: source.commonDir, ref: `refs/heads/${record.branch}` }]);
          if (
            (await exists(directory)) ||
            (
              await this.git.run(
                ['show-ref', '--verify', '--quiet', `refs/heads/${record.branch}`],
                source.repository,
                signal,
              )
            ).code !== 1
          ) {
            fail(
              'workspaceConflict',
              `Unregistered branch or directory already exists: ${record.branch}, ${directory}.`,
            );
          }
          if (record.graph && (await exists(`${directory}.git-data`))) {
            fail(
              'workspaceConflict',
              `Unregistered task Git data already exists: ${directory}.git-data.`,
            );
          }
          await this.save(record, signal);
          if (record.graph && customName) {
            await lease.reserve({
              commonDir: source.commonDir,
              ref: `refs/heads/${record.branch}`,
            });
          }
          if (record.graph) {
            await this.graphPreparation.isolated(record, snapshot, signal);
            record.phase = 'ready';
            await this.save(record, signal);
            return this.executionBinding({ ...record, headCommit: record.baseCommit }, signal);
          }
        } else if (
          (
            await this.git.run(
              ['show-ref', '--verify', '--quiet', `refs/heads/${record.branch}`],
              source.repository,
              signal,
            )
          ).code !== 1
        ) {
          fail(
            'workspaceConflict',
            `Preparation left branch ${record.branch} without its directory ${directory}; inspect it manually.`,
          );
        }
        const parentDirectory = path.dirname(directory);
        checkGitCancellation(signal);
        await ensureDirectory(parentDirectory);
        const realParent = await realpath(parentDirectory);
        if (!sameLocalPath(realParent, parentDirectory) || within(source.repository, realParent)) {
          fail(
            'invalidPath',
            'Task storage contains a symbolic link or redirects into the source repository.',
          );
        }
        try {
          await this.git.checked(
            [
              'worktree',
              'add',
              '--no-track',
              '-b',
              record.branch,
              '--',
              directory,
              record.baseCommit,
            ],
            source.repository,
            signal,
          );
        } catch (error) {
          preparationFailed(
            error,
            'Git could not create the task worktree. Inspect the retained resources and preparation record before retrying.',
          );
        }
        await this.verify(record, signal);
        const headCommit = (
          await this.git.checked(['rev-parse', 'HEAD'], directory, signal)
        ).trim();
        record.phase = 'ready';
        await this.save(record, signal);
        return { ...structuredClone(record), headCommit };
      });
    } finally {
      if (!runClaim) {
        await lease.release();
      }
    }
  }
  files(
    taskId: string,
    role: 'worker',
    expected?: TaskGitWorkspace,
    signal?: AbortSignal,
  ): Promise<TaskWriter>;
  files(
    taskId: string,
    role: 'reviewer',
    expected?: TaskGitWorkspace,
    signal?: AbortSignal,
  ): Promise<TaskReader>;
  async files(
    taskId: string,
    role: 'worker' | 'reviewer',
    expected?: TaskGitWorkspace,
    signal?: AbortSignal,
  ): Promise<TaskReader | TaskWriter> {
    if (role !== 'worker' && role !== 'reviewer') {
      fail('accessDenied', 'Unknown task role.');
    }
    const record = await this.binding(taskId, expected, signal);
    const registration = JSON.stringify(
      this.registry().entries.find((entry) => entry.taskId === taskId),
    );
    const guard = async () => {
      const folders = this.ports.folders();
      if (
        !this.ports.trusted() ||
        !(await this.ports.taskExists(taskId)) ||
        folders.length !== 1 ||
        !folders[0] ||
        !sameLocalPath(await realpath(folders[0]), record.repository)
      ) {
        fail(
          'accessDenied',
          'Task access or workspace binding changed; obtain a new role interface.',
        );
      }
      if (
        JSON.stringify(this.registry().entries.find((entry) => entry.taskId === taskId)) !==
        registration
      ) {
        fail(
          'workspaceChanged',
          'The task was prepared again. Obtain an interface for the new binding.',
        );
      }
      await this.verify(record, signal);
    };
    const startingDirectory = (relative: string) => {
      const owner = record.graph && repositoryForPath(record.graph.repositories, relative);
      return owner && owner.path
        ? { base: owner.checkout!.directory, relative: relativeToRepository(owner, relative) }
        : { base: record.directory, relative };
    };
    const assertOwnedChild = async (directory: string) => {
      if (await optionalStat(path.join(directory, '.git'))) {
        fail('invalidPath', 'The path enters a Git repository outside this task binding.');
      }
    };
    const safePath = async (relative: string, writing = false): Promise<string> => {
      if (
        !relative ||
        relative.includes('\0') ||
        relative.includes('\\') ||
        path.isAbsolute(relative) ||
        path.win32.isAbsolute(relative)
      ) {
        fail('invalidPath', 'Use a relative task file path.');
      }
      const parts = relative.split('/');
      if (
        parts.some(
          (part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git',
        )
      ) {
        fail('invalidPath', 'Git metadata and traversing paths are not accessible.');
      }
      const owner = startingDirectory(relative);
      if (!owner.relative) {
        fail('invalidPath', 'Use a file inside the repository.');
      }
      let target = owner.base;
      const components = owner.relative.split('/');
      for (const [index, part] of components.entries()) {
        target = path.join(target, part);
        try {
          const stat = await lstat(target);
          if (
            stat.isSymbolicLink() ||
            (index < components.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink > 1)
          ) {
            fail(
              'invalidPath',
              'Only regular task files without symbolic or hard links are accessible.',
            );
          }
          if (index < components.length - 1) {
            await assertOwnedChild(target);
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT' && writing) {
            if (index < components.length - 1) {
              await ensureDirectory(target);
            }
            continue;
          }
          throw error;
        }
      }
      return target;
    };
    const commandDirectory = async (relative: string) => {
      if (
        !relative ||
        relative.includes('\0') ||
        relative.includes('\\') ||
        path.isAbsolute(relative) ||
        path.win32.isAbsolute(relative)
      ) {
        throw new OperationError('commandDirectoryInvalid');
      }
      const parts = relative === '.' ? [] : relative.split('/');
      if (
        parts.some(
          (part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git',
        )
      ) {
        throw new OperationError('commandDirectoryInvalid');
      }
      const owner = startingDirectory(relative === '.' ? '' : relative);
      let directory = owner.base;
      for (const part of owner.relative ? owner.relative.split('/') : []) {
        directory = path.join(directory, part);
        const stat = await lstat(directory).catch(() => undefined);
        if (!stat?.isDirectory() || stat.isSymbolicLink()) {
          throw new OperationError('commandDirectoryInvalid');
        }
        await assertOwnedChild(directory);
      }
      return directory;
    };
    const reader: TaskReader = {
      commandDirectory: async (relative) => {
        await guard();
        return commandDirectory(relative);
      },
      commandContext: async (relative) => {
        await guard();
        const before = await graphRevision(this.git, record, signal);
        return { before, directory: await commandDirectory(relative) };
      },
      fingerprint: async () => {
        await guard();
        return graphRevision(this.git, record, signal);
      },
      filePage: async (offset, limit) => {
        await guard();
        return repositoryFilePage(this.git, record, offset, limit, signal);
      },
      listFiles: async () => {
        await guard();
        return (await repositoryFilePage(this.git, record, 0, Infinity, signal)).files;
      },
      readFile: async (relative) => {
        await guard();
        const file = await open(
          await safePath(relative),
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.nlink > 1) {
            fail('invalidPath', 'Only regular task files are readable.');
          }
          const buffer = Buffer.alloc(taskFileLimit + 1);
          let length = 0;
          while (length < buffer.length) {
            const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
            if (!bytesRead) {
              break;
            }
            length += bytesRead;
          }
          if (length > taskFileLimit) {
            fail('outputTooLarge', 'Task file exceeds 2 MiB; no partial contents were returned.');
          }
          return buffer.subarray(0, length).toString('utf8');
        } finally {
          await file.close();
        }
      },
      status: async () => {
        await guard();
        return repositoryStatus(this.git, record, signal);
      },
      diff: async () => {
        await guard();
        return repositoryDiff(this.git, record, signal);
      },
    };
    if (role === 'reviewer') {
      return Object.freeze(reader);
    }
    return Object.freeze({
      ...reader,
      writeFile: async (relative: string, contents: string) => {
        await guard();
        if (typeof contents !== 'string' || Buffer.byteLength(contents) > taskFileLimit) {
          fail('outputTooLarge', 'Task writes are limited to 2 MiB.');
        }
        const target = await safePath(relative, true);
        const temporary = path.join(path.dirname(target), `.dualmind-${randomUUID()}.tmp`);
        const mode = await lstat(target)
          .then((stat) => stat.mode & 0o777)
          .catch(() => 0o600);
        const file = await open(
          temporary,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          mode,
        );
        try {
          await file.writeFile(contents, 'utf8');
          await file.sync();
          await file.close();
          await guard();
          await safePath(relative, true);
          await rename(temporary, target);
        } finally {
          await file.close().catch(() => undefined);
          await unlink(temporary).catch(() => undefined);
        }
      },
      deleteFile: async (relative: string) => {
        await guard();
        await unlink(await safePath(relative));
      },
    });
  }
}
