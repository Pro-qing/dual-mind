import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { localPathKey } from '../../src/git/pathIdentity';
import { GitProcess } from '../../src/git/process';
import {
  TaskWorkspaces,
  taskGitStorageKey,
  type TaskGitWorkspace,
} from '../../src/git/taskWorkspaces';
import { gitHarness } from './gitFixture';

test('Windows path identity folds only the letter of a drive-absolute path', () => {
  const directory = String.raw`C:\Work\Project\file.txt`;
  assert.equal(localPathKey(String.raw`c:\Work\Project\file.txt`, 'win32'), directory);
  assert.equal(localPathKey('c:/Work/Project', 'win32'), 'C:/Work/Project');
  for (const otherPath of [
    String.raw`D:\Work\Project\file.txt`,
    String.raw`C:\work\Project\file.txt`,
    String.raw`C:\Work\Project\File.txt`,
  ]) {
    assert.notEqual(localPathKey(otherPath, 'win32'), localPathKey(directory, 'win32'));
  }
  assert.equal(localPathKey('c:Project', 'win32'), 'c:Project');
  assert.equal(
    localPathKey(String.raw`\\Server\Share\File`, 'win32'),
    String.raw`\\Server\Share\File`,
  );
  assert.equal(localPathKey('c:/Work/Project', 'linux'), 'c:/Work/Project');
  assert.notEqual(localPathKey('/tmp/Project', 'linux'), localPathKey('/tmp/project', 'linux'));
});

function flipDriveLetter(absolutePath: string): string {
  const driveLetter = absolutePath.charAt(0);
  const upperCase = driveLetter.toUpperCase();
  return (
    (driveLetter === upperCase ? driveLetter.toLowerCase() : upperCase) + absolutePath.slice(1)
  );
}

test(
  'Windows drive aliases preserve preparation, legacy bindings, file diffs and task integration',
  { skip: process.platform !== 'win32' },
  async (testContext) => {
    const harness = await gitHarness(testContext);
    assert.match(harness.storage, /^[a-z]:\\/i);
    const lowerStorage = harness.storage.charAt(0).toLowerCase() + harness.storage.slice(1);
    const upperStorage = flipDriveLetter(lowerStorage);
    let storage = lowerStorage;
    const ports = { ...harness.ports, storageRoot: () => storage };
    const workspaces = new TaskWorkspaces(ports, harness.git);

    const firstId = await harness.task();
    const first = await workspaces.prepare(firstId);
    storage = upperStorage;
    assert.deepEqual(await workspaces.prepare(firstId), first);

    class InterruptedGit extends GitProcess {
      override checked(args: readonly string[], cwd: string): Promise<string> {
        if (args[0] === 'worktree' && args[1] === 'add') {
          throw new Error('Interrupted before worktree creation');
        }
        return super.checked(args, cwd);
      }
    }
    const taskId = await harness.task();
    const interrupted = new TaskWorkspaces(ports, new InterruptedGit({ env: harness.env }));
    await assert.rejects(interrupted.prepare(taskId), { code: 'gitFailed' });
    const registry = structuredClone(
      harness.f.workspace.get<{ version: 1; entries: TaskGitWorkspace[] }>(taskGitStorageKey, {
        version: 1,
        entries: [],
      }),
    );
    const intent = registry.entries.find((entry) => entry.taskId === taskId);
    assert.ok(intent);
    assert.equal(intent.phase, 'preparing');
    intent.repository = flipDriveLetter(intent.repository);
    intent.commonDir = flipDriveLetter(intent.commonDir);
    const previousHash = createHash('sha256').update(intent.commonDir).digest('hex').slice(0, 16);
    intent.directory = join(lowerStorage, 'task-worktrees', previousHash, taskId);
    await harness.f.workspace.update(taskGitStorageKey, registry);

    const resumed = await workspaces.prepare(taskId);
    assert.equal(resumed.phase, 'ready');
    assert.equal(resumed.directory, intent.directory);
    assert.equal(resumed.branch, intent.branch);
    assert.equal(resumed.baseCommit, intent.baseCommit);
    const reader = await workspaces.files(taskId, 'reviewer', {
      ...resumed,
      directory: flipDriveLetter(resumed.directory),
      repository: flipDriveLetter(resumed.repository),
      commonDir: flipDriveLetter(resumed.commonDir),
    });
    assert.equal(await reader.readFile('file.txt'), 'baseline\n');

    await writeFile(join(resumed.directory, 'file.txt'), 'accepted result\n');
    const { artifacts } = workspaces;
    const preview = await artifacts.fileChanges(taskId);
    const diff = await artifacts.fileDiff(taskId, 'file.txt', preview.token);
    assert.equal(diff.original, 'baseline\n');
    assert.equal(diff.modified, 'accepted result\n');
    await artifacts.accept(taskId, randomUUID(), await reader.fingerprint());
    const ready = await artifacts.inspect(taskId);
    const committed = await artifacts.commit(taskId, randomUUID(), ready.token, 'Save result');
    assert.equal(committed.state, 'committed');
    const committedPreview = await artifacts.fileChanges(taskId);
    assert.equal(
      (await artifacts.fileDiff(taskId, 'file.txt', committedPreview.token)).modified,
      'accepted result\n',
    );

    await harness.run('branch', 'target');
    storage = lowerStorage;
    const merged = await artifacts.merge(taskId, randomUUID(), committed.token, 'target');
    assert.equal(merged.merge?.temporary, true);
    assert.equal(merged.merge?.state, 'integrated');
    assert.equal(merged.merge?.directoryRetained, false);
    assert.equal((await harness.run('show', 'target:file.txt')).trim(), 'accepted result');
    assert.equal(await readFile(join(harness.repo, 'file.txt'), 'utf8'), 'baseline\n');

    storage = upperStorage;
    const cleaned = await artifacts.cleanup(taskId, randomUUID(), merged.token);
    assert.equal(cleaned.state, 'cleaned');
    await assert.rejects(readFile(join(resumed.directory, 'file.txt')), { code: 'ENOENT' });
    assert.equal(await readFile(join(first.directory, 'file.txt'), 'utf8'), 'baseline\n');
  },
);
