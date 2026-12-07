import { validCustomBranch } from './branchNames';
import type { GitProcess } from './process';
import * as path from 'node:path';
import type { RepositoryMergeTarget } from '../shared/artifacts';
import { OperationError } from '../shared/errors';
import { artifactHash, validCommit } from './artifactFiles';
import { fetchObject } from './graphPreparation';
import {
  graphArtifactToken,
  graphCurrent,
  inspectGraph,
  verifyRepositoryLayout,
  cleanForPublish,
} from './graphArtifacts';
import {
  checkArtifactToken,
  graphManaged,
  graphMergeActive,
  type GraphArtifactContext,
  type GraphMerge,
} from './graphArtifactState';
import type { RepositoryDelta } from './repositoryChanges';
import type { TaskRepository } from '../shared/execution';
import {
  gitBranch,
  gitHead,
  gitlinks,
  gitRef,
  objectDirectory,
  optionalStat,
  recordText,
  registeredWorktrees,
  relativeToRepository,
  repositoryHash,
  repositoryIdentity,
  repositoryPath,
  sameGitIdentity,
} from './repositoryGraph';
import { sameLocalPath } from './pathIdentity';

function previewDirectory(context: GraphArtifactContext, id: string, repo: string) {
  return path.join(`${context.record.directory}.git-data`, 'integration', id, repositoryHash(repo));
}

async function previewIdentity(context: GraphArtifactContext, step: GraphMerge['steps'][number]) {
  const objects = objectDirectory(context.record, step.path);
  const identity = await repositoryIdentity(context.git, step.directory);
  if (
    !identity ||
    !sameLocalPath(identity.commonDir, objects) ||
    (await gitBranch(context.git, step.directory)) ||
    !sameLocalPath(
      step.directory,
      previewDirectory(context, context.entry.graphMerge!.operationId, step.path),
    )
  ) {
    throw new OperationError('artifactChanged');
  }
  return identity;
}

export async function targetDirectory(context: GraphArtifactContext, repo: TaskRepository) {
  const { git } = context;
  const source = repo.source;
  if (source && sameGitIdentity(source, await repositoryIdentity(git, source.directory))) {
    return source.directory;
  }
  const metadata = repo.localGitDir;
  if (
    metadata &&
    (await git.run(['rev-parse', '--absolute-git-dir'], metadata)).stdout.trim() === metadata
  ) {
    return metadata;
  }
  throw new OperationError('artifactChanged');
}

async function ancestor(
  context: GraphArtifactContext,
  directory: string,
  before: string,
  after: string,
) {
  return !(await context.git.run(['merge-base', '--is-ancestor', before, after], directory)).code;
}

function dirty(deltas: RepositoryDelta[]) {
  return deltas.some((delta) =>
    delta.changes.some(
      (change) => change.status.length === 2 || (change.gitlink && change.index !== change.after),
    ),
  );
}

async function checkMergeResult(
  context: GraphArtifactContext,
  delta: RepositoryDelta,
  step: GraphMerge['steps'][number],
  result: string,
) {
  const { git, entry } = context;
  await previewIdentity(context, step);
  if (
    (await gitHead(git, step.directory)) !== result ||
    (await git.hasChanges(step.directory)) ||
    !(await ancestor(context, step.directory, step.head, result)) ||
    !(await ancestor(context, step.directory, step.source, result))
  ) {
    throw new OperationError('artifactChanged');
  }
  const links = await verifyRepositoryLayout(
    context,
    { ...delta, directory: step.directory },
    result,
  );
  for (const link of links) {
    const child = entry.graphMerge!.steps.find(
      (item) => item.path === repositoryPath(delta.repo, link.path),
    );
    if (child && link.baseCommit !== child.result) {
      throw new OperationError('artifactChanged');
    }
  }
}

function validateBranch(branch: string) {
  if (!validCustomBranch(branch)) {
    throw new OperationError('invalidExecution');
  }
  return `refs/heads/${branch}`;
}

export async function previewGraphMerge(
  context: GraphArtifactContext,
  operationId: string,
  token: string,
  targets: RepositoryMergeTarget[],
) {
  const { record, entry, git } = context;
  graphManaged(record);
  if (
    entry.graphCleanup ||
    (entry.graphCommit && !entry.graphCommit.result) ||
    (entry.restore && !entry.restore.complete)
  ) {
    throw new OperationError('artifactBusy');
  }
  if (entry.graphMerge?.operationId === operationId && entry.graphMerge.state === 'integrated') {
    return inspectGraph(context);
  }
  const state = await graphCurrent(context);
  checkArtifactToken(graphArtifactToken(record, state.revision), token);
  if (entry.accepted?.revision !== state.revision || dirty(state.deltas)) {
    throw new OperationError('artifactNotAccepted');
  }
  if (!graphMergeActive(entry)) {
    const changed = state.deltas.filter((delta) => delta.head !== delta.repo.baseCommit);
    if (!Array.isArray(targets) || targets.length !== changed.length || !changed.length) {
      throw new OperationError('invalidExecution');
    }
    const steps: GraphMerge['steps'] = [];
    for (const delta of [...changed].reverse()) {
      const target = targets.find((item) => item.path === delta.repo.path);
      if (!target || !validCommit(target.head)) {
        throw new OperationError('invalidExecution');
      }
      const source = await targetDirectory(context, delta.repo);
      const ref = validateBranch(target.branch);
      if (
        (await git.run(['check-ref-format', ref], source)).code ||
        (await gitRef(git, source, ref)) !== target.head
      ) {
        throw new OperationError('artifactChanged');
      }
      await verifyRepositoryLayout(context, { ...delta, directory: source }, target.head);
      const directory = previewDirectory(context, operationId, delta.repo.path);
      if (await optionalStat(directory)) {
        throw new OperationError('artifactChanged');
      }
      steps.push({
        path: target.path,
        branch: target.branch,
        head: target.head,
        directory,
        source: delta.head,
        refUpdateStarted: false,
      });
    }
    entry.graphMerge = { operationId, revision: state.revision, state: 'preparing', steps };
    await context.save();
  }
  const preview = entry.graphMerge!;
  if (preview.operationId !== operationId || preview.revision !== state.revision) {
    throw new OperationError('artifactChanged');
  }
  if (preview.state === 'publishing') {
    throw new OperationError('artifactBusy');
  }
  for (const step of preview.steps) {
    const delta = state.deltas.find((item) => item.repo.path === step.path)!;
    const target = await targetDirectory(context, delta.repo);
    if ((await gitRef(git, target, validateBranch(step.branch))) !== step.head) {
      throw new OperationError('artifactChanged');
    }
    if (step.result) {
      await checkMergeResult(context, delta, step, step.result);
      continue;
    }
    const objects = objectDirectory(record, step.path);
    if (!(await optionalStat(step.directory))) {
      await context.ports.ensureDirectory(path.dirname(step.directory));
      await fetchObject(git, objects, target, step.head);
      await git.checkedLong(
        ['worktree', 'add', '--detach', '--', step.directory, step.head],
        objects,
      );
    }
    const identity = await previewIdentity(context, step);
    const head = await gitHead(git, step.directory);
    const merging = await gitRef(git, step.directory, 'MERGE_HEAD');
    if (head !== step.head) {
      if (!step.starting) {
        throw new OperationError('artifactChanged');
      }
      await checkMergeResult(context, delta, step, head);
      await git.checked(
        ['update-ref', `refs/dualmind/integrations/${operationId}/result`, head],
        objects,
      );
      step.result = head;
      step.conflicts = undefined;
      await context.save();
      continue;
    }
    if (merging && merging !== step.source) {
      throw new OperationError('artifactChanged');
    }
    if (!step.starting) {
      if (await git.hasChanges(step.directory)) {
        throw new OperationError('dirtyRepository');
      }
      step.starting = true;
      await context.save();
    }
    if (!merging && !(await ancestor(context, step.directory, step.source, step.head))) {
      // --no-commit leaves MERGE_HEAD and the index available for conflict resolution.
      try {
        await git.checkedLong(
          ['merge', '--no-ff', '--no-commit', '--no-edit', '--no-overwrite-ignore', step.source],
          step.directory,
        );
      } catch (error) {
        if ((await gitRef(git, step.directory, 'MERGE_HEAD')) !== step.source) {
          throw error;
        }
      }
    }
    const targetPins = await gitlinks(git, step.directory, step.head);
    const sourcePins = await gitlinks(git, step.directory, step.source);
    for (const child of preview.steps.filter(
      (item) =>
        record.graph!.repositories.find((repo) => repo.path === item.path)?.parent === step.path,
    )) {
      const childRepo = record.graph!.repositories.find((repo) => repo.path === child.path)!;
      const relative = relativeToRepository(delta.repo, childRepo.path);
      const childObjects = objectDirectory(record, child.path);
      const oldPins = [sourcePins.get(relative), targetPins.get(relative)];
      if (!child.result || oldPins.some((pin) => !pin)) {
        throw new OperationError('submoduleLayoutChanged');
      }
      for (const pin of oldPins as string[]) {
        if (!(await ancestor(context, childObjects, pin, child.result))) {
          throw new OperationError(
            'artifactChanged',
            undefined,
            `The preview for ${child.path} does not include ${pin}. Choose a target containing this pin.`,
          );
        }
      }
      await git.checked(
        ['update-index', '--add', '--cacheinfo', `160000,${child.result},${relative}`],
        step.directory,
      );
    }
    const unresolved: string[] = [];
    await git.checkedRecords(
      ['diff', '--name-only', '--diff-filter=U', '-z'],
      step.directory,
      (value) => {
        unresolved.push(recordText(value));
      },
    );
    if (unresolved.length) {
      preview.state = 'conflicted';
      step.conflicts = unresolved;
      await context.save();
      return inspectGraph(context);
    }
    if (
      (await git.run(['diff', '--quiet', '--ignore-submodules=all', '--'], step.directory)).code
    ) {
      throw new OperationError('artifactConflicts');
    }
    step.tree = (await git.checked(['write-tree'], step.directory)).trim();
    await verifyRepositoryLayout(context, { ...delta, directory: step.directory }, step.tree);
    await context.save();
    if (!sameGitIdentity(identity, await repositoryIdentity(git, step.directory))) {
      throw new OperationError('artifactChanged');
    }
    if (
      (await gitRef(git, step.directory, 'MERGE_HEAD')) ||
      (await gitRef(git, step.directory, 'HEAD^{tree}')) !== step.tree
    ) {
      await git.checked(
        ['commit', '--no-gpg-sign', '-m', `Integrate ${record.branch}`],
        step.directory,
      );
    }
    const result = await gitHead(git, step.directory);
    await checkMergeResult(context, delta, step, result);
    await git.checked(
      ['update-ref', `refs/dualmind/integrations/${operationId}/result`, result],
      objects,
    );
    step.result = result;
    step.conflicts = undefined;
    await context.save();
  }
  preview.state = 'previewed';
  preview.token = artifactHash([
    operationId,
    preview.revision,
    preview.steps.map((step) => [step.path, step.branch, step.head, step.result]),
  ]);
  await context.save();
  return inspectGraph(context);
}

export async function publishGraphMerge(
  context: GraphArtifactContext,
  operationId: string,
  token: string,
) {
  const { record, entry, git } = context;
  graphManaged(record);
  const preview = entry.graphMerge;
  if (
    !preview ||
    preview.operationId !== operationId ||
    !['previewed', 'publishing', 'integrated'].includes(preview.state)
  ) {
    throw new OperationError('artifactChanged');
  }
  checkArtifactToken(preview.token ?? '', token);
  if (preview.state === 'integrated') {
    return inspectGraph(context);
  }
  const state = await graphCurrent(context);
  checkArtifactToken(preview.revision, state.revision);
  const targets = new Map<string, { directory: string; checked?: string; actual: string }>();
  for (const step of preview.steps) {
    const delta = state.deltas.find((item) => item.repo.path === step.path)!;
    const result = step.result!;
    await checkMergeResult(context, delta, step, result);
    const directory = await targetDirectory(context, delta.repo);
    const actual = await gitRef(git, directory, validateBranch(step.branch));
    if (
      !actual ||
      (actual !== step.head && !(preview.state === 'publishing' && actual === result)) ||
      (step.published && result !== actual)
    ) {
      throw new OperationError('artifactChanged');
    }
    const registrations = (await registeredWorktrees(git, directory)).filter(
      (worktree) => worktree.branch === step.branch,
    );
    if (registrations.length > 1) {
      throw new OperationError('artifactChanged');
    }
    const checked = registrations[0]?.directory;
    if (checked) {
      const identity = await repositoryIdentity(git, checked);
      const common = delta.repo.source?.commonDir ?? delta.repo.localGitDir;
      if (
        !identity ||
        !common ||
        !sameLocalPath(identity.commonDir, common) ||
        (await gitBranch(git, checked)) !== step.branch ||
        (await gitHead(git, checked)) !== actual
      ) {
        throw new OperationError('artifactChanged');
      }
    }
    targets.set(step.path, { directory, checked, actual });
  }
  const allowedPins = (step: GraphMerge['steps'][number], checked: string) => {
    const repo = record.graph!.repositories.find((item) => item.path === step.path)!;
    return new Map(
      preview.steps
        .filter(
          (item) =>
            record.graph!.repositories.find((child) => child.path === item.path)?.parent ===
            step.path,
        )
        .flatMap((child) => {
          const childTarget = targets.get(child.path)!;
          const relative = relativeToRepository(repo, child.path);
          return childTarget.checked &&
            sameLocalPath(childTarget.checked, path.join(checked, relative))
            ? [[relative, childTarget.actual] as const]
            : [];
        }),
    );
  };
  // Check all targets before the first move. During a retry, accept only checkout changes produced by this operation.
  for (const step of preview.steps) {
    const target = targets.get(step.path)!;
    if (target.checked) {
      if (step.checkoutUpdated && target.actual === step.head && step.result !== step.head) {
        await checkPreparedCheckout(context, step, target.checked);
      } else {
        await cleanForPublish(
          context,
          target.checked,
          target.actual,
          allowedPins(step, target.checked),
        );
      }
    }
  }
  if (preview.state !== 'publishing') {
    preview.state = 'publishing';
    await context.save();
  }
  for (const step of preview.steps) {
    const target = targets.get(step.path)!;
    const result = step.result!;
    const ref = validateBranch(step.branch);
    if ((await gitRef(git, target.directory, ref)) !== target.actual) {
      throw new OperationError('artifactChanged');
    }
    if (target.actual !== result) {
      await fetchObject(git, target.directory, objectDirectory(record, step.path), result);
      const checked = target.checked;
      const nowChecked = (await registeredWorktrees(git, target.directory)).find(
        (item) => item.branch === step.branch,
      )?.directory;
      if (nowChecked !== checked) {
        throw new OperationError('artifactChanged');
      }
      if (checked) {
        if (!step.checkoutUpdated) {
          await cleanForPublish(context, checked, step.head, allowedPins(step, checked));
          step.checkoutUpdated = true;
          await context.save();
        }
        const index = (await git.checked(['write-tree'], checked)).trim();
        if (index === (await gitRef(git, checked, `${step.head}^{tree}`))) {
          await git.checkedLong(['read-tree', '-m', '-u', step.head, result], checked);
        }
        await checkPreparedCheckout(context, step, checked, false);
      }
      step.refUpdateStarted = true;
      await context.save();
      await git.checked(
        ['update-ref', '-m', `DualMind integration ${operationId}`, ref, result, step.head],
        target.directory,
      );
      target.actual = result;
    }
    step.published = true;
    await context.save();
  }
  preview.state = 'integrated';
  preview.verificationRequired = true;
  await context.save();
  for (const step of preview.steps) {
    // Keep any preview with files created outside the verified result.
    await releasePreview(context, step).catch(() => undefined);
  }
  return inspectGraph(context);
}

async function hasExtraFiles(git: GitProcess, directory: string) {
  let found = false;
  await git.checkedRecords(['ls-files', '--others', '-z'], directory, () => {
    found = true;
  });
  return found;
}

async function releasePreview(context: GraphArtifactContext, step: GraphMerge['steps'][number]) {
  const { git, record } = context;
  await previewIdentity(context, step);
  if (
    !(await hasExtraFiles(git, step.directory)) &&
    (await gitHead(git, step.directory)) === step.result &&
    !(await git.hasChanges(step.directory))
  ) {
    await git.checkedLong(
      ['worktree', 'remove', '--', step.directory],
      objectDirectory(record, step.path),
    );
  }
}

async function checkPreparedCheckout(
  context: GraphArtifactContext,
  step: GraphMerge['steps'][number],
  directory: string,
  allowOriginal = true,
) {
  const { git } = context;
  const index = (await git.checked(['write-tree'], directory)).trim();
  if (
    index !== (await gitRef(git, directory, `${step.result}^{tree}`)) &&
    (!allowOriginal || index !== (await gitRef(git, directory, `${step.head}^{tree}`)))
  ) {
    throw new OperationError('artifactChanged');
  }
  if ((await git.run(['diff', '--quiet', '--ignore-submodules=all', '--'], directory)).code) {
    throw new OperationError('artifactChanged');
  }
  let untracked = false;
  await git.checkedRecords(['ls-files', '--others', '--exclude-standard', '-z'], directory, () => {
    untracked = true;
  });
  if (untracked) {
    throw new OperationError('dirtyRepository');
  }
}

export async function abortGraphMerge(context: GraphArtifactContext, operationId: string) {
  const preview = context.entry.graphMerge;
  if (!preview || preview.operationId !== operationId || preview.state === 'integrated') {
    throw new OperationError('artifactBusy');
  }
  if (preview.state === 'aborted') {
    return inspectGraph(context);
  }
  if (preview.state === 'publishing') {
    for (const step of preview.steps) {
      if (step.head === step.result) {
        continue;
      }
      const repo = context.record.graph!.repositories.find((item) => item.path === step.path)!;
      const directory = await targetDirectory(context, repo);
      const ref = await gitRef(context.git, directory, validateBranch(step.branch));
      if (
        step.published ||
        ref === step.result ||
        (step.refUpdateStarted !== false && ref !== step.head)
      ) {
        throw new OperationError('artifactBusy');
      }
      if (step.checkoutUpdated) {
        const checked = (await registeredWorktrees(context.git, directory)).find(
          (item) => item.branch === step.branch,
        );
        if (
          !checked ||
          ref !== step.head ||
          (await context.git.checked(['write-tree'], checked.directory)).trim() !==
            (await gitRef(context.git, checked.directory, `${step.head}^{tree}`)) ||
          (await context.git.hasChanges(checked.directory))
        ) {
          throw new OperationError('artifactBusy');
        }
      }
    }
  }
  for (const step of preview.steps) {
    if (!(await optionalStat(step.directory))) {
      continue;
    }
    await previewIdentity(context, step);
    step.directoryRetained = await hasExtraFiles(context.git, step.directory);
    if (step.directoryRetained) {
      continue;
    }
    const merging = await gitRef(context.git, step.directory, 'MERGE_HEAD');
    if (merging === step.source) {
      await context.git.checked(['merge', '--abort'], step.directory);
    }
    if (
      (await context.git.hasChanges(step.directory)) ||
      (await hasExtraFiles(context.git, step.directory))
    ) {
      step.directoryRetained = true;
      continue;
    }
    await context.git.checkedLong(
      ['worktree', 'remove', '--', step.directory],
      objectDirectory(context.record, step.path),
    );
  }
  preview.state = 'aborted';
  await context.save();
  return inspectGraph(context);
}

export async function graphMergeDirectory(
  context: GraphArtifactContext,
  operationId: string,
  relative: string,
) {
  const preview = context.entry.graphMerge;
  const step =
    preview?.operationId === operationId && preview.steps.find((item) => item.path === relative);
  if (!step) {
    throw new OperationError('artifactChanged');
  }
  return (await previewIdentity(context, step)).directory;
}
