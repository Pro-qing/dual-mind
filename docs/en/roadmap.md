# Roadmap

[简体中文](../zh/roadmap.md) · [Documentation](./README.md)

[Tool-error handling and frontend integration](./tool-errors.md) now implements explicit outcomes, skipped batch tails, repeated-error pauses, and lifecycle controls.

**Current capabilities:** [worktrees, context summaries and artifact operations](./task-lifecycle.md), together with [tool-error handling](./tool-errors.md), were introduced in 0.0.6 with host and frontend support. [Scenes 30–34](./task-lifecycle-proposal.md) and [scenes 35–37](./tool-errors-proposal.md) retain their original approval and implementation records.

**Source version 0.2.1 · Prepared locally on December 7, 2026.** [Version notes](./release-notes-0.2.1.md)

| Version           | Status                                          | Delivered scope                                                                                               |
| ----------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 0.0.1 Preview 1/2 | Historical public releases                      | Local workbench, settings, role presets, languages and read-only examples                                     |
| 0.0.2             | Local source version, unpublished               | Model discovery, separate defaults, role data isolation and Git preparation                                   |
| 0.0.3             | Previous local source version, unpublished      | Dual-protocol streamed execution, review loops, activity bar and three branch strategies                      |
| 0.0.4             | Earlier local source and VSIX, unpublished      | Universal shell, independent Reviewer verification, process display and recovery                              |
| 0.0.5             | Earlier local source, VSIX and tag, unpublished | Native sidebar, legacy-tab migration, terminal separation and versioned designs                               |
| 0.0.6             | Previous local version, unpublished             | Compact home, worktree artifacts, context summaries, tool recovery, bundled CLI and local Python              |
| 0.0.7             | Previous local version, unpublished             | Uncapped model/tool calls, legacy-limit recovery, acceptance diagnostics and background-command completion    |
| 0.0.8             | Previous local version                          | Providers/protocols, Pair-style read-only review, theme support, compact task headers and request/role groups |
| 0.0.9             | Previous local version                          | Editor snapshots for tasks and chat, native per-file diffs and return to task artifacts                       |
| 0.0.10            | Previous local version                          | Structured Reviewer acceptance, one automatic correction and continuation from the saved review               |
| 0.1.0             | Previous local version                          | Command evidence ID validation and verification command checks against acceptance criteria                    |
| 0.1.5             | Previous local version                          | Manual commit and merge handoff after acceptance, plus recovery when Worker omits `finish_work`               |
| 0.1.7             | Previous local version                          | Streaming Git checks for large repositories, cancellable task preparation and Git error diagnostics           |
| 0.1.8             | Previous local version                          | Linked worktrees, recursive submodules, per-repository integration and incremental snapshots                  |
| 0.2.0             | Previous local version                          | Branch and commit selection, parallel tasks and conversation turns                                            |
| 0.2.1             | Current local version                           | Snapshot recovery, recursive integration recovery, editor diff consistency and execution reliability          |

0.0.6 includes Reviewer planning, autonomous Worker implementation and verification, independent Reviewer verification, acceptance and revised plans, pause/continue/stop, reload interruption, diff preview and local branch selection. Task chat supports read-only questions, queued messages during execution and continued changes. In 0.0.6, each workspace ran one task at a time. Direct starts and restarts required a clean directory. Chat continuation retained the bound directory and uncommitted artifacts and obtained fresh evidence.

Development source supports manual editor attachment in tasks and chat, and read-only native per-file diffs that return to the task's artifact confirmations. [Editor integration](./usage.md#editor-context-and-file-diffs)

**Local v0.2.1.** Snapshot recovery, recursive integration recovery, editor diff consistency and execution reliability are recorded in the [version notes](./release-notes-0.2.1.md).

**Local v0.2.0.** Scenes 43–46 cover custom branches and commit bases, parallel tasks, checkout conflicts and conversation turns. [Git branches and parallel tasks](./parallel-tasks-proposal.md)

The archive contains 46 SVG/PNG pairs. Scenes 1–42 are approved. [Design archive](../design/README.md) · [Release workflow](./releasing.md)

[Native sidebar workbench](./sidebar-workbench-proposal.md) scenes 24–27 were **approved on November 22, 2026** and implemented on November 23. The complete workbench uses the Primary or Secondary Side Bar, compact navigation, collapsible task details and manual **Keep Terminal in Editor Area**. Old editor tabs are retained only for migration. The original 27 design approvals and historical artwork are preserved.

- [Bundled command-line tools](./bundled-tools.md): offline CLI fallbacks, system priority and integrity checks.

- [Local Python](./local-python.md): discover existing Python 2.7/3 and project environments without bundling or installing an interpreter.
