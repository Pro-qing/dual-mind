import type { TaskDraft, TaskInput } from './model';
import type { GitDirectoryIdentity } from './execution';

export interface ArtifactFile {
  path: string;
  mode: number;
  hash: string;
  bytes: number;
  kind: 'file' | 'link' | 'missing';
}
export interface SavedRepository {
  path: string;
  parent?: string;
  name?: string;
  url?: string;
  source?: GitDirectoryIdentity;
  sourceBranch?: string;
  localGitDir?: string;
  head: string;
  index: string;
  anchor: string;
  objects: string;
  files: ArtifactFile[];
  excluded: string[];
}
export interface SavedArtifact {
  delta?: true;
  index?: string;
  repositories?: SavedRepository[];
  id: string;
  taskId: string;
  taskName: string;
  createdAt: string;
  repository: string;
  commonDir: string;
  baseCommit: string;
  sourceBranch: string;
  branch: string;
  head: string;
  headRef: string;
  stash?: string;
  stashRef?: string;
  files: ArtifactFile[];
  excluded: string[];
  missingDirectory?: boolean;
  ready: boolean;
  task?: TaskDraft;
}
export interface ArtifactMerge {
  operationId: string;
  sourceHead: string;
  targetBranch: string;
  targetHead: string;
  directory: string;
  temporary: boolean;
  state: 'preparing' | 'merging' | 'conflicted' | 'integrated' | 'aborted';
  resultHead?: string;
  hadConflicts?: boolean;
  verificationRequired?: boolean;
  directoryRetained?: boolean;
}
export const artifactPageSize = 200;
export interface RepositoryChange {
  path: string;
  status: string;
  origin?: 'existing' | 'new' | 'modified' | 'restored';
  gitlink?: boolean;
  before?: string;
  after?: string;
  index?: string;
}
export interface RepositoryChangePage {
  changes: RepositoryChange[];
  offset: number;
  total: number;
}
export interface ArtifactRepository {
  path: string;
  baseCommit: string;
  head: string;
  sourceBranch?: string;
  branchHeads: Record<string, string>;
  needsMerge: boolean;
  changes: RepositoryChange[];
  changeCount: number;
}
export interface RepositoryMergeTarget {
  path: string;
  branch: string;
  head: string;
}
export interface RepositoryMergeStep extends RepositoryMergeTarget {
  result?: string;
  published?: boolean;
  directoryRetained?: boolean;
  directory: string;
  conflicts?: string[];
}
export interface RepositoryMergePreview {
  operationId: string;
  state: 'preparing' | 'conflicted' | 'previewed' | 'publishing' | 'integrated' | 'aborted';
  steps: RepositoryMergeStep[];
  verificationRequired?: boolean;
  token?: string;
}
export interface TaskArtifactStatus {
  repositories?: ArtifactRepository[];
  repositoryMerge?: RepositoryMergePreview;
  changedFiles?: { path: string; status: string; previousPath?: string }[];
  pendingCommitMessage?: string;
  restore?: { operationId: string; snapshotId: string; complete: boolean };
  taskId: string;
  managed: boolean;
  directory: string;
  branch: string;
  sourceBranch: string;
  baseCommit: string;
  head: string;
  token: string;
  changes: string;
  files: string[];
  excluded: string[];
  accepted: boolean;
  acceptedRunId?: string;
  state: 'ready' | 'committed' | 'conflicted' | 'integrated' | 'cleaned';
  missingDirectory?: boolean;
  snapshotId?: string;
  commitOperationId?: string;
  cleanupOperationId?: string;
  merge?: ArtifactMerge;
  conflicts?: string[];
}
export type ArtifactAction =
  | { kind: 'git.artifacts'; taskId: string }
  | { kind: 'git.artifactFiles'; taskId: string; path: string; offset: number; token: string }
  | { kind: 'git.commit'; taskId: string; operationId: string; token: string; message: string }
  | {
      kind: 'git.merge';
      taskId: string;
      operationId: string;
      token: string;
      targetBranch: string;
      expectedTargetHead?: string;
    }
  | {
      kind: 'git.merge.check' | 'git.merge.complete' | 'git.merge.abort';
      taskId: string;
      operationId: string;
    }
  | {
      kind: 'git.graph.preview';
      taskId: string;
      operationId: string;
      token: string;
      targets: RepositoryMergeTarget[];
    }
  | { kind: 'git.graph.publish'; taskId: string; operationId: string; token: string }
  | { kind: 'git.graph.abort'; taskId: string; operationId: string }
  | { kind: 'git.cleanup'; taskId: string; operationId: string; token: string }
  | { kind: 'git.saved' }
  | { kind: 'git.openMerge'; taskId: string; operationId: string; repositoryPath?: string }
  | { kind: 'task.followup'; taskId: string; operationId: string; input: TaskInput }
  | { kind: 'git.restore'; snapshotId: string; operationId: string; input: TaskInput };
