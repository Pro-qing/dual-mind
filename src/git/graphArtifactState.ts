import type { RepositoryMergePreview, SavedArtifact } from '../shared/artifacts';
import { OperationError } from '../shared/errors';
import type { TaskGitWorkspace } from '../shared/execution';
import type { GitProcess } from './process';
import type { ArtifactPorts } from './taskArtifacts';

export interface GraphCommit {
  id: string;
  message: string;
  acceptedRunId?: string;
  steps: {
    path: string;
    before: string;
    content: string;
    index: string;
    staging?: boolean;
    tree?: string;
    result?: string;
  }[];
  result?: string;
}
export interface GraphCleanup {
  id: string;
  snapshotId: string;
  token: string;
  stage: 'saving' | 'removing' | 'cleaned';
  removed: string[];
}
export interface GraphMerge extends RepositoryMergePreview {
  revision: string;
  steps: (RepositoryMergePreview['steps'][number] & {
    source: string;
    starting?: boolean;
    checkoutUpdated?: boolean;
    refUpdateStarted?: boolean;
    tree?: string;
  })[];
}
export interface GraphArtifactEntry {
  taskId: string;
  accepted?: { runId: string; revision: string; content: string };
  graphCommit?: GraphCommit;
  graphCleanup?: GraphCleanup;
  graphMerge?: GraphMerge;
  restore?: { operationId: string; snapshotId: string; complete: boolean };
}
export interface GraphArtifactContext {
  git: GitProcess;
  record: TaskGitWorkspace;
  entry: GraphArtifactEntry;
  ports: ArtifactPorts;
  save(snapshot?: SavedArtifact): Promise<void>;
  snapshot(id: string): SavedArtifact | undefined;
}
export function checkArtifactToken(actual: string, expected: string) {
  if (!actual || actual !== expected) {
    throw new OperationError('artifactChanged');
  }
}
export function graphManaged(record: TaskGitWorkspace) {
  if (record.graph?.mode !== 'isolated') {
    throw new OperationError('artifactManagedOnly');
  }
  if (record.lifecycle === 'cleaned') {
    throw new OperationError('workspaceArchived');
  }
}
export const graphMergeActive = (entry: GraphArtifactEntry) =>
  Boolean(entry.graphMerge && !['aborted', 'integrated'].includes(entry.graphMerge.state));
