export const editorContextLimit = 16 * 1024;
export const taskFileLimit = 2 * 1024 * 1024;

export interface EditorContext {
  source: 'project' | 'task';
  path: string;
  startLine: number;
  endLine: number;
  dirty: boolean;
  text: string;
}

export type FileDiffUnavailable = 'binary' | 'notRegular' | 'tooLarge';

export interface TaskFileChange {
  path: string;
  previousPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  unavailable?: FileDiffUnavailable;
}

export interface TaskFileChanges {
  token: string;
  files: TaskFileChange[];
}

export interface TaskFileDiff {
  file: TaskFileChange;
  original: string;
  modified: string;
}
