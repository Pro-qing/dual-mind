# DualMind 0.1.5 — Review handoff and Worker recovery

[简体中文](../zh/release-notes-0.1.5.md) · [Documentation](./README.md)

**Local version prepared on December 2, 2026.** The extension ID is `Pro-qing.dual-mind`.

## Changes

- When the artifacts pass review and only manual commit or merge remains, Reviewer finishes acceptance and describes the next action in the review card. For managed worktrees, confirm those actions in **Task artifacts**. Merge checks that the committed contents still match the acceptance record. [Usage](./usage.md#executing-tasks-development-source)
- When Worker replies without calling a tool, the host gives it one correction to submit the existing work using `finish_work`. A second omission within the same round and plan version pauses execution. **Continue** resumes from the saved Worker stage with the existing files and evidence. [Recovery guide](./execution-recovery.md#errors-and-retries)

## Local package

The package is `release/dual-mind-0.1.5.vsix` and its checksum is `release/dual-mind-0.1.5.vsix.sha256`. [Installation](./usage.md#install-the-local-015-package)
