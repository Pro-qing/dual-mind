import { randomUUID } from 'node:crypto';
import {
  chmod,
  copyFile,
  readdir,
  readlink,
  realpath,
  rename,
  rmdir,
  symlink,
  unlink,
} from 'node:fs/promises';
import * as path from 'node:path';
import type { ArtifactFile, SavedArtifact, SavedRepository } from '../shared/artifacts';
import { OperationError } from '../shared/errors';
import type { TaskDraft } from '../shared/model';
import {
  artifactHash,
  artifactPath,
  objectFormat,
  readArtifactFile,
  validCommit,
} from './artifactFiles';
import { graphArtifactToken, graphCurrent, inspectGraph } from './graphArtifacts';
import {
  checkArtifactToken,
  graphManaged,
  graphMergeActive,
  type GraphArtifactContext,
} from './graphArtifactState';
import { captureRepository } from './repositoryChanges';
import {
  gitHead,
  gitRef,
  objectDirectory,
  optionalStat,
  registeredWorktrees,
  repositoryHash,
  repositoryIdentity,
  sameGitIdentity,
} from './repositoryGraph';
import { sameLocalPath } from './pathIdentity';
import type { GitProcess } from './process';

const snapshotLimit = 256 * 1024 * 1024;
const headRef = (id: string) => `refs/dualmind/snapshots/${id}/head`;
const indexRef = (id: string) => `refs/dualmind/snapshots/${id}/index`;
const snapshotRoot = (objects: string, id: string) =>
  path.join(objects, '..', '..', 'snapshots', id, path.basename(objects));
const savedName = (file: ArtifactFile) => repositoryHash(file.path);
const fileManifest = (files: ArtifactFile[]) => artifactHash(files);

async function verifyFiles(git: GitProcess, id: string, repository: SavedRepository) {
  const root = snapshotRoot(repository.objects, id);
  if (!sameLocalPath(await realpath(root), root)) {
    throw new OperationError('artifactStorage');
  }
  const algorithm = await objectFormat(git, repository.objects);
  for (const file of repository.files) {
    if (file.kind === 'missing') {
      continue;
    }
    const item = await readArtifactFile(root, savedName(file), algorithm, true);
    if (item.hash !== file.hash || item.kind !== file.kind || item.mode !== file.mode) {
      throw new OperationError('artifactChanged');
    }
  }
}

export async function verifyGraphSnapshot(
  git: GitProcess,
  snapshot: SavedArtifact,
  directory: string,
) {
  const repositories = snapshot.repositories!;
  if (
    repositories[0]?.path !== '' ||
    repositories[0]?.head !== snapshot.head ||
    new Set(repositories.map((item) => item.path)).size !== repositories.length
  ) {
    throw new OperationError('artifactStorage');
  }
  let bytes = 0;
  for (const repo of repositories) {
    const objects = path.join(`${directory}.git-data`, 'repos', repositoryHash(repo.path));
    if (
      !sameLocalPath(repo.objects, objects) ||
      !sameLocalPath(await realpath(objects), objects) ||
      ![repo.head, repo.index, repo.anchor].every(validCommit) ||
      !Array.isArray(repo.files) ||
      repo.files.some(
        (file) =>
          !['file', 'link', 'missing'].includes(file.kind) ||
          !Number.isSafeInteger(file.bytes) ||
          file.bytes < 0,
      ) ||
      (await gitRef(git, objects, headRef(snapshot.id))) !== repo.head ||
      (await gitRef(git, objects, indexRef(snapshot.id))) !== repo.anchor ||
      (await gitRef(git, objects, `${repo.anchor}^{tree}`)) !== repo.index ||
      (await gitRef(git, objects, `${repo.anchor}^`)) !== repo.head
    ) {
      throw new OperationError('artifactStorage');
    }
    for (const file of repo.files) {
      artifactPath(objects, file.path);
      bytes += file.bytes;
    }
    if (bytes > snapshotLimit) {
      throw new OperationError('artifactUnsafe');
    }
    await verifyFiles(git, snapshot.id, repo);
  }
}

export async function cleanupGraph(
  context: GraphArtifactContext,
  operationId: string,
  token: string,
  task?: TaskDraft,
) {
  const { git, record, entry } = context;
  if (entry.graphCleanup?.stage === 'cleaned' && entry.graphCleanup.id === operationId) {
    if (record.lifecycle !== 'cleaned') {
      await context.ports.markCleaned(record.taskId, entry.graphCleanup.snapshotId);
    }
    return inspectGraph(context);
  }
  graphManaged(record);
  if (
    graphMergeActive(entry) ||
    (entry.graphCommit && !entry.graphCommit.result) ||
    (entry.restore && !entry.restore.complete)
  ) {
    throw new OperationError('artifactBusy');
  }
  if (!entry.graphCleanup) {
    const state = await graphCurrent(context);
    checkArtifactToken(graphArtifactToken(record, state.revision), token);
    entry.graphCleanup = {
      id: operationId,
      snapshotId: operationId,
      token,
      stage: 'saving',
      removed: [],
    };
    await context.save();
  }
  const operation = entry.graphCleanup;
  if (operation.id !== operationId) {
    throw new OperationError('artifactChanged');
  }
  let snapshot = context.snapshot(operation.snapshotId);
  if (operation.stage === 'saving') {
    const state = await graphCurrent(context);
    checkArtifactToken(graphArtifactToken(record, state.revision), operation.token);
    const repositories: SavedRepository[] = [];
    let bytes = 0;
    for (const delta of state.deltas) {
      const capture = await captureRepository(git, record, delta.repo, undefined, {
        base: delta.head,
        ignored: true,
      });
      const recordedFiles = capture.files;
      bytes += recordedFiles.reduce((sum, file) => sum + file.bytes, 0);
      if (bytes > snapshotLimit) {
        throw new OperationError('artifactUnsafe');
      }
      const index = (await git.checked(['write-tree'], delta.directory)).trim();
      const anchor = (
        await git.checked(
          [
            '-c',
            'user.name=DualMind',
            '-c',
            'user.email=dualmind@localhost',
            'commit-tree',
            index,
            '-p',
            delta.head,
            '-m',
            `DualMind snapshot ${operation.snapshotId}`,
          ],
          delta.directory,
        )
      ).trim();
      const objects = objectDirectory(record, delta.repo.path);
      await git.checked(['update-ref', headRef(operation.snapshotId), delta.head], objects);
      await git.checked(['update-ref', indexRef(operation.snapshotId), anchor], objects);
      const root = snapshotRoot(objects, operation.snapshotId);
      await context.ports.ensureDirectory(root);
      for (const file of recordedFiles) {
        if (file.kind === 'missing') {
          continue;
        }
        const source = artifactPath(delta.directory, file.path);
        const target = path.join(root, savedName(file));
        if (await optionalStat(target)) {
          await unlink(target);
        }
        if (file.kind === 'link') {
          await symlink(await readlink(source), target);
        } else {
          await copyFile(source, target);
          await chmod(target, file.mode);
        }
      }
      const { path: relative, parent, name, url, source, sourceBranch, localGitDir } = delta.repo;
      repositories.push({
        path: relative,
        parent,
        name,
        url,
        source,
        sourceBranch,
        localGitDir,
        objects,
        head: delta.head,
        index,
        anchor,
        files: recordedFiles,
        excluded: capture.excluded,
      });
    }
    snapshot = {
      id: operation.snapshotId,
      taskId: record.taskId,
      taskName: task?.name ?? record.branch,
      task,
      createdAt: new Date().toISOString(),
      repository: record.repository,
      commonDir: record.commonDir,
      baseCommit: record.baseCommit,
      sourceBranch: record.sourceBranch,
      branch: record.branch,
      head: repositories[0].head,
      headRef: headRef(operation.snapshotId),
      files: [],
      excluded: repositories.flatMap((repo) =>
        repo.excluded.map((name) => (repo.path ? `${repo.path}/${name}` : name)),
      ),
      ready: true,
      repositories,
    };
    await verifyGraphSnapshot(git, snapshot, record.directory);
    await verifyRemaining(context, snapshot, new Map());
    operation.stage = 'removing';
    await context.save(snapshot);
  }
  if (!snapshot?.repositories || !snapshot.ready) {
    throw new OperationError('artifactStorage');
  }
  await verifyGraphSnapshot(git, snapshot, record.directory);
  const removed = new Map<string, string>();
  for (const repo of [...record.graph!.repositories].reverse()) {
    const directory = repo.checkout!.directory;
    const saved = snapshot.repositories.find((item) => item.path === repo.path)!;
    const present = await optionalStat(directory);
    if (present && operation.removed.includes(repo.path)) {
      throw new OperationError('artifactChanged');
    }
    if (!present) {
      removed.set(repo.path, saved.head);
    }
  }
  await verifyRemaining(context, snapshot, removed);
  for (const repo of [...record.graph!.repositories].reverse()) {
    if (removed.has(repo.path)) {
      continue;
    }
    const saved = snapshot.repositories.find((item) => item.path === repo.path)!;
    const directory = repo.checkout!.directory;
    await verifyRemaining(context, snapshot, removed, repo.path);
    await git.checkedLong(['worktree', 'remove', '--force', '--', directory], saved.objects);
    operation.removed.push(repo.path);
    removed.set(repo.path, saved.head);
    await context.save();
  }
  operation.stage = 'cleaned';
  entry.accepted = undefined;
  await context.save();
  await context.ports.markCleaned(record.taskId, operation.snapshotId);
  return inspectGraph(context);
}

async function verifyRemaining(
  context: GraphArtifactContext,
  snapshot: SavedArtifact,
  removed: Map<string, string>,
  only?: string,
) {
  const { git, record } = context;
  for (const repo of record.graph!.repositories) {
    if (removed.has(repo.path) || (only !== undefined && repo.path !== only)) {
      continue;
    }
    const saved = snapshot.repositories!.find((item) => item.path === repo.path)!;
    const directory = repo.checkout!.directory;
    if (
      !sameGitIdentity(repo.checkout, await repositoryIdentity(git, directory)) ||
      !(await registeredWorktrees(git, saved.objects)).some(
        (worktree) =>
          sameLocalPath(directory, worktree.directory) && worktree.branch === repo.branch,
      ) ||
      (await gitHead(git, directory)) !== saved.head ||
      (await git.checked(['write-tree'], directory)).trim() !== saved.index
    ) {
      throw new OperationError('artifactChanged');
    }
    const capture = await captureRepository(git, record, repo, undefined, {
      base: saved.head,
      ignored: true,
      removed,
    });
    if (
      fileManifest(capture.files) !== fileManifest(saved.files) ||
      artifactHash(capture.excluded) !== artifactHash(saved.excluded)
    ) {
      throw new OperationError('artifactChanged');
    }
  }
}

async function removeEmptyDirectory(directory: string): Promise<void> {
  if (!sameLocalPath(await realpath(directory), directory)) {
    throw new OperationError('artifactRestorePartial', undefined, directory);
  }
  for (const child of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, child.name);
    if (!child.isDirectory()) {
      throw new OperationError('artifactRestorePartial', undefined, target);
    }
    await removeEmptyDirectory(target);
  }
  await rmdir(directory);
}

export async function restoreGraph(context: GraphArtifactContext, snapshot: SavedArtifact) {
  const { git, record, entry } = context;
  for (const repo of record.graph!.repositories) {
    const saved = snapshot.repositories!.find((item) => item.path === repo.path)!;
    const directory = repo.checkout!.directory;
    if ((await gitHead(git, directory)) !== saved.head) {
      throw new OperationError('artifactRestorePartial');
    }
    let capture = await captureRepository(git, record, repo, undefined, {
      base: saved.head,
      ignored: true,
    });
    const index = (await git.checked(['write-tree'], directory)).trim();
    if (fileManifest(capture.files) === fileManifest(saved.files) && index === saved.index) {
      continue;
    }
    const expectedFiles = new Map(saved.files.map((item) => [item.path, item]));
    const unexpected = capture.files.find((file) => {
      const expected = expectedFiles.get(file.path);
      return !expected || artifactHash(expected) !== artifactHash(file);
    });
    if (
      unexpected ||
      (index !== saved.index && index !== (await gitRef(git, directory, 'HEAD^{tree}')))
    ) {
      throw new OperationError('artifactRestorePartial', undefined, unexpected?.path);
    }
    const root = snapshotRoot(saved.objects, snapshot.id);
    // Remove files first so a baseline directory can be replaced by a file, and vice versa.
    for (const file of saved.files.filter((item) => item.kind === 'missing')) {
      const target = artifactPath(directory, file.path);
      const parent = path.dirname(target);
      const actual = await realpath(parent).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') {
          throw error;
        }
      });
      if (!actual || !sameLocalPath(actual, parent)) {
        continue;
      }
      const stat = await optionalStat(target);
      if (stat && !stat.isDirectory()) {
        await unlink(target);
      }
    }
    for (const file of saved.files.filter((item) => item.kind !== 'missing')) {
      const target = artifactPath(directory, file.path);
      await context.ports.ensureDirectory(path.dirname(target));
      const temporaryDirectory = path.join(`${record.directory}.git-data`, 'restore');
      await context.ports.ensureDirectory(temporaryDirectory);
      const temporary = path.join(temporaryDirectory, randomUUID());
      const source = path.join(root, savedName(file));
      try {
        if (file.kind === 'link') {
          await symlink(await readlink(source), temporary);
        } else {
          await copyFile(source, temporary);
          await chmod(temporary, file.mode);
        }
        if ((await optionalStat(target))?.isDirectory()) {
          await removeEmptyDirectory(target);
        }
        await rename(temporary, target);
      } finally {
        await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') {
            throw error;
          }
        });
      }
    }
    await git.checkedLong(['read-tree', saved.index], directory);
    capture = await captureRepository(git, record, repo, undefined, {
      base: saved.head,
      ignored: true,
    });
    if (
      fileManifest(capture.files) !== fileManifest(saved.files) ||
      (await git.checked(['write-tree'], directory)).trim() !== saved.index
    ) {
      throw new OperationError('artifactRestorePartial');
    }
  }
  entry.restore!.complete = true;
  entry.accepted = undefined;
  await context.save();
  return inspectGraph(context);
}
