import { lstat, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { LocalStore } from '../core/store';
import type { TaskWorkspaces } from '../git/taskWorkspaces';
import { editorContextLimit, type EditorContext } from '../shared/editor';
import { OperationError } from '../shared/errors';

function relativePath(root: string, file: string): string | undefined {
  const relative = path.relative(root, file);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return undefined;
  }
  const parts = relative.split(path.sep);
  return parts.some((part) => part.toLowerCase() === '.git') ? undefined : parts.join('/');
}

export class EditorContextCapture implements vscode.Disposable {
  private editors: vscode.TextEditor[] = [];
  private readonly subscriptions: vscode.Disposable[];
  constructor(
    private readonly workspaces: Pick<TaskWorkspaces, 'editorProject' | 'editorTaskDirectory'>,
    private readonly store: Pick<LocalStore, 'publicEditorContext'>,
  ) {
    this.remember(vscode.window.activeTextEditor);
    this.subscriptions = [
      vscode.window.onDidChangeActiveTextEditor((editor) => this.remember(editor)),
      vscode.window.tabGroups.onDidChangeTabs(() => this.removeClosed()),
      vscode.workspace.onDidCloseTextDocument((document) => {
        this.editors = this.editors.filter((editor) => editor.document !== document);
      }),
    ];
  }
  private remember(editor: vscode.TextEditor | undefined) {
    if (editor?.document.uri.scheme === 'file') {
      this.editors = [editor, ...this.editors.filter((item) => item.document !== editor.document)];
    }
  }
  private removeClosed() {
    const open = new Set(
      vscode.window.tabGroups.all.flatMap((group) =>
        group.tabs.flatMap((tab) =>
          tab.input instanceof vscode.TabInputText ? [tab.input.uri.toString()] : [],
        ),
      ),
    );
    const active = vscode.window.activeTextEditor;
    this.editors = this.editors.filter(
      (editor) =>
        !editor.document.isClosed &&
        (editor === active || open.has(editor.document.uri.toString())),
    );
  }
  async capture(taskId?: string): Promise<EditorContext> {
    if (!vscode.workspace.isTrusted || vscode.env.remoteName) {
      throw new OperationError('editorContextUnavailable');
    }
    this.remember(vscode.window.activeTextEditor);
    this.removeClosed();
    const editor = this.editors[0];
    if (!editor) {
      throw new OperationError('editorContextUnavailable');
    }
    const { document, selection } = editor;
    const file = path.resolve(document.uri.fsPath);
    const version = document.version;
    const dirty = document.isDirty;
    const range = selection.isEmpty
      ? new vscode.Range(
          0,
          0,
          document.lineCount - 1,
          document.lineAt(document.lineCount - 1).text.length,
        )
      : selection;
    const project = await this.workspaces.editorProject(taskId);
    const actual = await realpath(file).catch(() => undefined);
    const stat = await lstat(file).catch(() => undefined);
    if (!actual || path.relative(actual, file) || !stat?.isFile() || stat.nlink !== 1) {
      throw new OperationError('editorContextUnavailable');
    }
    const projectPath = relativePath(project, actual);
    const taskPath =
      !projectPath && taskId
        ? relativePath(await this.workspaces.editorTaskDirectory(taskId), actual)
        : undefined;
    if (!projectPath && !taskPath) {
      throw new OperationError('editorContextUnavailable');
    }

    this.removeClosed();
    if (
      !this.editors.includes(editor) ||
      document.version !== version ||
      document.isDirty !== dirty
    ) {
      throw new OperationError('editorContextChanged');
    }
    if (document.offsetAt(range.end) - document.offsetAt(range.start) > editorContextLimit) {
      throw new OperationError('editorContextTooLarge');
    }
    const text = document.getText(range);
    if (Buffer.byteLength(text) > editorContextLimit) {
      throw new OperationError('editorContextTooLarge');
    }
    const endAtLineStart = !selection.isEmpty && range.end.character === 0;
    return (await this.store.publicEditorContext({
      source: projectPath ? 'project' : 'task',
      path: projectPath ?? taskPath,
      startLine: range.start.line + 1,
      endLine: range.end.line + (endAtLineStart ? 0 : 1),
      dirty,
      text,
    }))!;
  }
  dispose() {
    for (const subscription of this.subscriptions) {
      subscription.dispose();
    }
    this.editors = [];
  }
}
