# DualMind 0.2.0 — Branch selection, parallel tasks and conversation turns

[简体中文](../zh/release-notes-0.2.0.md) · [Documentation](./README.md)

**Local source version prepared on December 3, 2026.** The extension ID is `Pro-qing.dual-mind`.

## Changes

- Use the current checkout and preserve staged, unstaged and untracked changes, including the current state of initialized submodules. Start a custom or DualMind branch in an independent checkout from HEAD, a local branch or a specific local commit. [Branch selection](./usage.md#development-branch-selection-development-builds)
- Run independent tasks in one workspace and pause, stop or recover them individually. DualMind checks actual checkout paths and the Git refs an operation writes for conflicts across windows. [Task lifecycle](./task-lifecycle.md)
- Read Reviewer, Worker and system turns in order within each request. Rework starts new turns. Resuming a saved run continues its existing turn, and the evidence panel locates the corresponding fold. [Conversation design](../design/v0.2.0/README.md)

## Installation

Verify `release/dual-mind-0.2.0.vsix` with its `.vsix.sha256` file before installation. [Install the local package](./usage.md#install-the-local-020-package)
