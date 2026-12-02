# DualMind 0.1.0 — Command evidence validation

[简体中文](../zh/release-notes-0.1.0.md) · [Documentation](./README.md)

**Local version prepared on December 2, 2026.** The extension ID is `Pro-qing.dual-mind`.

## Changes

- The host checks command evidence IDs in Worker submissions against the outputs recorded for the current run. An unknown ID rejects the tool batch and reports the available IDs.
- Verification commands can reference only criteria that use command verification. Reviewer can correct an unknown output reference using the IDs returned by the host. [Host/UI protocol](./protocol.md)

## Local package

The package is `release/dual-mind-0.1.0.vsix` and its checksum is `release/dual-mind-0.1.0.vsix.sha256`. [Installation](./usage.md#install-the-local-010-package)
