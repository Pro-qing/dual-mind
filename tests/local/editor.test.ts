import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LocalStore } from '../../src/core/store';
import { editorContextLimit, taskFileLimit, type EditorContext } from '../../src/shared/editor';
import { fixture, taskInput } from './fixtures';
import { gitHarness } from './gitFixture';

test('editor attachment is bounded by UTF-8 bytes, redacted, persisted and removable', async () => {
  const workspace = fixture();
  await workspace.store.dispatch({
    kind: 'connection.save',
    input: { name: 'Editor fixture', baseUrl: 'http://localhost:12345', defaultModel: '' },
  });
  const connection = (await workspace.store.snapshot()).connections[0];
  await workspace.store.dispatch({ kind: 'connection.key', id: connection.id });
  const context: EditorContext = {
    source: 'project',
    path: 'src/fixtures.ts',
    startLine: 3,
    endLine: 6,
    dirty: true,
    text: 'selected sample\napi_key = "sample-value"\nBearer test-only-key\n',
  };
  const redacted = await workspace.store.publicEditorContext(context);
  assert.deepEqual(redacted, {
    ...context,
    text: 'selected sample\napi_key = [redacted]\nBearer [redacted]\n',
  });
  const id = await workspace.store.dispatch({
    kind: 'task.save',
    input: taskInput({ editorContext: context }),
  });
  const reopened = new LocalStore(workspace.ports);
  assert.deepEqual((await reopened.snapshot()).tasks[0].editorContext, redacted);
  assert.equal(
    JSON.stringify(workspace.workspace.values.get('dualMind.local.workspace.v1')).includes(
      'sample-value',
    ),
    false,
  );
  await assert.rejects(
    workspace.store.publicEditorContext({ ...context, path: '../outside.txt' }),
    {
      code: 'editorContextInvalid',
    },
  );
  await assert.rejects(
    workspace.store.publicEditorContext({ ...context, text: '中'.repeat(editorContextLimit) }),
    {
      code: 'editorContextTooLarge',
    },
  );
  await reopened.dispatch({ kind: 'task.save', id, input: taskInput() });
  assert.equal((await reopened.snapshot()).tasks[0].editorContext, undefined);
});

test('task file diffs compare with the fixed baseline before and after a commit', async (testContext) => {
  const harness = await gitHarness(testContext);
  await writeFile(join(harness.repo, '.gitignore'), 'ignored.txt\n');
  await writeFile(join(harness.repo, 'gone.txt'), 'delete me\n');
  await writeFile(join(harness.repo, 'old name.txt'), 'rename me\n');
  await harness.run('add', '.');
  await harness.run('commit', '-m', 'files for the fixed baseline');
  const taskId = await harness.task();
  const { directory } = await harness.service.prepare(taskId);
  const artifacts = harness.service.artifacts;
  await writeFile(join(directory, 'file.txt'), 'new text\n');
  await writeFile(join(directory, 'added.txt'), 'added\n');
  await writeFile(join(directory, 'binary.txt'), Buffer.from([255, 0]));
  await writeFile(join(directory, 'large.txt'), Buffer.alloc(taskFileLimit + 1, 65));
  await writeFile(join(directory, 'ignored.txt'), 'excluded from task diffs\n');
  await rm(join(directory, 'gone.txt'));
  await rename(join(directory, 'old name.txt'), join(directory, 'new name.txt'));
  await harness.git.checked(['add', '-A', '--', 'old name.txt', 'new name.txt'], directory);
  const preview = await artifacts.fileChanges(taskId);
  assert.deepEqual(preview.files, [
    { path: 'added.txt', status: 'added' },
    { path: 'binary.txt', status: 'added', unavailable: 'binary' },
    { path: 'file.txt', status: 'modified' },
    { path: 'gone.txt', status: 'deleted' },
    { path: 'large.txt', status: 'added', unavailable: 'tooLarge' },
    { path: 'new name.txt', previousPath: 'old name.txt', status: 'renamed' },
  ]);
  for (const [filename, original, modified] of [
    ['file.txt', 'baseline\n', 'new text\n'],
    ['added.txt', '', 'added\n'],
    ['gone.txt', 'delete me\n', ''],
    ['new name.txt', 'rename me\n', 'rename me\n'],
  ]) {
    const diff = await artifacts.fileDiff(taskId, filename, preview.token);
    assert.equal(diff.original, original);
    assert.equal(diff.modified, modified);
  }
  await assert.rejects(artifacts.fileDiff(taskId, 'binary.txt', preview.token), {
    code: 'editorDiffUnavailable',
  });
  await assert.rejects(artifacts.fileDiff(taskId, '../outside.txt', preview.token), {
    code: 'artifactUnsafe',
  });
  await writeFile(join(directory, 'file.txt'), 'next text\n');
  await assert.rejects(artifacts.fileDiff(taskId, 'file.txt', preview.token), {
    code: 'artifactChanged',
  });
  const status = await artifacts.inspect(taskId);
  await artifacts.commit(taskId, randomUUID(), status.token, 'Save task changes');
  const committed = await artifacts.fileChanges(taskId);
  assert.deepEqual(committed.files, preview.files);
  assert.notEqual(committed.token, preview.token);
  assert.equal(
    (await artifacts.fileDiff(taskId, 'file.txt', committed.token)).modified,
    'next text\n',
  );
  assert.equal(await readFile(join(harness.repo, 'file.txt'), 'utf8'), 'baseline\n');
});

test(
  'diffs mark symbolic links and use the registered task identity',
  { skip: process.platform === 'win32' },
  async (testContext) => {
    const harness = await gitHarness(testContext);
    const first = await harness.task();
    const second = await harness.task();
    await harness.service.prepare(first, { mode: 'current' });
    await harness.service.prepare(second, { mode: 'current' });
    const artifacts = harness.service.artifacts;
    await symlink('file.txt', join(harness.repo, 'link.txt'));
    await writeFile(join(harness.repo, 'file.txt'), 'project modification\n');
    const manifest = await artifacts.fileChanges(first);
    assert.deepEqual(
      manifest.files.find((file) => file.path === 'link.txt'),
      { path: 'link.txt', status: 'added', unavailable: 'notRegular' },
    );
    await assert.rejects(artifacts.fileDiff(second, 'file.txt', manifest.token), {
      code: 'artifactChanged',
    });
  },
);
