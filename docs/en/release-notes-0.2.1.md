# DualMind 0.2.1 — Reliability, recovery and performance fixes

[简体中文](../zh/release-notes-0.2.1.md) · [Documentation](./README.md)

**Local source version prepared on December 7, 2026.** The extension ID is `Pro-qing.dual-mind`.

## Changes

- Restore unstaged deletions and files that replaced nested directories, including deletions in older snapshots. Abort interrupted merges before target updates. A recursive merge preview keeps its directory and reports the path when it contains files saved during review.
- Reject a stale editor diff token when the file changes during the read. Batch baseline object reads, narrow single-file reads to the selected repository, and show individual skip reasons for untracked files in review previews.
- Store each run summary separately. Deleting an interrupted task reclaims its idle workspace lease and removes its run and conversation logs. Follow-up tasks can reuse the original pinned commit on a detached checkout.
- Deliver feedback on the first Worker turn after resuming. Retry failed chat and evidence reads, keep manual paging responsive, and allow correction after a derived-task form validation error.
- Accept mixed-case event-stream media types and delayed Anthropic usage. Report malformed tool arguments. Check the VSIX before replacing the destination package.

## Installation

Verify `release/dual-mind-0.2.1.vsix` with its `.vsix.sha256` file before installation. [Install the local package](./usage.md#install-the-local-021-package)
