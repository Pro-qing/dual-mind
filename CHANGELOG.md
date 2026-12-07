# Changelog

[简体中文](./CHANGELOG.zh.md) · [Project home](./README.md)

## 0.2.1 — Reliability, recovery and performance fixes (locally prepared, 2026-12-07)

- Restore unstaged deletions and files that replaced nested directories from task snapshots.
- Abort interrupted merges before target updates and keep preview directories that contain files saved during review.
- Reject stale editor diff tokens and skip unreadable or oversized untracked files individually during review.
- Deliver feedback on the first Worker turn after resuming. Recover interrupted workspace claims when deleting tasks and retry failed chat or evidence reads. [Version notes](./docs/en/release-notes-0.2.1.md)

## 0.2.0 — Branch selection, parallel tasks and conversation turns (locally prepared, 2026-12-03)

- Continue on the current checkout with staged, unstaged and untracked work intact. Create a custom or DualMind branch from the current HEAD, a local branch or a specific commit.
- Run tasks independently in the same workspace when their checkouts and Git refs permit it. Conflict details identify the task holding the checkout or branch.
- Group Reviewer, Worker and system activity in chronological turns. Rework opens new folds, and recovery resumes the saved turn. [Version notes](./docs/en/release-notes-0.2.0.md)

## 0.1.8 — Git worktrees and recursive submodules (locally prepared, 2026-12-03)

- Run tasks from linked worktrees, submodule roots or detached HEAD. Dedicated tasks check out recursive submodules at the commits recorded in the selected baseline.
- Review changes by repository, commit from the deepest level upward, and preview integration before applying it to local branches. Retry an interrupted integration from its saved progress.
- Preserve staged and unstaged changes in per-repository snapshots. The snapshot limit counts changes that need saving. [Version notes](./docs/en/release-notes-0.1.8.md)

## 0.1.7 — Large Git repositories (locally prepared, 2026-12-02)

- Stream submodule and uncommitted-change checks so large repositories can load their branch information and prepare task workspaces.
- Cancel active Git commands when task preparation stops. Git errors record the command category, stage, observed output sizes and limit. [Version notes](./docs/en/release-notes-0.1.7.md)

## 0.1.5 — Review handoff and Worker recovery (locally prepared, 2026-12-02)

- Finish acceptance when the reviewed artifacts are ready for the user to commit or merge. Show the handoff in the review card.
- Give Worker one automatic correction when it replies without `finish_work`. After a second omission, pause at the saved Worker stage so existing work and evidence can be reused. [Version notes](./docs/en/release-notes-0.1.5.md)

## 0.1.0 — Command evidence validation (locally prepared, 2026-12-02)

- Validate command evidence IDs against the current run and report the recorded IDs when a reference is unknown.
- Match verification commands to command-based acceptance criteria. [Version notes](./docs/en/release-notes-0.1.0.md)

## 0.0.10 — Structured Reviewer acceptance (locally prepared, 2026-12-01)

- Finish tasks from a valid structured review and pause after one failed correction. Continuing a paused review reuses the existing Worker submission and evidence. [Recovery guide](./docs/en/execution-recovery.md)
- Verify feedback and the reviewed artifact fingerprint before recording acceptance. See the [0.0.10 version notes](./docs/en/release-notes-0.0.10.md).

## 0.0.9 — Editor integration (2026-12-01)

- Attach a redacted selection or file buffer to task requirements and chat. Saved snapshots are reused on queue, retry and recovery.
- Inspect task changes in native read-only file diffs against the task baseline. Open the corresponding artifact panel to confirm commit or merge. [Usage](./docs/en/usage.md#editor-context-and-file-diffs)
- The `v0.0.9` source tag includes the fix for Windows drive-letter casing in task preparation and artifact review. Retrying reuses the original worktree and branch. See issue #1 and the [recovery guide](./docs/en/execution-recovery.md).
- See the [0.0.9 notes](./docs/en/release-notes-0.0.9.md) for the local package and validation record.

## 0.0.8 — Model access and a theme-aware workbench (locally prepared, awaiting manual publication, 2026-11-25)

- Expose OpenAI-compatible / Command Code providers and Chat Completions, Responses and Anthropic Messages protocols, with independent selection and saved-configuration model queries.
- Reviewer uses Pair-style pass/fail, risk, confidence and evidence while remaining read-only; Worker owns changes and command execution.
- Integrate approved scenes 38–40: compact task headers, exclusive context/artifact panels, and chat/evidence grouped by request and then role.
- Follow VS Code light, dark and high-contrast themes for backgrounds, controls, selection and notices; fix narrow-sidebar composer visibility and high-contrast selected text.
- Preserve original request labels/status across pagination, older connection saves, legacy logs and display preferences; keep private model histories separate.
- See [0.0.8 notes](./docs/en/release-notes-0.0.8.md) for version preparation, reused validation and manual-publication artifacts. Retain the original v0.0.7 development artwork and historical records.

## 0.0.7 — Execution continuity and acceptance diagnostics (local, unpublished, 2026-11-24)

- Remove cumulative model/tool call limits, retain counters, and allow manual recovery of runs stopped by the old limits.
- Explain acceptance blockers, clarify `unresolved`, and preserve evidence checks and legacy error records.
- Reject command success when tracked children remain after parent exit; keep actual exit codes and process cleanup.
- See [0.0.7 notes](docs/en/release-notes-0.0.7.md) for validation and local installation artifacts.

- November 25: integrate approved scenes 38–40 with live theme colors, Provider/protocol settings, exclusive context/artifact panels and request/role log groups. Preserve configuration on older saves and supply original request labels with paginated records.

## 0.0.6 — Complete task workflow and local Python (locally prepared, unpublished, 2026-11-24)

- Include changes after the original `v0.0.5` tag: compact task home, worktree bases, automatic context summaries and user-controlled artifact commits, merges, preservation, cleanup and restoration, with frontend integration.
- Separate tool execution and command outcomes; reject invalid batches, skip tails after failure, pause after three failures without progress, and retain evidence, budgets and recovery boundaries.
- Bundle offline Linux x64 rg/fd/jq fallbacks with system priority. Discover existing Python 2.7/3 and project environments for both roles without bundling or installing Python.
- Refocus README and extension descriptions on the product, adding an actual read-only example screenshot while preserving 37 design pairs and historical approvals.
- Update version metadata, current bilingual documentation and release navigation; organize local commits, annotated `v0.0.6` and a separate VSIX. See [0.0.6 notes](./docs/en/release-notes-0.0.6.md) for actual checks, artifacts and omissions. No push, installation or publication in this round.

## 0.0.5 — Native sidebar and versioned designs (local, unpublished, 2026-11-23)

- Host the full workbench in the native VS Code Primary/Secondary Side Bar, with compact layouts, manual terminal centering, view recreation and legacy-tab migration. Execution remains independent of the page.
- Retain universal shell execution, independent Reviewer verification, public process, compact chat, task branch names and failure recovery.
- Move 27 design pairs into development-version folders `docs/design/v0.0.1/` through `v0.0.5/`, add indexes and update all links and recursive validation without changing artwork.
- Set the extension and lockfile root versions to 0.0.5, commit the current implementation and create local annotated tag `v0.0.5`. No push, installation or public release. See the [0.0.5 version notes](./docs/en/release-notes-0.0.5.md).

## 0.0.4 — Local package (unpublished, 2026-11-21)

- Package the current source as 0.0.4, including the still-publicly-unreleased task chat, follow-up and documentation conventions recorded below. This packaging action adds no runtime features.
- Synchronize extension/lockfile versions, bilingual current-version notes and navigation, retaining historical versions and validation records.
- Document explicit nvm selection of Node.js 24, preservation of the machine default and return to the system version.
- See the [0.0.4 version notes](./docs/en/release-notes-0.0.4.md) and [development log](./docs/en/development-log.md) for local scope, actual checks and limitations; installed-version registration is recorded separately from behavior validation, with no public distribution.

## Unreleased — Development rules and documentation synchronization (2026-11-21)

- Require repository-wide documentation review after code changes, synchronized English/Chinese updates in the same change, and bilingual development-log entries even when no text update is needed.
- Require English and Simplified Chinese in new commit subjects and corresponding bilingual bodies when present; add message examples and a PR check.
- Update PR checks and current descriptions of command execution, the 17 designs and approval status, chat layout, follow-up and release operations.
- Preserve historical releases, designs and validation records. This change updates documentation and the template only; see the [development log](./docs/en/development-log.md) for actual review and checks.

## Unreleased — Task chat and follow-up (2026-11-20)

- Replaced large role cards with compact model bars, labelled chat, independent evidence and a persistent composer.
- Added Reviewer read-only answers, continued modifications, active-message queues, durable messages and idempotent processing.
- Preserved manual start, all Git strategies, real evidence, round budgets and pause/stop/reload boundaries; commands retain the direct process runner.
- Updated bilingual documentation and the [development log](./docs/en/development-log.md); see [actual chat validation](./docs/en/task-chat-validation.md).

## 0.0.3 — Local source version (unpublished)

Recorded 2026-11-20; local annotated tag `v0.0.3`. This does not indicate a Marketplace update or a GitHub Release. The entries below preserve the initial tag’s historical capabilities; subsequent source revisions are described in the unreleased entries above and the [0.0.3 version notes](./docs/en/release-notes-0.0.3.md).

- Add Chat Completions/Responses streaming inference and tool adapters, independent Worker/Reviewer histories and frozen execution snapshots.
- Connect preparation commands, Worker edits, all preset checks, Reviewer review and revisions; add round limits, pause/continue/stop, feedback and reload interruption.
- Add the activity-bar icon, native task sidebar, public streamed output, check evidence, paged records, diff preview and directory access.
- Tasks choose dedicated, current or a specified existing local branch. Direct runs require cleanliness each time and freeze branch/HEAD; viewing records never switches branches.
- Reviewer has no writing or command tools. In this initial version, commands required user-systemd resource limits, with no unrestricted fallback. This is a historical record: the runner was subsequently replaced with direct processes. See [runner revision validation](./docs/en/execution-cycle-validation.md#local-command-runner-verification-2026-11-20) and the current [security boundaries](./SECURITY.md).

See the [0.0.3 version notes](./docs/en/release-notes-0.0.3.md) for scope, limitations and verification.

## 0.0.2 — Local source version (unpublished)

Recorded 2026-11-20; local annotated tag `v0.0.2`. This does not indicate a Marketplace update or a GitHub Release.

- Explicit model-list queries preserve endpoint prefixes and enforce cancellation, timeout and response limits; IDs support search, selection and manual input.
- Move Worker/Reviewer defaults to a separate settings tab; preserve independent drafts/role instruction snapshots and clarify missing-connection/model-list states.
- Add Git 2.25+ detection, lazy per-task dedicated branch/worktree preparation and role-bound file interfaces; Reviewer is read-only.
- Repair the local toolchain while retaining project Node.js 24; serialize bounded tests and support reuse of installed VS Code.

See the [0.0.2 version notes](./docs/en/release-notes-0.0.2.md) for scope, limitations and verification.

## 0.0.1 — Preview 2

GitHub published 2026-11-18 (11:24:18, UTC+08:00). [Pre-release `v0.0.1-preview.2`](https://github.com/Pro-qing/dual-mind/releases/tag/v0.0.1-preview.2) targets commit `7fda78008f19c9c30e2a1342de8b03f5ff0f22d4`. [Marketplace](https://marketplace.visualstudio.com/items?itemName=Pro-qing.dual-mind) published `Pro-qing.dual-mind` version `0.0.1` on 2026-11-18 (11:31:39, UTC+08:00); its public Preview listing has been verified separately.

- Set Publisher to `Pro-qing`, with extension ID `Pro-qing.dual-mind`; retain version `0.0.1` and add `preview: true`.
- Add the 256 × 256 PNG icon from the owner's centered JPEG artwork, archive the unchanged source, and package only the icon.
- Update extension-host identity checks and bilingual switching/upload instructions. New-identity data is configured afresh; no migration or deletion of old data is performed.
- Distribute the regular VSIX through GitHub Preview 2 and publish `Pro-qing.dual-mind` on Marketplace. Preserve Preview 1's tag/assets and all approved interface designs.
- Local-workbench features and execution limitations are unchanged; see [Preview 2 release notes](./docs/en/release-notes-preview-2.md).

## 0.0.1 — Preview 1

Published 2026-11-18 (10:41:36, UTC+08:00). [GitHub pre-release `v0.0.1-preview.1`](https://github.com/Pro-qing/dual-mind/releases/tag/v0.0.1-preview.1) targets commit `af9ff3d91e5a31eb313c32563e9c633e26f68515`.

- Implement a React workbench with workspace-scoped task drafts, connection settings, native API-key entry, Reviewer presets, and captured role instructions.
- Add persistent English / Simplified Chinese selection, independently editable built-in definitions, and original-language custom content.
- Add an isolated read-only example preview. Real model execution, connection tests, streaming, review loops, and code application remain unavailable.
- Provide the extension entry, F5 debugging, esbuild host/frontend bundles, nvm-managed Node.js 24, and Ubuntu 20.04+ amd64 validation with VS Code 1.100.0 as the minimum editor.
- Add environment tests, local store/React tests, real extension-host/UI checks, bilingual documents, contribution templates, and GitHub Actions validation.
- Preserve all five approved SVG/PNG designs; clearly distinguish illustrated execution states from local-workbench functionality.
- Adopt MIT with copyright `2026 Pro-qing`, include bundled third-party notices, remove the missing-license packaging bypass, and prepare VSIX/checksum Release assets.
- Update security documentation for the implemented Webview and credential storage; enable and verify GitHub private vulnerability reporting.

Full scope, installation, limitations, and verification are described in the [release notes](./docs/en/release-notes.md). At the time of Preview 1, Marketplace registration and real model collaboration were future milestones.
