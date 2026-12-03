# Worktrees, context summaries, and task artifacts

[简体中文](../zh/task-lifecycle.md) · [UI proposal](./task-lifecycle-proposal.md) · [Protocol](./protocol.md)

These features were implemented and archived during 0.0.5 development on November 23, 2026, and have been available since [0.0.6](./release-notes-0.0.6.md). Managed bases, automatic context summaries, and artifact operations now have both host and frontend support. Scenes 28–34 were approved during that implementation round; settings, commit/merge/cleanup and restoration controls are connected. [Tool-error handling](./tool-errors.md) is integrated too. Original tags and releases remain intact.

The work-preservation approach was informed by The Pair 3.0.4 at local commit `dace8ea`; implementation uses DualMind's TypeScript services without copying Rust source. Semantic summarization is new here, rather than The Pair's fixed history-window trimming.

## Worktrees and task completion

A dedicated or custom branch can use the current HEAD, a local branch or a specific local commit as its base. Recursive checkouts use extension workspace storage. In-place execution carries existing changes forward. Artifacts distinguish existing changes from files added, updated or restored during the task. Switching to another branch requires a clean checkout and confirmation.

Reviewer approval finishes execution and records acceptance for the workspace content. The results panel groups file changes and gitlinks by repository. A change to any participating repository invalidates its acceptance. Commit checks the reviewed content and records each repository's original and resulting HEAD. Recursive commits run from the deepest repository upward. Each parent records the resulting commits of its children. Retrying the same operation resumes from the saved steps.

For a recursive task, choose a local target branch for each affected repository, then **Preview integration**. DualMind merges in isolation and records the children's merge results in their parent gitlinks. Resolve and stage conflicts in the preview directory, then preview again. **Confirm local branch updates** rechecks the targets and applies the preview from deepest to root. Checked-out targets must be safe to fast-forward. The results panel shows progress if a ref update is interrupted. Retry the same operation to verify completed steps and update pending targets. An integrated result is marked for verification. Single-repository worktrees retain the existing merge dialog and conflict workflow.

## Preservation, cleanup, and restoration

Cleanup saves and verifies the changes in each managed checkout before removing it. Recursive snapshots retain each repository's HEAD and index tree under stable Git references, along with copies of changed files outside the checkout. They preserve staged, unstaged, untracked and nonregenerable ignored files, plus gitlink state. Single-repository snapshots use stable stash and commit references. Older saved snapshots remain readable.

The 256 MiB snapshot limit counts the file changes to preserve. Clean baseline files are referenced through Git objects. Wholly untracked generated directories such as `node_modules`, `build` and `.cache` can be excluded. Directories containing tracked files remain eligible for preservation. The scan checks for unregistered nested Git repositories before removal. File contents, symbolic links and regular-file permissions are saved.

Choose **Restore saved artifacts** to create another task from the snapshot. DualMind recreates the checkout, restores files and index state per repository, and requires fresh acceptance. An interrupted operation retains its journal and saved data so you can retry. Cleanup retains task history, and snapshots remain available after task deletion. A follow-up starts from the integrated root target or the selected base.

## Automatic context summaries

Each role has its own request context. The default window is an **estimated 32,768 tokens**, reserving 4,096 for output. `contextWindows[modelId]` on a connection overrides the window, accepting 8,192–4,194,304. Older connection saves that omit the field preserve existing overrides; an empty object clears them. Configuration is available in the Model context settings category.

Estimate the whole serialized request at UTF-8 bytes divided by two, including policy, tool definitions, and protocol packaging; raise the conservative ratio when returned input usage requires it. Compact at 80% of available input or 80% of the separate 512 KiB request-size guard, targeting approximately 50% of the input budget. Byte size is not a model's token capacity.

Use the current role's endpoint/model with only the internal `submit_context_summary` tool. Preserve public goals, constraints, decisions, outstanding issues, and operation references; the host supplies immutable role rules, original requirements, current plan/cursor, and pending user messages. Prefer the most recent four complete exchanges and reduce their count to fit. Never split calls from results. Responses private reasoning is neither summarized nor persisted.

Chunk old history on UTF-8 code-point boundaries, with at most eight summary requests per compaction and a 12 KiB summary limit. Tool results over 12,000 bytes become excerpts with operation IDs; `read_operation` retains paged full access. Public conversation, command output, and acceptance records are not deleted by compaction.

Recognized HTTP/stream context errors halve that role's effective budget and trigger another compaction, at most twice for one business request. No reduction, oversized fixed instructions, summary failure, or persistence failure stops advancement and retains recoverable records. Summaries do not spend work rounds or reset tool, correction, or transport retry budgets. Model/tool call counts are diagnostic counters, without cumulative limits. The 64 MiB execution-record limit still applies independently.

## Three different recovery records

| Record                     | Content                                                                | Purpose                                                    |
| -------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------- |
| Context summary            | One role's public facts, covered operation position, digest and budget | Smaller model requests and factual memory after reload     |
| Execution recovery journal | Phase, plan, evidence, operation status and process identity           | Resume the same run without replaying completed operations |
| Git artifact snapshot      | Files, index state, base/commits and stable refs                       | Restore a new task after cleanup or task deletion          |

Write and sync the summary first, persist its checkpoint reference second, then replace memory. Recovery validates run, role, digest, and coverage and reconstructs public context rather than replaying private protocol messages. Stop, persistence failure, stale-generation replies, and unknown-process rules remain in force.

See the [development log](./development-log.md) for executed checks, platforms, and actual UI validation.
