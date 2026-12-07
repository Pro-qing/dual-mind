import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { TaskWorkspaces } from '../../src/git/taskWorkspaces';
import { gitHarness } from './gitFixture';

async function nested(t: TestContext, initialize = true) {
  const h = await gitHarness(t);
  const init = async (name: string) => {
    const directory = join(h.root, name);
    await mkdir(directory);
    const run = (...args: string[]) => h.git.checked(args, directory);
    await run('init', '--initial-branch=main').catch(async () => {
      await run('init');
      await run('symbolic-ref', 'HEAD', 'refs/heads/main');
    });
    await run('config', 'user.name', 'Fixture');
    await run('config', 'user.email', 'fixture@example.invalid');
    await writeFile(join(directory, `${name}.txt`), `${name}\n`);
    await run('add', '.');
    await run('commit', '-m', name);
    return { directory, run };
  };
  const leaf = await init('leaf');
  const middle = await init('middle');
  const add = (run: typeof leaf.run, source: string, location: string) =>
    run(
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'add',
      '-b',
      'main',
      '--',
      source,
      location,
    );
  await add(middle.run, leaf.directory, 'nested/l eaf');
  await middle.run('commit', '-m', 'add leaf');
  await add(h.run, middle.directory, 'libs/middle');
  await h.run('commit', '-m', 'add middle');
  if (initialize) {
    await h.run('-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '--recursive');
    for (const directory of [
      join(h.repo, 'libs/middle'),
      join(h.repo, 'libs/middle/nested/l eaf'),
    ]) {
      const run = (...args: string[]) => h.git.checked(args, directory);
      await run('config', 'user.name', 'Fixture');
      await run('config', 'user.email', 'fixture@example.invalid');
      await run('switch', 'main').catch(() => run('switch', '-c', 'main'));
    }
  }
  return { ...h, middle, leaf };
}

const leafPath = 'libs/middle/nested/l eaf';
const leafFile = `${leafPath}/leaf.txt`;

test('recursive tasks use local gitlinks, review all repositories and restore staged and unstaged changes', async (t) => {
  const h = await nested(t);
  const originalHead = (await h.run('rev-parse', 'HEAD')).trim();
  const child = (...args: string[]) => h.git.checked(args, join(h.repo, leafPath));
  const pinned = (await child('rev-parse', 'HEAD')).trim();
  await writeFile(join(h.repo, leafFile), 'local only\n');
  await child('add', 'leaf.txt');
  await child('commit', '-m', 'unpublished local commit');
  const taskId = await h.task();
  assert.equal((await h.service.branches()).headCommit, originalHead);
  const record = await h.service.prepare(taskId);
  assert.deepEqual(
    record.graph?.repositories.map((repo) => repo.path),
    ['', 'libs/middle', leafPath],
  );
  assert.equal(record.graph?.repositories.at(-1)?.baseCommit, pinned);
  const writer = await h.service.files(taskId, 'worker');
  assert.equal(await writer.readFile(leafFile), 'leaf\n');
  assert.equal(await writer.commandDirectory(leafPath), join(record.directory, leafPath));
  assert.ok((await writer.listFiles()).includes(leafFile));
  assert.equal((await writer.filePage!(0, 1)).files.length, 1);
  const gitLeaf = (...args: string[]) => h.git.checked(args, join(record.directory, leafPath));
  await writer.writeFile(leafFile, 'staged\n');
  await gitLeaf('add', 'leaf.txt');
  await writer.writeFile(leafFile, 'unstaged\n');
  const revision = await writer.fingerprint();
  await h.service.artifacts.accept(taskId, randomUUID(), revision);
  assert.equal((await h.service.artifacts.inspect(taskId)).accepted, true);
  await writer.writeFile(leafFile, 'changed since review\n');
  const changed = await h.service.artifacts.inspect(taskId);
  assert.equal(changed.accepted, false);
  assert.deepEqual(
    changed.repositories?.at(-1)?.changes.map((item) => item.path),
    ['leaf.txt'],
  );
  assert.equal((await h.service.artifacts.fileChanges(taskId)).files.at(-1)?.path, leafFile);
  const cleanup = await h.service.artifacts.cleanup(taskId, randomUUID(), changed.token);
  assert.equal(cleanup.state, 'cleaned');
  await assert.rejects(stat(record.directory), { code: 'ENOENT' });
  const restoredId = await h.task();
  const restored = await h.service.artifacts.restore(
    restoredId,
    randomUUID(),
    cleanup.snapshotId!,
    'restore',
  );
  assert.equal(
    await readFile(join(restored.directory, leafFile), 'utf8'),
    'changed since review\n',
  );
  assert.equal(
    await h.git.checked(['show', ':leaf.txt'], join(restored.directory, leafPath)),
    'staged\n',
  );
  assert.equal(restored.accepted, false);
  assert.equal(await readFile(join(h.repo, leafFile), 'utf8'), 'local only\n');
  assert.equal((await h.run('rev-parse', 'HEAD')).trim(), originalHead);
});

test('requires confirmation for missing objects and resumes preparing with pinned local URLs', async (t) => {
  const h = await nested(t, false);
  await rename(join(h.repo, '.git/modules/libs/middle'), join(h.root, 'original-module-metadata'));
  const h2 = await h.task();
  await assert.rejects(h.service.prepare(h2), { code: 'submoduleObjectMissing' });
  const approvals: string[] = [];
  const service = new TaskWorkspaces(
    {
      ...h.ports,
      confirm: async (value) => {
        assert.equal(value.kind, 'fetchSubmodule');
        if (value.kind === 'fetchSubmodule') {
          approvals.push(value.path);
        }
        return true;
      },
    },
    h.git,
  );
  const record = await service.prepare(h2);
  assert.equal(record.phase, 'ready');
  assert.deepEqual(approvals, ['libs/middle', leafPath]);
  assert.equal(await (await service.files(h2, 'reviewer')).readFile(leafFile), 'leaf\n');
});

test('commits and previews deepest first, then updates every chosen target on confirmation', async (t) => {
  const h = await nested(t);
  const id = await h.task();
  const record = await h.service.prepare(id);
  const artifacts = h.service.artifacts;
  const writer = await h.service.files(id, 'worker');
  await writer.writeFile(leafFile, 'task\n');
  await artifacts.accept(id, randomUUID(), await writer.fingerprint());
  const operation = randomUUID();
  const committed = await artifacts.commit(
    id,
    operation,
    (await artifacts.inspect(id)).token,
    'change leaf',
  );
  assert.equal(committed.state, 'committed');
  assert.equal(committed.accepted, true);
  assert.equal(
    (await artifacts.commit(id, operation, committed.token, 'change leaf')).head,
    committed.head,
  );
  const originalLeaf = join(h.repo, leafPath);
  await writeFile(join(originalLeaf, 'advance.txt'), 'target advanced\n');
  await h.git.checked(['add', 'advance.txt'], originalLeaf);
  await h.git.checked(['commit', '-m', 'advance branch'], originalLeaf);
  const targets = [];
  for (const repo of committed.repositories!) {
    const directory = repo.path ? join(h.repo, repo.path) : h.repo;
    await h.git.checked(['branch', 'integrate'], directory);
    targets.push({
      path: repo.path,
      branch: 'integrate',
      head: (await h.git.checked(['rev-parse', 'integrate'], directory)).trim(),
    });
  }
  const merge = randomUUID();
  const previewed = await artifacts.graphMergeAction(
    id,
    merge,
    'preview',
    committed.token,
    targets,
  );
  const preview = previewed.repositoryMerge!;
  assert.equal(preview.state, 'previewed');
  assert.deepEqual(
    preview.steps.map((step) => step.path),
    [leafPath, 'libs/middle', ''],
  );
  assert.notEqual(preview.steps[0].result, committed.repositories?.at(-1)?.head);
  assert.equal((await h.run('rev-parse', 'integrate')).trim(), targets[0].head);
  const owner = h.service.claim(await h.task(), 'Running on the integration branch', randomUUID());
  await owner.extend([{ commonDir: record.commonDir, ref: 'refs/heads/integrate' }]);
  await assert.rejects(artifacts.graphMergeAction(id, merge, 'publish', preview.token), {
    code: 'workspaceOccupied',
  });
  assert.equal((await h.run('rev-parse', 'integrate')).trim(), targets[0].head);
  await owner.release();
  const published = await artifacts.graphMergeAction(id, merge, 'publish', preview.token);
  assert.equal(published.repositoryMerge?.state, 'integrated');
  const rootPin = await h.run('rev-parse', 'integrate:libs/middle');
  const middlePin = await h.git.checked(
    ['rev-parse', 'integrate:nested/l eaf'],
    join(h.repo, 'libs/middle'),
  );
  assert.equal(rootPin.trim(), preview.steps[1].result);
  assert.equal(middlePin.trim(), preview.steps[0].result);
  assert.equal(
    await h.git.checked(['show', 'integrate:advance.txt'], originalLeaf),
    'target advanced\n',
  );
  assert.equal(await h.git.checked(['show', 'integrate:leaf.txt'], originalLeaf), 'task\n');
  assert.equal(await readFile(join(record.directory, leafFile), 'utf8'), 'task\n');
});

test('opens a detached submodule root and prepares a recursive linked worktree separately', async (t) => {
  const h = await nested(t);
  const leaf = join(h.repo, leafPath);
  await h.git.checked(['switch', '--detach'], leaf);
  h.folders([leaf]);
  const id = await h.task();
  const info = await h.service.branches();
  const detached = await h.service.prepare(id);
  assert.equal(info.currentBranch, '');
  assert.equal(detached.baseCommit, info.headCommit);
  assert.equal(detached.graph, undefined);
  assert.equal(await (await h.service.files(id, 'reviewer')).readFile('leaf.txt'), 'leaf\n');
  const linked = join(h.root, 'linked');
  await h.run('worktree', 'add', '-b', 'linked', '--', linked);
  h.folders([linked]);
  const linkedId = await h.task();
  // Use the linked worktree's own modules when initialized, plus local module metadata in the common Git directory.
  const linkedRecord = await h.service.prepare(linkedId);
  assert.equal(linkedRecord.repository, linked);
  assert.equal(await (await h.service.files(linkedId, 'reviewer')).readFile(leafFile), 'leaf\n');
});

test('switches a direct repository graph only after preview and resumes a partially applied switch', async (t) => {
  const h = await nested(t);
  const middle = join(h.repo, 'libs/middle');
  const leaf = join(h.repo, leafPath);
  const run = (directory: string, ...args: string[]) => h.git.checked(args, directory);
  const oldLeaf = (await run(leaf, 'rev-parse', 'HEAD')).trim();
  const oldMiddle = (await run(middle, 'rev-parse', 'HEAD')).trim();
  await run(leaf, 'switch', '-c', 'leaf-next');
  await writeFile(join(leaf, 'leaf.txt'), 'new pin\n');
  await run(leaf, 'commit', '-am', 'next leaf');
  await run(middle, 'switch', '-c', 'middle-next');
  await run(middle, 'commit', '-am', 'next middle');
  await h.run('switch', '-c', 'root-next');
  await h.run('commit', '-am', 'next root');
  await h.run('switch', 'main');
  await run(middle, 'switch', 'main');
  await run(leaf, 'switch', 'main');
  const id = await h.task();
  const previews: unknown[] = [];
  const abort = new AbortController();
  let failSwitch = true;
  const checkedLong = h.git.checkedLong.bind(h.git);
  h.git.checkedLong = async (args, cwd, signal) => {
    if (cwd === leaf && args[0] === 'switch' && failSwitch) {
      failSwitch = false;
      abort.abort();
    }
    return checkedLong(args, cwd, signal);
  };
  const service = new TaskWorkspaces(
    {
      ...h.ports,
      confirm: async (request) => {
        previews.push(request);
        return true;
      },
    },
    h.git,
  );
  await assert.rejects(
    service.prepare(id, { mode: 'branch', branch: 'root-next' }, 'switch', undefined, abort.signal),
    { code: 'executionStopped' },
  );
  assert.equal((await h.run('symbolic-ref', '--short', 'HEAD')).trim(), 'root-next');
  assert.equal((await run(leaf, 'rev-parse', 'HEAD')).trim(), oldLeaf);
  assert.notEqual((await run(middle, 'rev-parse', 'HEAD')).trim(), oldMiddle);
  const ready = await service.prepare(id, { mode: 'branch', branch: 'root-next' });
  assert.equal(ready.phase, 'ready');
  assert.equal(previews.length, 1);
  assert.equal(await (await service.files(id, 'reviewer')).readFile(leafFile), 'new pin\n');
  assert.equal(await h.run('status', '--porcelain'), '');
});

test('resolves preview conflicts in isolation and resumes checked-out publication after an interrupted ref move', async (t) => {
  const h = await nested(t);
  const id = await h.task();
  await h.service.prepare(id);
  const writer = await h.service.files(id, 'worker');
  const artifacts = h.service.artifacts;
  await writer.writeFile(leafFile, 'task side\n');
  await artifacts.accept(id, randomUUID(), await writer.fingerprint());
  const commit = randomUUID();
  const persist = h.f.workspace.update.bind(h.f.workspace);
  let failed = false;
  h.f.workspace.update = async (key, value) => {
    const state = value as {
      tasks?: { graphCommit?: { steps: { path: string; result?: string }[] } }[];
    };
    if (
      !failed &&
      state.tasks?.some((task) =>
        task.graphCommit?.steps.some((item) => item.path === leafPath && item.result),
      )
    ) {
      failed = true;
      throw new Error('interrupt after leaf commit');
    }
    await persist(key, value);
  };
  const token = (await artifacts.inspect(id)).token;
  await assert.rejects(artifacts.commit(id, commit, token, 'edit leaf'), {
    code: 'artifactStorage',
  });
  const committed = await artifacts.commit(id, commit, token, 'edit leaf');
  const originalLeaf = join(h.repo, leafPath);
  const leaf = (...args: string[]) => h.git.checked(args, originalLeaf);
  await writeFile(join(originalLeaf, 'leaf.txt'), 'target side\n');
  await leaf('commit', '-am', 'target changes leaf');
  const originalMiddle = join(h.repo, 'libs/middle');
  const middle = (...args: string[]) => h.git.checked(args, originalMiddle);
  await middle('commit', '-am', 'target pins leaf');
  await h.run('commit', '-am', 'target pins middle');
  const targets = [];
  for (const repo of committed.repositories!) {
    const directory = repo.path ? join(h.repo, repo.path) : h.repo;
    targets.push({
      path: repo.path,
      branch: 'main',
      head: (await h.git.checked(['rev-parse', 'HEAD'], directory)).trim(),
    });
  }
  const operation = randomUUID();
  const conflict = await artifacts.graphMergeAction(
    id,
    operation,
    'preview',
    committed.token,
    targets,
  );
  assert.equal(conflict.repositoryMerge?.state, 'conflicted');
  const dir = await artifacts.mergeDirectory(id, operation, leafPath);
  assert.equal(await readFile(join(originalLeaf, 'leaf.txt'), 'utf8'), 'target side\n');
  await writeFile(join(dir, 'leaf.txt'), 'resolved\n');
  await h.git.checked(['add', 'leaf.txt'], dir);
  const previewed = await artifacts.graphMergeAction(
    id,
    operation,
    'preview',
    conflict.token,
    targets,
  );
  const preview = previewed.repositoryMerge!;
  assert.equal(preview.state, 'previewed');
  assert.equal((await h.run('rev-parse', 'HEAD')).trim(), targets[0].head);
  await writeFile(join(h.repo, 'external.txt'), 'external editor\n');
  await assert.rejects(artifacts.graphMergeAction(id, operation, 'publish', preview.token), {
    code: 'dirtyRepository',
  });
  await rename(join(h.repo, 'external.txt'), join(h.root, 'external.txt'));
  const run = h.git.run.bind(h.git);
  let interrupt = true;
  h.git.run = async (args, cwd, signal) => {
    const result = await run(args, cwd, signal);
    if (interrupt && cwd === originalLeaf && args[0] === 'update-ref') {
      interrupt = false;
      throw new Error('interrupt after updating leaf ref');
    }
    return result;
  };
  await assert.rejects(
    artifacts.graphMergeAction(id, operation, 'publish', preview.token),
    /interrupt after/,
  );
  assert.equal((await leaf('rev-parse', 'HEAD')).trim(), preview.steps[0].result);
  assert.equal((await h.run('rev-parse', 'HEAD')).trim(), targets[0].head);
  const reopened = new TaskWorkspaces(h.ports, h.git).artifacts;
  const published = await reopened.graphMergeAction(id, operation, 'publish', preview.token);
  assert.equal(published.state, 'integrated');
  assert.equal(await readFile(join(originalLeaf, 'leaf.txt'), 'utf8'), 'resolved\n');
  assert.equal(await h.run('status', '--porcelain'), '');
  assert.equal((await middle('rev-parse', 'HEAD:nested/l eaf')).trim(), preview.steps[0].result);
});

test('a large native worktree baseline is referenced by Git when saving and restoring a small change', async (t) => {
  const h = await gitHarness(t);
  const big = join(h.repo, 'large.dat');
  await writeFile(big, '');
  await truncate(big, 257 * 1024 * 1024);
  await h.run('add', 'large.dat');
  await h.run('commit', '-m', 'large baseline');
  const id = await h.task();
  await h.service.prepare(id);
  const writer = await h.service.files(id, 'worker');
  await writer.writeFile('file.txt', 'small change\n');
  await h.service.artifacts.accept(id, randomUUID(), await writer.fingerprint());
  const accepted = await h.service.artifacts.inspect(id);
  assert.equal(accepted.accepted, true);
  const cleanup = await h.service.artifacts.cleanup(id, randomUUID(), accepted.token);
  const saved = await h.service.artifacts.savedArtifact(cleanup.snapshotId!);
  assert.deepEqual(
    saved.files.map((file) => file.path),
    ['file.txt'],
  );
  const restored = await h.service.artifacts.restore(
    await h.task(),
    randomUUID(),
    saved.id,
    'restore',
  );
  assert.equal(await readFile(join(restored.directory, 'file.txt'), 'utf8'), 'small change\n');
  assert.equal((await stat(join(restored.directory, 'large.dat'))).size, 257 * 1024 * 1024);
});

test('pages artifact changes by repository and rejects a stale page token', async (t) => {
  const h = await nested(t);
  const id = await h.task();
  const record = await h.service.prepare(id);
  const directory = join(record.directory, leafPath);
  for (let index = 0; index < 205; index++) {
    await writeFile(join(directory, `item-${String(index).padStart(3, '0')}.txt`), `${index}\n`);
  }
  const artifacts = h.service.artifacts;
  const preview = await artifacts.inspect(id);
  const leaf = preview.repositories!.at(-1)!;
  assert.equal(leaf.changeCount, 205);
  assert.equal(leaf.changes.length, 200);
  const page = await artifacts.artifactFiles(id, leafPath, leaf.changes.length, preview.token);
  assert.equal(page.total, 205);
  assert.deepEqual(
    page.changes.map((item) => item.path),
    ['item-200.txt', 'item-201.txt', 'item-202.txt', 'item-203.txt', 'item-204.txt'],
  );
  await writeFile(join(directory, 'item-204.txt'), 'changed externally');
  await assert.rejects(artifacts.artifactFiles(id, leafPath, 200, preview.token), {
    code: 'artifactChanged',
  });
});

test('in-place nested repositories preserve current child work and share checkout claims between windows', async (t) => {
  const h = await nested(t);
  const child = join(h.repo, leafPath);
  const leafGit = (...args: string[]) => h.git.checked(args, child);
  await writeFile(join(child, 'leaf.txt'), 'a local commit\n');
  await leafGit('add', '--', 'leaf.txt');
  await leafGit('commit', '-m', 'advance child');
  const childHead = (await leafGit('rev-parse', 'HEAD')).trim();
  await writeFile(join(child, 'leaf.txt'), 'staged child\n');
  await leafGit('add', '--', 'leaf.txt');
  await writeFile(join(child, 'leaf.txt'), 'unstaged child\n');
  const childIndex = await leafGit('show', ':leaf.txt');
  const childStorage = join(h.root, 'child-storage');
  await mkdir(childStorage);
  const claimsRoot = () => join(h.root, 'shared-claims');
  const parent = new TaskWorkspaces({ ...h.ports, claimsRoot }, h.git);
  const childWindow = new TaskWorkspaces(
    { ...h.ports, claimsRoot, folders: () => [child], storageRoot: () => childStorage },
    h.git,
  );
  const parentTask = await h.task();
  const childTask = await h.task();
  const runId = randomUUID();
  const claim = parent.claim(parentTask, 'Task with nested repositories', runId);
  const binding = await parent.prepare(
    parentTask,
    { mode: 'current' },
    undefined,
    undefined,
    undefined,
    claim,
  );
  assert.equal(binding.repositoryHeads?.[leafPath], childHead);
  assert.equal(await leafGit('show', ':leaf.txt'), childIndex);
  assert.equal(await readFile(join(child, 'leaf.txt'), 'utf8'), 'unstaged child\n');
  assert.equal(binding.startingChanges?.[leafPath][0][0], 'leaf.txt');
  await claim.release(true);
  await assert.rejects(childWindow.prepare(childTask, { mode: 'current' }), {
    code: 'workspaceOccupied',
  });
  const resumed = parent.claim(parentTask, 'Task with nested repositories', runId);
  await parent.claimBinding(resumed, binding);
  await parent.binding(parentTask, binding);
  await resumed.release();
  assert.equal((await childWindow.prepare(childTask, { mode: 'current' })).baseCommit, childHead);
});

test('recursive restore replaces a nested baseline directory with a saved file', async (t) => {
  const h = await nested(t);
  await mkdir(join(h.repo, 'notes/sub'), { recursive: true });
  await writeFile(join(h.repo, 'notes/sub/file.txt'), 'baseline');
  await h.run('add', 'notes');
  await h.run('commit', '-m', 'nested notes');
  const task = await h.task(),
    work = await h.service.prepare(task),
    artifacts = h.service.artifacts;
  await rm(join(work.directory, 'notes'), { recursive: true });
  await writeFile(join(work.directory, 'notes'), 'replacement');
  const snapshot = randomUUID();
  await artifacts.cleanup(task, snapshot, (await artifacts.inspect(task)).token);
  const restored = await artifacts.restore(await h.task(), randomUUID(), snapshot, 'notes');
  assert.equal(await readFile(join(restored.directory, 'notes'), 'utf8'), 'replacement');
});

for (const conflict of [false, true]) {
  test(
    conflict
      ? 'aborting a conflicting recursive merge keeps ignored and untracked preview notes'
      : 'aborting an untouched recursive publication preserves an external commit',
    async (t) => {
      const h = await nested(t),
        id = await h.task(),
        work = await h.service.prepare(id),
        artifacts = h.service.artifacts;
      await writeFile(join(work.directory, 'file.txt'), 'task version');
      await artifacts.accept(
        id,
        randomUUID(),
        await (await h.service.files(id, 'reviewer')).fingerprint(),
      );
      const committed = await artifacts.commit(
        id,
        randomUUID(),
        (await artifacts.inspect(id)).token,
        'task version',
      );
      if (conflict) {
        await writeFile(join(h.repo, 'file.txt'), 'external');
        await h.run('commit', '-am', 'conflict');
      }
      const targets = [
        { path: '', branch: 'main', head: (await h.run('rev-parse', 'HEAD')).trim() },
      ];
      const operation = randomUUID();
      const preview = (
        await artifacts.graphMergeAction(id, operation, 'preview', committed.token, targets)
      ).repositoryMerge!;
      if (conflict) {
        assert.equal(preview.state, 'conflicted');
        const directory = await artifacts.mergeDirectory(id, operation, '');
        await writeFile(join(directory, 'review-notes.txt'), 'user notes');
        await writeFile(join(directory, '.gitignore'), 'ignored.txt\n');
        await writeFile(join(directory, 'ignored.txt'), 'ignored notes');
        const aborted = await artifacts.graphMergeAction(id, operation, 'abort', preview.token);
        assert.equal(
          aborted.repositoryMerge?.steps.find((step) => step.path === '')?.directoryRetained,
          true,
        );
        assert.equal(await readFile(join(directory, 'review-notes.txt'), 'utf8'), 'user notes');
        assert.equal(await readFile(join(directory, 'ignored.txt'), 'utf8'), 'ignored notes');
      } else {
        const update = h.f.workspace.update.bind(h.f.workspace);
        let advance = true;
        h.f.workspace.update = async (key, value) => {
          await update(key, value);
          if (advance && JSON.stringify(value).includes('"state":"publishing"')) {
            advance = false;
            await h.run('commit', '--allow-empty', '-m', 'external during publish');
          }
        };
        await assert.rejects(artifacts.graphMergeAction(id, operation, 'publish', preview.token), {
          code: 'artifactChanged',
        });
        const external = await h.run('rev-parse', 'HEAD');
        const aborted = await artifacts.graphMergeAction(id, operation, 'abort', preview.token);
        assert.equal(aborted.repositoryMerge?.state, 'aborted');
        assert.equal(await h.run('rev-parse', 'HEAD'), external);
      }
    },
  );
}

test('a recursive editor token cannot open text edited during diff collection', async (t) => {
  const h = await nested(t),
    id = await h.task(),
    record = await h.service.prepare(id),
    artifacts = h.service.artifacts;
  const file = join(record.directory, leafFile);
  await writeFile(file, 'first');
  const listed = await artifacts.fileChanges(id);
  const read = h.git.checkedBytes.bind(h.git);
  let changed = false;
  h.git.checkedBytes = async (...args) => {
    if (!changed && args[0][0] === 'cat-file') {
      changed = true;
      await writeFile(file, 'new content');
    }
    return read(...args);
  };
  await assert.rejects(artifacts.fileDiff(id, leafFile, listed.token), { code: 'artifactChanged' });
  assert.equal(changed, true);
});
