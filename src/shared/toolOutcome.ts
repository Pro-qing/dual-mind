import type { AppError } from './errors';
export const reviewCorrectionLimit = 2;
export const workerCompletionMissLimit = 2;
export const toolPauseCounts = {
  repeatedToolFailure: 3,
  toolBatchRejected: 3,
  reviewCorrectionExhausted: reviewCorrectionLimit,
  workerCompletionExhausted: workerCompletionMissLimit,
};
export type ToolStatus = 'succeeded' | 'failed' | 'rejected' | 'skipped' | 'cancelled' | 'unknown';
export interface ToolOutcome {
  operationId: string;
  callId: string;
  requestId: string;
  tool: string;
  execution: 'notStarted' | 'executed' | 'unknown';
  status: ToolStatus;
  commandId?: string;
  fault?: AppError;
  causedBy?: string;
}
export interface ToolBudget {
  turn: number;
  corrections: number;
  reviewCorrections?: number;
  workerCompletionMisses?: number;
  calls?: number;
  failures?: Record<string, { key: string; count: number; operationId: string }>;
}
export interface ToolPause {
  reason: keyof typeof toolPauseCounts;
  budgetKey: string;
  tool: string;
  operationId: string;
  count: number;
}
