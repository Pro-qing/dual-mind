import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { TaskFileDiff } from '../shared/editor';
import { OperationError } from '../shared/errors';

const scheme = 'dualmind-task-diff';
const previewLimit = 16;

interface DiffDocuments {
  taskId: string;
  original: vscode.Uri;
  modified: vscode.Uri;
  snapshot: TaskFileDiff;
  opening: boolean;
}

export class EditorDiffDocuments implements vscode.Disposable {
  private readonly previews = new Map<string, DiffDocuments>();
  private readonly subscriptions: vscode.Disposable[];
  constructor() {
    this.subscriptions = [
      vscode.workspace.registerTextDocumentContentProvider(scheme, {
        provideTextDocumentContent: (uri) => this.content(uri),
      }),
      vscode.window.tabGroups.onDidChangeTabs(() => this.removeClosed()),
    ];
  }
  private preview(uri: vscode.Uri): DiffDocuments | undefined {
    if (uri.scheme !== scheme) {
      return undefined;
    }
    const value = this.previews.get(uri.authority);
    if (
      value &&
      [value.original, value.modified].some((side) => side.toString() === uri.toString())
    ) {
      return value;
    }
    return undefined;
  }
  private content(uri: vscode.Uri): string {
    const preview = this.preview(uri);
    if (!preview) {
      throw new OperationError('editorDiffUnavailable');
    }
    return uri.query === 'base' ? preview.snapshot.original : preview.snapshot.modified;
  }
  private removeClosed() {
    const open = new Set<string>();
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        if (tab.input instanceof vscode.TabInputTextDiff) {
          for (const side of [tab.input.original, tab.input.modified]) {
            if (side.scheme === scheme) {
              open.add(side.authority);
            }
          }
        } else if (tab.input instanceof vscode.TabInputText && tab.input.uri.scheme === scheme) {
          open.add(tab.input.uri.authority);
        }
      }
    }
    for (const [id, preview] of this.previews) {
      if (!preview.opening && !open.has(id)) {
        this.previews.delete(id);
      }
    }
  }
  async open(taskId: string, snapshot: TaskFileDiff, title: string): Promise<void> {
    this.removeClosed();
    if (this.previews.size >= previewLimit) {
      throw new OperationError('editorDiffLimit');
    }
    const authority = randomUUID();
    const original = vscode.Uri.from({
      scheme,
      authority,
      path: `/${snapshot.file.previousPath ?? snapshot.file.path}`,
      query: 'base',
    });
    const modified = vscode.Uri.from({
      scheme,
      authority,
      path: `/${snapshot.file.path}`,
      query: 'worktree',
    });
    const preview = { taskId, original, modified, snapshot, opening: true };
    this.previews.set(authority, preview);
    try {
      await vscode.commands.executeCommand('vscode.diff', original, modified, title, {
        preview: false,
      });
      preview.opening = false;
    } catch (error) {
      this.previews.delete(authority);
      throw error;
    }
  }
  taskFor(resource: unknown): string {
    if (!vscode.workspace.isTrusted) {
      throw new OperationError('workspaceUntrusted');
    }
    const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const activeResource =
      active instanceof vscode.TabInputTextDiff
        ? active.modified
        : active instanceof vscode.TabInputText
          ? active.uri
          : undefined;
    const uri = resource instanceof vscode.Uri ? resource : activeResource;
    const taskId = uri && this.preview(uri)?.taskId;
    if (!taskId) {
      throw new OperationError('editorDiffUnavailable');
    }
    return taskId;
  }
  dispose() {
    for (const subscription of this.subscriptions) {
      subscription.dispose();
    }
    this.previews.clear();
  }
}
