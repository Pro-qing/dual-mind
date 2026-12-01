# DualMind 0.0.9 — Editor integration

[简体中文](../zh/release-notes-0.0.9.md) · [Documentation](./README.md)

**Local version prepared on December 1, 2026.** The extension ID is `Pro-qing.dual-mind`.

## Changes

- Attach a selection or the current file, including unsaved changes, to a task or chat request. The host redacts credentials and limits each snapshot to 16 KiB of UTF-8. Queued, retried and recovered requests use their original snapshots.
- Inspect changes to individual files against the task's fixed baseline in VS Code's native read-only diff editor. The editor title bar returns to the matching task's artifact panel for explicit commit and merge confirmation.
- Include the 42 approved SVG/PNG pairs, including scenes 41–42 for editor attachments and native diffs. [Approved designs](../design/v0.0.9/README.md)

## Local package

The local package and checksum are `release/dual-mind-0.0.9.vsix` and `release/dual-mind-0.0.9.vsix.sha256`. [Installation](./usage.md#install-the-local-009-package)

Validation covers attachment draft retention, redaction, snapshot reuse and native diff review with a mock model and temporary Git repository. [Development log](./development-log.md)
