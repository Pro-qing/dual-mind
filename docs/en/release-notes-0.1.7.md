# DualMind 0.1.7 — Large Git repositories

[简体中文](../zh/release-notes-0.1.7.md) · [Documentation](./README.md)

**Local source version prepared on December 2, 2026.** The extension ID is `Pro-qing.dual-mind`.

## Changes

- New task creation and execution preparation stream Git index, tree and status records when checking for submodules or uncommitted changes. A complete Git result, such as a diff, has a combined stdout and stderr limit of 2 MiB.
- Stopping execution cancels the Git command preparing its workspace. An interrupted preparation retains its record for retry. Git errors report the command category, stage, observed byte counts and applicable limit. [Architecture](./architecture.md)

## Validation

The regression covers loading repository information and preparing the task workspace in a clean temporary repository with more than 2 MiB of index and tree output. The implementation passed `npm run check` on Ubuntu 20.04 with Node.js 24.22.3 and Git 2.25.1.
