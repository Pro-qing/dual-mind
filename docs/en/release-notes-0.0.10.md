# DualMind 0.0.10 — Structured Reviewer acceptance

[简体中文](../zh/release-notes-0.0.10.md) · [Documentation](./README.md)

**Local version prepared on December 1, 2026.** The extension ID is `Pro-qing.dual-mind`.

## Changes

- A valid `submit_review` is enough to finish a task. The host checks feedback and the reviewed artifact fingerprint before recording acceptance.
- Reviewer gets one correction when it omits the tool call or submits an invalid review. A second failure pauses the run and keeps the specific error in its history.
- **Continue** resumes a paused review from its saved stage with the original Worker submission and evidence. [Recovery guide](./execution-recovery.md)

## Local package

The package is `release/dual-mind-0.0.10.vsix` and its checksum is `release/dual-mind-0.0.10.vsix.sha256`. [Installation](./usage.md#install-the-local-0010-package) · [Validation](./development-log.md#2026-12-01--local-0010-preparation)
