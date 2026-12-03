import * as path from 'node:path';
import {
  artifactPageSize,
  type ArtifactRepository,
  type TaskArtifactStatus,
} from '../shared/artifacts';
import type { TaskGitWorkspace } from '../shared/execution';
import { OperationError } from '../shared/errors';
import { artifactHash } from './artifactFiles';
import {
  artifactChanges,
  captureGraph,
  captureRepository,
  type RepositoryDelta,
} from './repositoryChanges';
import {
  gitHead,
  gitRef,
  gitlinks,
  recordText,
  registeredSubmodules,
  relativeToRepository,
  repositoryIdentity,
  repositoryPath,
  sameGitIdentity,
  verifyGraph,
} from './repositoryGraph';
import {
  checkArtifactToken,
  graphManaged,
  graphMergeActive,
  type GraphArtifactContext,
} from './graphArtifactState';

export function graphArtifactToken(record: TaskGitWorkspace, revision: string) {
  return artifactHash({ taskId: record.taskId, directory: record.directory, revision });
}

export async function graphCurrent(context: GraphArtifactContext, ignored = false) {
  await verifyGraph(context.git, { ...context.record, headCommit: undefined });
  return captureGraph(context.git, context.record, undefined, ignored);
}

export async function verifyRepositoryLayout(
  context: GraphArtifactContext,
  delta: RepositoryDelta,
  commit: string,
) {
  const expected = context.record.graph!.repositories.filter(
    (repo) => repo.parent === delta.repo.path,
  );
  const links = await registeredSubmodules(context.git, delta.directory, commit);
  if (
    links.length !== expected.length ||
    expected.some(
      (child) =>
        !links.some(
          (link) =>
            relativeToRepository(delta.repo, child.path) === link.path &&
            child.url === link.url &&
            child.name === link.name,
        ),
    )
  ) {
    throw new OperationError('submoduleLayoutChanged');
  }
  return links;
}

export async function graphBranchHeads(context: GraphArtifactContext, delta: RepositoryDelta) {
  const { git } = context;
  const source = delta.repo.source;
  let directory: string | undefined;
  if (source && sameGitIdentity(source, await repositoryIdentity(git, source.directory))) {
    directory = source.directory;
  } else if (delta.repo.localGitDir) {
    const metadata = delta.repo.localGitDir;
    if ((await git.run(['rev-parse', '--absolute-git-dir'], metadata)).stdout.trim() === metadata) {
      directory = metadata;
    }
  }
  if (!directory) {
    return {};
  }
  const heads: Record<string, string> = Object.create(null);
  for (const line of (
    await git.checked(
      ['for-each-ref', '--format=%(objectname) %(refname:strip=2)', 'refs/heads/'],
      directory,
    )
  )
    .trim()
    .split('\n')
    .filter(Boolean)) {
    const space = line.indexOf(' ');
    heads[line.slice(space + 1)] = line.slice(0, space);
  }
  return heads;
}

export async function inspectGraph(context: GraphArtifactContext): Promise<TaskArtifactStatus> {
  const { entry, record } = context;
  const cleaned = record.lifecycle === 'cleaned' || entry.graphCleanup?.stage === 'cleaned';
  const removing = entry.graphCleanup?.stage === 'removing';
  const state = cleaned || removing ? undefined : await graphCurrent(context);
  const repositories: ArtifactRepository[] = [];
  for (const delta of state?.deltas ?? []) {
    const changes = artifactChanges(record, delta);
    repositories.push({
      path: delta.repo.path,
      baseCommit: delta.repo.baseCommit,
      head: delta.head,
      sourceBranch: delta.repo.sourceBranch,
      branchHeads: {},
      needsMerge: delta.head !== delta.repo.baseCommit,
      changes: changes.slice(0, artifactPageSize),
      changeCount: changes.length,
    });
  }
  const accepted = Boolean(state && entry.accepted?.revision === state.revision);
  if (accepted && record.graph?.mode === 'isolated' && !graphMergeActive(entry)) {
    for (const delta of state!.deltas) {
      const repo = repositories.find((item) => item.path === delta.repo.path)!;
      if (repo.needsMerge) {
        repo.branchHeads = await graphBranchHeads(context, delta);
      }
    }
  }
  const changes =
    state?.deltas.flatMap((delta) =>
      delta.changes
        .slice(0, artifactPageSize)
        .map((change) => ({ ...change, path: repositoryPath(delta.repo, change.path) })),
    ) ?? [];
  const dirty = state?.deltas.some(
    (delta) =>
      delta.changes.some((item) => item.status.length === 2) ||
      delta.changes.some((item) => item.gitlink && item.after !== item.index),
  );
  return {
    taskId: record.taskId,
    managed: record.graph?.mode === 'isolated',
    directory: record.directory,
    branch: record.branch,
    sourceBranch: record.sourceBranch,
    baseCommit: record.baseCommit,
    head: state?.deltas[0].head ?? entry.graphCommit?.result ?? record.baseCommit,
    repositories,
    changes: dirty ? 'dirty' : '',
    changedFiles: changes,
    files: changes.map((item) => item.path),
    excluded: context.snapshot(entry.graphCleanup?.snapshotId ?? '')?.excluded ?? [],
    missingDirectory: cleaned,
    accepted,
    acceptedRunId: entry.accepted?.runId,
    token: state ? graphArtifactToken(record, state.revision) : (entry.graphCleanup?.token ?? ''),
    state: cleaned
      ? 'cleaned'
      : entry.graphMerge?.state === 'conflicted'
        ? 'conflicted'
        : entry.graphMerge?.state === 'integrated' && entry.graphMerge.revision === state?.revision
          ? 'integrated'
          : entry.graphCommit?.result && !dirty
            ? 'committed'
            : 'ready',
    restore: entry.restore,
    commitOperationId:
      entry.graphCommit && !entry.graphCommit.result ? entry.graphCommit.id : undefined,
    pendingCommitMessage:
      entry.graphCommit && !entry.graphCommit.result ? entry.graphCommit.message : undefined,
    cleanupOperationId: !cleaned ? entry.graphCleanup?.id : undefined,
    snapshotId: cleaned ? entry.graphCleanup?.snapshotId : undefined,
    repositoryMerge: entry.graphMerge,
  };
}

export async function acceptGraph(context: GraphArtifactContext, runId: string, revision: string) {
  const { entry } = context;
  const state = await graphCurrent(context);
  checkArtifactToken(state.revision, revision);
  entry.accepted = {
    runId,
    revision,
    content: artifactHash(state.deltas.map((delta) => delta.content)),
  };
  await context.save();
}

export async function commitGraph(
  context: GraphArtifactContext,
  operationId: string,
  token: string,
  message: string,
) {
  const { git, record, entry } = context;
  graphManaged(record);
  if (graphMergeActive(entry) || entry.graphCleanup || (entry.restore && !entry.restore.complete)) {
    throw new OperationError('artifactBusy');
  }
  if (entry.graphCommit?.id === operationId && entry.graphCommit.result) {
    return inspectGraph(context);
  }
  const state = await graphCurrent(context);
  if (!entry.graphCommit || entry.graphCommit.result) {
    checkArtifactToken(graphArtifactToken(record, state.revision), token);
    entry.graphCommit = {
      id: operationId,
      message,
      acceptedRunId: entry.accepted?.revision === state.revision ? entry.accepted.runId : undefined,
      steps: [...state.deltas].reverse().map((delta) => ({
        path: delta.repo.path,
        before: delta.head,
        content: delta.content,
        index: delta.index,
      })),
    };
    await context.save();
  }
  const operation = entry.graphCommit;
  if (operation.id !== operationId || operation.message !== message) {
    throw new OperationError('artifactChanged');
  }
  for (const step of operation.steps) {
    const current = state.deltas.find((delta) => delta.repo.path === step.path)!;
    if (
      step.content !== current.content ||
      (step.result && step.result !== current.head) ||
      (!step.staging &&
        !step.result &&
        (step.index !== current.index || step.before !== current.head))
    ) {
      throw new OperationError('artifactChanged');
    }
  }
  for (const step of operation.steps) {
    const repo = record.graph!.repositories.find((item) => item.path === step.path)!;
    const current = await captureRepository(git, record, repo);
    if (current.content !== step.content || (step.result && current.head !== step.result)) {
      throw new OperationError('artifactChanged');
    }
    if (step.result) {
      continue;
    }
    const { directory } = current;
    if (current.head !== step.before) {
      if (
        !step.tree ||
        (await gitRef(git, directory, 'HEAD^')) !== step.before ||
        (await gitRef(git, directory, 'HEAD^{tree}')) !== step.tree ||
        !(await git.checked(['log', '-1', '--format=%B'], directory))
          .trimEnd()
          .endsWith(`DualMind-Operation: ${operationId}`) ||
        (await git.checked(['write-tree'], directory)).trim() !== step.tree
      ) {
        throw new OperationError('artifactChanged');
      }
    } else {
      step.staging = true;
      await context.save();
      if (current.changes.length) {
        await git.checkedLong(['add', '-A', '--', '.'], directory);
      }
      const tree = (await git.checked(['write-tree'], directory)).trim();
      const links = await verifyRepositoryLayout(context, current, tree);
      for (const link of links) {
        const childResult = operation.steps.find(
          (candidate) => candidate.path === repositoryPath(repo, link.path),
        )?.result;
        if (link.baseCommit !== childResult) {
          throw new OperationError('artifactChanged');
        }
      }
      if (step.tree && step.tree !== tree) {
        throw new OperationError('artifactChanged');
      }
      step.tree = tree;
      await context.save();
      if (
        (await captureRepository(git, record, repo)).content !== step.content ||
        (await gitHead(git, directory)) !== step.before ||
        (await git.checked(['write-tree'], directory)).trim() !== tree
      ) {
        throw new OperationError('artifactChanged');
      }
      if ((await gitRef(git, directory, 'HEAD^{tree}')) !== tree) {
        await git.checked(
          ['commit', '--no-gpg-sign', '-m', `${message}\n\nDualMind-Operation: ${operationId}`],
          directory,
        );
      }
    }
    step.result = await gitHead(git, directory);
    await context.save();
  }
  const committed = await graphCurrent(context);
  for (const delta of committed.deltas) {
    const step = operation.steps.find((item) => item.path === delta.repo.path)!;
    if (
      delta.head !== step.result ||
      delta.content !== step.content ||
      (await gitRef(git, delta.directory, 'HEAD^{tree}')) !== step.tree
    ) {
      throw new OperationError('artifactChanged');
    }
  }
  operation.result = committed.deltas[0].head;
  entry.accepted = operation.acceptedRunId
    ? {
        runId: operation.acceptedRunId,
        revision: committed.revision,
        content: artifactHash(committed.deltas.map((delta) => delta.content)),
      }
    : undefined;
  entry.graphMerge = undefined;
  await context.save();
  return inspectGraph(context);
}

export async function cleanForPublish(
  context: GraphArtifactContext,
  directory: string,
  head: string,
  expectedPins: Map<string, string>,
) {
  const { git } = context;
  const baseline = await gitlinks(git, directory, head);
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
      const name = recordText(entry.subarray(3));
      if (
        entry.toString('ascii', 0, 2) !== ' M' ||
        !baseline.has(name) ||
        !expectedPins.has(name)
      ) {
        dirty = true;
      }
    },
  );
  if (dirty) {
    throw new OperationError('dirtyRepository');
  }
  for (const [pin, expected] of expectedPins) {
    if ((await gitRef(git, path.join(directory, pin), 'HEAD^{commit}')) !== expected) {
      throw new OperationError('artifactChanged');
    }
  }
}
