# DualMind 0.1.8 — Git worktrees and recursive submodules

[简体中文](../zh/release-notes-0.1.8.md) · [Documentation](./README.md)

**Local source version prepared on December 3, 2026.** The extension ID is `Pro-qing.dual-mind`.

## Changes

- Open a linked worktree or an initialized submodule directly, or run a dedicated task from a repository with recursive submodules. Dedicated preparation also supports detached HEAD and checks out submodules at the baseline's recorded commits. [Workspace options](./usage.md#development-branch-selection-development-builds)
- The results panel groups file and gitlink changes by repository. Acceptance records cover every participating repository. Commits proceed from children to parents. Integration previews resolve conflicts in isolation before confirmed local branch updates, with saved progress for retries. [Task results](./task-lifecycle.md#worktrees-and-task-completion)
- Snapshot sizes count the changes to preserve. Restoration rebuilds the workspaces and recovers staged and unstaged changes per repository. [Cleanup and restoration](./task-lifecycle.md#preservation-cleanup-and-restoration)

## Validation

Local regressions cover nested submodule preparation, command execution, integration conflict resolution, interrupted operations and snapshot restoration. An isolated trial with local `work_v2` objects verified that `perception` resolves at the pinned commit `e368c1a` and that the large baseline supports acceptance, snapshot cleanup and restoration.

## Installation

Verify `release/dual-mind-0.1.8.vsix` with its `.vsix.sha256` file before installation. [Install the local package](./usage.md#install-the-local-018-package)
