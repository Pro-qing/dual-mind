# Usage

[简体中文](../zh/usage.md) · [Documentation](./README.md)

[Tool-error handling and frontend integration](./tool-errors.md) now implements explicit outcomes, skipped batch tails, repeated-error pauses, and lifecycle controls.

**Current capabilities:** [worktrees, context summaries and artifact operations](./task-lifecycle.md), together with [tool-error handling](./tool-errors.md), were introduced in 0.0.6 with host and frontend support. [Scenes 30–34](./task-lifecycle-proposal.md) and [scenes 35–37](./tool-errors-proposal.md) retain their original approval and implementation records.

**Source version 0.2.1 · Prepared locally on December 7, 2026.** [Version notes](./release-notes-0.2.1.md)

## Home, task detail, and errors

The workbench opens on task home. Open a task to enter its separate detail page. **New task → Create task** immediately opens the newly saved task in the **Pending** state without issuing model requests. Incomplete configuration does not block creation; detail identifies missing connections, credentials, or models. Complete them and click **Start**. Editing and saving apply directly to the task, with no separate draft submission step.

**Back to home** does not stop execution. Settings opened from detail return to that task, and native task-selection commands open the corresponding detail. Reload restores the page and task, falling back to home if the task is gone. Deleting the current task returns home; active executions must still stop successfully before deletion.

Application errors follow the interface language, including run failures, check commands, Git, inference, and bridge timeouts. Expand **Original details** for redacted source text when available. Command output and model responses remain verbatim. Old historical errors receive localized context with their original text. Changing language reformats structured errors immediately.

**Compact task home:** home rows contain only a name and delete icon; select the name to open detail. Long names use a single-line ellipsis and expose the complete name on hover. Counts remain at the top; requirements, role, branch, rounds, and individual state are available in detail. Deletion requires confirmation, with Stop and delete for active tasks. Example names open detail, while deletion and the page New task button are disabled. [Scenes 28–29](./task-home-compact-proposal.md) are approved and integrated; these features ship in the local 0.0.6 package, while earlier installed packages retain their own capabilities.

## Requirements

The supported baseline is **Ubuntu 20.04+, x86_64/amd64, and VS Code 1.100.0+**. Other platforms and ARM64 are not yet validated. Installing from Marketplace or a built VSIX does not require a separate Node.js installation. See [Environment](./environment.md).

## Install from Marketplace

[DualMind on the Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=Pro-qing.dual-mind) was recorded as published on **2026-11-18** at version **0.0.1**, with Publisher **Pro-qing** and extension ID **Pro-qing.dual-mind**; check the installation page for the currently available version. Open Extensions (`Ctrl+Shift+X`), search `@id:Pro-qing.dual-mind`, verify the publisher and icon, then select **Install**. Alternatively:

```bash
code --install-extension Pro-qing.dual-mind
```

If you installed the old development identity, follow the Preview 1 switching instructions below before opening the new workbench.

The Preview label identifies this extension's early development stage. It uses the regular Marketplace channel; selecting a pre-release channel is not required. Future published updates under the same ID will use higher extension versions and can be installed through VS Code's normal extension update flow. GitHub releases retain the corresponding VSIX and checksum.

## Install the local 0.2.1 package

From the project root, verify the checksum and install the VSIX.

```bash
(cd release && sha256sum --check dual-mind-0.2.1.vsix.sha256) &&
  code --install-extension ./release/dual-mind-0.2.1.vsix
```

In VS Code, **Extensions: Install from VSIX...** also accepts the verified file. [Version notes](./release-notes-0.2.1.md)

## Install the local 0.2.0 package

From the project root, verify the checksum and install the VSIX.

```bash
(cd release && sha256sum --check dual-mind-0.2.0.vsix.sha256) &&
  code --install-extension ./release/dual-mind-0.2.0.vsix
```

In VS Code, **Extensions: Install from VSIX...** also accepts the verified file. [Version notes](./release-notes-0.2.0.md)

## Install the local 0.1.8 package

From the project root, verify the checksum and install the VSIX.

```bash
(cd release && sha256sum --check dual-mind-0.1.8.vsix.sha256) &&
  code --install-extension ./release/dual-mind-0.1.8.vsix
```

You can also select the verified package with **Extensions: Install from VSIX...**. [Version notes](./release-notes-0.1.8.md)

## Install the local 0.1.5 package

Verify the local package from the project root before installing it.

```bash
(cd release && sha256sum --check dual-mind-0.1.5.vsix.sha256) &&
  code --install-extension ./release/dual-mind-0.1.5.vsix
```

You can also verify the checksum and select the VSIX with **Extensions: Install from VSIX...**. The extension ID is `Pro-qing.dual-mind`. [Version notes](./release-notes-0.1.5.md)

## Download, verify, and install a VSIX

The [Preview 2 GitHub Release](https://github.com/Pro-qing/dual-mind/releases/tag/v0.0.1-preview.2), published on 2026-11-18, provides the verified `Pro-qing.dual-mind` version `0.0.1` VSIX and checksum. Read the [Preview 2 notes](./release-notes-preview-2.md) for the changes and validation history.

Download `dual-mind-0.0.1.vsix` and `SHA256SUMS.txt` from **Preview 2 Assets** into the same directory. The two previews use the same filenames but different extension identities and checksums; use both files from the same Release. The automatically generated source-code archives are source snapshots, not the VSIX. From the download directory:

```bash
sha256sum --check SHA256SUMS.txt
```

Continue only when the checksum reports `OK`. Install the verified package:

```bash
code --install-extension dual-mind-0.0.1.vsix --force
```

You can also select **Extensions: Install from VSIX...** and choose the verified file. To build from source, follow [Development](./development.md) and [Packaging](./releasing.md). The retained historical local artifact is `release/dual-mind-0.0.1.vsix`; it and downloaded verification files are not committed to Git.

## Switch from Preview 1

The old `dual-mind-dev-placeholder.dual-mind` and new `Pro-qing.dual-mind` identities are separate extensions. Search `@id:dual-mind-dev-placeholder.dual-mind` in Extensions, use its gear menu to **Disable**, and reload the window before opening the new extension. This prevents duplicate command registrations. You can keep the old extension installed and disabled; its data is not actively deleted.

The new identity starts with its own tasks, connection metadata, API keys, model defaults, and custom roles. Recreate them as needed; no automatic migration is included. The `dualMind.language` user setting uses the same key and may carry over. `--force` does not move data across publishers. Preserve Preview 1's original asset if you need that historical build.

## Open the workbench

Click the DualMind activity-bar icon or run **DualMind: Open Workbench** (Chinese editor: **DualMind: 打开工作台**) to open the complete native sidebar workbench. It defaults to the Primary Side Bar; subsequent opens focus the same view. The native title-bar **＋** creates a task, home opens saved tasks, and Back/Settings navigate within the page. **DualMind: Show Status** remains a readiness check. Open a folder or workspace before creating tasks; settings and examples remain available without one.

Right-click the DualMind activity-bar icon and choose **Move To → Secondary Side Bar**, or drag the container, to relocate DualMind. VS Code remembers position and width; reopening does not force it back to the left. Full height means the workspace between the title and status bars.

Manually run **DualMind: Keep Terminal in Editor Area** from the view overflow menu or Command Palette to center the bottom panel. Opening or resizing the terminal then preserves sidebar height. Justified panel alignment can still shorten the sidebars; this is controlled by VS Code. DualMind adjusts layout only when this command is selected.

Hiding, collapsing or moving the sidebar and opening Settings do not stop execution. Revealing it refreshes the snapshot and persisted chat; message expansion and minimized output preferences remain per task. Upgrade migration imports navigation and chat preferences from old editor tabs only if sidebar state is absent. The old tab closes after the sidebar is ready and its display state is saved. Failed initialization retains a retry button in the old tab. Migration carries no credentials or execution context.

Task details initially collapse branch, round, model and editing information; expand **Task details and actions** to access them. Status and primary run controls remain visible. Chat fills the remaining height with the composer at the bottom; code and long messages scroll internally. Settings uses a single column and category selector, with Language at the top. Very short windows allow necessary content scrolling so controls remain reachable.

## Local tasks

The workbench begins with an empty task list. Open a folder or workspace before creating tasks. **New task** requires a name, requirements, and exactly one Reviewer role. It captures the role's instructions, uses five rounds by default, and lets you choose separate connections/models for Worker and Reviewer. Missing API configuration does not prevent **Create task**.

Select a saved task to see its requirements and role snapshot. **Edit task** updates its text, bindings, and round limit; its original role instructions remain fixed. Delete requires confirmation and removes only the task record. Workspace files, other tasks, and saved role presets are kept.

Tasks and the selected task are saved per workspace. Reopening the workbench or reloading the window restores them. Different workspaces have separate task lists. Without a workspace, you can still use settings and examples.

**View examples** displays read-only task/conversation examples with separate home and detail pages. **Exit examples** returns to real tasks. Examples never write records or issue model requests.

## API settings

The following discovery features are available in the development branch built from source. The published `0.0.1` / Preview 2 artifact retains its original local-settings-only behavior.

Settings → **API Connections** manages a name, HTTP(S) Base URL, and an optional default model ID. The initial URL is `https://api.openai.com/v1`; compatible API base paths are editable. Configure a first connection in this order:

1. Save its name and Base URL; the default model may be empty.
2. Use **Set key** to enter a key in the native VS Code password prompt. The page only receives its saved status.
3. Click **Test & fetch models**. **Model list accessible** confirms access to the list endpoint only; it does not verify inference or chat compatibility.
4. Search or choose an ID, or enter a custom ID, then **Save connection**. **Refresh models** never changes the current model value.

Settings separates Provider (OpenAI compatible / Command Code) from protocol (Chat Completions / Responses / Anthropic Messages). Enter the URL and model ID supplied by your service, and set the key through the host password prompt. Save address, Provider or protocol edits before fetching models; fetching does not select a model. Scenes 38–40 were approved and integrated November 25, 2026; see the [interface guide](./review-workbench-proposal.md).

Opening settings or a selector makes no request. Lists remain separate per connection and are cached only while the workbench is mounted. Queries show loading, success with count/time, an empty list, or a localized error. Manual IDs remain usable when listing fails or is unsupported. Save an edited Base URL before querying; successful URL/key changes or deletion invalidate the old list. Cancelling key replacement leaves the old key and list intact.

Settings → **Defaults for new tasks** has its own entry in the settings category selector. Configure the Worker and Reviewer bindings here and click **Save defaults**. Changing categories discards unsaved edits; reloading restores the category and saved values. The connection’s own default model remains on API Connections.

Worker and Reviewer defaults are independent. New tasks inherit them; existing tasks retain their saved IDs even if absent from a new list. Switching a connection in a form uses that connection's default model, which may be empty. Arrow keys navigate suggestions, Enter selects, and Escape closes suggestions before closing a task dialog. Mouse selection closes the menu and keeps input focus.

Connection metadata, defaults, and role presets belong to the local VS Code user and are shared across workspaces. Deleting a connection removes its secret and clears matching defaults; referencing tasks remain editable. Credentials stay in VS Code secret storage, and queries never send task requirements or workspace content.

## Languages and Reviewer definitions

Use **Settings → Language**, or the VS Code `dualMind.language` setting:

| Value            | Behavior                                                       |
| ---------------- | -------------------------------------------------------------- |
| `auto` (default) | Simplified Chinese for a Chinese VS Code UI; English otherwise |
| `zh-CN`          | Simplified Chinese                                             |
| `en`             | English                                                        |

A manual choice is saved at user scope and applied immediately. Workbench labels, messages, validation, confirmations, and example content follow it. Native command names and setting descriptions follow VS Code's own display language.

Settings → **Reviewer Roles** provides Bug, Feature, Review, and Refactor. Each has independent English and Simplified Chinese purpose/instruction text. Built-in names are fixed and localized. Editing or restoring affects only the displayed language; restoring requires confirmation. Worker keeps its fixed general implementation role.

Custom names, purposes, and instructions stay in the original entered language. They can be created, edited, and deleted. Creating a task snapshots the selected preset and its language; later language changes or preset edits/deletion do not rewrite existing tasks. The snapshot may therefore remain English inside a Chinese interface, or vice versa.

Ordinary forms keep their values when changing the language selector. If role instructions have unsaved edits, the selector offers **Save**, **Discard**, or **Cancel** before switching. Save persists the current language version first. Explicitly save forms before leaving a page or reloading the window.

## Current limitations

Development builds support parallel tasks, with separate pause, resume and stop controls. Tasks can use separate checkouts. When a task needs an occupied directory or Git ref, the workbench shows its owner. Retry from the task detail after release. Examples remain isolated read-only content.

If commands disappear after updating, confirm `Pro-qing.dual-mind` is enabled and reload the window.

## Editor context and file diffs

In a new task, the task editor, or chat, select **Attach editor context**. DualMind takes a snapshot from the most recently active open text editor in the trusted local project or the corresponding task worktree. It captures the primary selection or, with an empty selection, the full file buffer. For files over 16 KiB, select a smaller range. Expand the attached path and line range to check the redacted text and unsaved-change marker. Use **Replace attachment** or **Remove attachment** to change the draft.

Saving a task stores its attachment locally. Model requests use the saved snapshot when the task runs or the chat message is processed. Attachments can contain unsaved changes and remain visible in request history. Check the text before sending it to a model, especially if it may contain sensitive data.

After execution, open **Task artifacts → Task file changes** to compare the task's working directory with its fixed baseline. The list includes committed changes, uncommitted changes and unignored new files. Select a UTF-8 text file to open two read-only snapshots in VS Code. Additions and deletions use a blank side. Git-detected renames show the original and new paths. The list marks binary files, nonregular files and files exceeding 2 MiB on either side. Use **Refresh file changes** if the worktree changes after listing.

Use **Open Task Artifacts** in the diff editor toolbar to return to the corresponding task. The artifact panel's **Commit task changes** and **Merge into target branch** actions each require confirmation. See the [approved editor designs](../design/v0.0.9/README.md).

## Executing tasks (development source)

Open the workbench from the **DualMind activity-bar icon** and create a task. Creation opens its detail page in the pending state. For a new task, **Start** begins the first model request and execution.

1. Select independent connections/models for Worker and Reviewer. Connections support OpenAI-compatible or Command Code providers and Chat Completions, Responses or Anthropic Messages protocols. Models must support streaming and tool calls; Command Code discovery filters declared endpoint capabilities without guessing from names.
2. Open a trusted single-folder Git repository with a commit. Choose a dedicated branch, a new custom branch, the current branch or an existing local branch.
3. Describe the requirements and press Start. **Reviewer first reads relevant project context, decomposes the request and issues an executable plan with acceptance criteria.** Initial planning does not consume an execution round.
4. **Worker implements that plan**, prepares project dependencies as needed, changes files and selects concrete verification commands. No preparation/check configuration is required. Worker does not automatically install system toolchains.
5. Worker submits artifacts, actual execution evidence and outstanding issues. **Reviewer inspects actual files, differences and recorded check output, then returns a Pair-style pass/fail judgment.** Check failures and missing criterion citations inform Reviewer. Reviewer uses read-only inspection tools. Finishing requires `pass + finish` in `submit_review`, confidence ≥ 0.8, no next plan, no pending feedback and the reviewed version of the artifacts. Reviewer uses `continue` to send Worker the next executable plan.

When the artifacts pass review and manual commit or merge is the only remaining step, Reviewer finishes acceptance and records the handoff in the review card. In a managed worktree, use **Task artifacts** to confirm the commit and choose the target branch. Merge requires a commit whose contents still match the acceptance record.

Task detail shows the current plan version, steps, criteria, submission and verdict; history retains each plan and actual command records. Results include exit status, output and evidence IDs. Reviewer can assess failed or unreferenced evidence together with the current artifacts; the host independently guards changes made during review and does not turn command status into an acceptance gate. Documentation-only work may use reading review with reasons and concrete evidence. Acceptance does not commit, merge or push.

Pause takes effect at an operation boundary. Chat messages can be submitted while running or paused; Reviewer handles them at role handoffs, and sending does not automatically resume a manual pause. Continue resumes; Stop cancels requests and commands. Each round is one Worker implementation plus Reviewer acceptance. Exhausted rounds retain outstanding work. Reload marks unfinished runs interrupted; restarting creates a new run and plan. Active/paused tasks and referenced critical connection settings remain locked. Deleting an active task first stops it and preserves Git artifacts.

### Advanced settings: additional custom commands

**Settings → Task execution** explains the default collaboration. Expand **Advanced settings** and enable **additional custom commands** to add project-specific preparation or checks: preparation runs after planning and before Worker; configured checks run after every submission and their results are shown to Reviewer. Pair-style acceptance leaves the result as Reviewer input rather than an automatic pass/fail gate. Worker can still perform other relevant validation.

Each command has a name, executable, arguments entered one per line and a 10–900 second timeout, default 180. For `npm run check`, enter program `npm` and argument lines `run` and `check`. The runner passes executable and arguments separately without implicit shell parsing. Disabling the switch retains saved values. Legacy nonempty configurations default enabled; empty ones default disabled. Settings changes affect subsequent runs.

Commands run directly as the current user in the task directory or an ordinary subdirectory. They require neither user systemd nor cgroup v2; the extension sets no memory or swap quota. Timeout defaults to 180 seconds (10–900 allowed), with a 2 MiB output cap. Cancellation, timeout and excessive output terminate the command process group. Normal parent exit also cleans up remaining group members before the artifact fingerprint is recorded. Unconfirmed shutdown is reported and retains the task’s checkout and Git ref claims. This is not an OS sandbox; background services that deliberately leave the process group are outside that cleanup boundary. API keys are not injected into command environments, and logs and handoffs are redacted. Managed worktrees do not copy ignored dependencies; Worker prepares project dependencies as needed. Missing programs or permissions produce bilingual errors with original details, without automatic system toolchain installation.

## Development branch selection (development builds)

Open the root of a local Git repository, linked worktree or initialized submodule. A **DualMind dedicated branch** is the default. Choose **Create a custom branch** to name it yourself. Both independent checkout modes can start from the current HEAD, a local branch or a specific local commit. Choose a recent commit or enter a unique hash. Saving records the full commit ID. The first start prepares the checkout.

Dedicated mode checks out the selected commit and each recursive gitlink at its recorded commit. It prefers the objects in initialized checkouts and local Git metadata. If an object is missing, DualMind shows the child path and full commit ID. It asks before fetching from the URL recorded at the base. A gitlink with no `.gitmodules` entry can use its local checkout or metadata.

**Use the current branch** continues in the opened checkout with staged, unstaged and untracked files and the current state of initialized submodules. Selecting an already checked-out branch has the same behavior. To switch branches, DualMind previews the repositories and commits, checks cleanliness and occupancy, then asks for confirmation. Choose an independent checkout for a different submodule layout. Preparation locks the strategy for that task.

Direct execution edits the opened project. Each start records a fresh baseline. Chat continuation verifies and reuses the prepared checkout. **Show current project files** opens Explorer. Use the [task results panel](./task-lifecycle.md#worktrees-and-task-completion) to review and integrate dedicated tasks.

The manual worktree cleanup instructions in the [protocol guide](./protocol.md#internal-git-workspace-service) apply only to managed mode; never use them to remove the user’s directly opened project.

## Task chat, questions and continued changes

Task detail uses compact role/model bars, a main conversation, a right evidence panel and a persistent composer. User messages appear on the right; Reviewer plans, acceptance and replies, and Worker submissions appear on the left. Host errors are system messages. The original request appears once at the beginning; large role-description cards are removed. Wide windows use an approximately 360 px evidence panel; below 1100 CSS px it becomes a drawer with Escape, focus containment and focus restoration.

“View execution details” opens records through the associated message; clicking again locates records without closing the panel. “View all records” removes the scope. Tool records, process output and command details expand independently; original command output scrolls locally. Conversation and evidence have independent older-page controls. Reading history preserves position, with a new-message indicator instead of forced scrolling.

Creation still requires manual Start. Messages sent before the first start are saved. Afterwards use the composer for questions or changes: Enter sends, Shift+Enter inserts a newline, and IME composition does not send. Input clears only after persistence; failures retain it and retries reuse the message ID.

- Questions or clarification: Reviewer can inspect files and use `submit_answer`, without Worker or commands and without changing the previous acceptance verdict. The answer is marked Replied.
- Further changes: Reviewer inspects current artifacts and issues a plan, automatically starting the Worker/Reviewer loop. A new execution links its predecessor and source messages, with a fresh configured round budget.
- Messages during execution: messages are immediately saved as Pending while the current operation continues. Reviewer handles them at a role handoff or before final completion. Questions consume no revision round; changes need a new plan and retain the active batch’s round limit.
- Pause, stop and reload: sending does not resume a manual pause. Stop preserves pending messages for explicit “Process pending messages”. Failed or reloaded runs instead require Continue execution in the original run; processing messages cannot bypass recovery. Messages can be saved while another task runs, but processing still requires the single workspace slot.

Continuation checks the directory, branch and HEAD, then reuses the bound checkout and current files. If the binding changed, DualMind keeps the message and reports the reason. Restart prepares according to the saved strategy. Starting in place captures a new starting state from the current HEAD and existing changes.

## Native shell commands

Worker uses the [host-managed shell execution layer](./shell-execution.md), with automatic environment inheritance. Reviewer has read-only file and recorded-output tools and cannot invoke commands. No language-specific setup setting is required. macOS and Windows native CI is configured; passing results must be observed before those platforms are called validated. Historical validation reports retain their original scope.

## Task-based branch names and compact chat controls

New managed workspaces use `dualmind/<task-name>-<short-id>`, including Chinese task names. Task-name normalization, conflicts and legacy preservation are described in the [proposal](./chat-progress-proposal.md#new-branch-naming-backend-implemented). Changing a task title after preparation does not rename its branch. Existing/current-branch modes keep the selected branch.

The activity strip shows the current role, operation and elapsed time, including silent model waits. Public process text remains distinct from plans and acceptance. Each message has an icon-only sizing button: short messages use natural height, long messages scroll inside a 240-pixel body (180 on narrow screens), and the outward-arrow icon expands them without changing font size. Hover for the action name. System messages and evidence records can minimize while retaining error badges. The panel’s minus icon leaves a 44-pixel rail on wide screens or a restore button in the narrow toolbar; new records/errors update badges without forcing it open. Manual choices survive task switches, language changes and Webview reload. Only the selected task’s presentation changes; execution continues.

## Failure recovery

The host now persists role, phase, operation outcomes and execution position. Failed and reloaded runs resume with current model connections while preserving the plan, work round and uncommitted files. The read-only `read_operation` tool exposes older operations independently of the latest 80 UI events. Ordinary tool failures still return to the model. Transient model failures before a valid stream event allow at most three requests sharing a 120-second budget, including waits; authentication, quota and protocol failures do not retry automatically.

The play icon with **Continue execution** resumes paused runs and eligible failed/interrupted runs. The fixed recovery notice identifies the role, phase, saved position and any blocking reason, including while evidence is minimized. Recovery checks and cancellable retry waits use host-reported state and request attempts; countdowns run only in the Webview. Restart remains a separate new run. See the [approved recovery design](./recovery-proposal.md) and [recovery behavior](./execution-recovery.md) for journal, process and evidence boundaries.

## Sidebar validation

See [sidebar validation](./sidebar-workbench-validation.md) for actual versions, platforms and screenshots, and [the approved proposal](./sidebar-workbench-proposal.md) for scenes 24–27.

## Lifecycle pages

Settings adds Model context and Saved artifacts. Configure per-connection/model windows, leaving the value blank for the estimated default. Saved artifacts lists manifests, exclusions, origin and recovery IDs and restores new tasks. Without a Git workspace, artifact pages explain the limitation while connection settings remain available.

Managed task creation selects a base, defaulting to the current branch at preparation. Task detail expands Model context usage and Task artifacts. Artifact actions refresh previews, commit, merge, check/complete/abort conflicts, clean up and create follow-up tasks. Commit messages are editable; changing the selected target requires a fresh preview, and merges check its captured commit. Conflict completion/abort confirmations show the actual merge directory and target commit. Direct mode cannot clean the source directory.

Deletion defaults to records only, with explicit preserve/cleanup opt-in. Active tasks stop before a refreshed cleanup confirmation. Cleaned tasks retain read-only chat/evidence and show follow-up/restore actions instead of the composer. Restoration opens a new pending task without starting it. After a timeout, inspect the saved state and reuse the operation ID for retry.

Tool failures, skipped/rejected calls and unknown results have separate labels. Repeated failures without progress pause for feedback and continuation. Historical errors remain distinct from Reviewer judgment; check failures are not counted as automatic acceptance blockers. See [tool errors](./tool-errors.md).

## Bundled command-line tools

Linux x64 `rg`, `fd` and `jq` are included offline in the VSIX. System commands have priority; only task subprocess PATH is extended. Explicitly run `npm run tools:fetch` before building; valid caches support offline builds. Versions, failures, licenses and validation are documented in [Bundled command-line tools](./bundled-tools.md).

## Local Python

Preparation and recovery identify local Python 2.7/3 and common project environments for model context. Worker alone can execute commands through `run_command`; Reviewer can inspect recorded outcomes but cannot run them. DualMind does not bundle/install Python or change global environments. See [local Python](./local-python.md) for discovery order, budgets and failure behavior.

## Continued execution and acceptance diagnostics

Model exchanges and tool calls have no cumulative count limit. The task's configured maximum review rounds, repeated-error pause, timeout, context and log limits remain effective. After upgrading, use **Continue execution** for a latest run stopped by an old call limit when its recovery data is valid; upgrading alone never resumes a task. Debug shows specific acceptance blockers. Run required verification commands in the foreground and wait for completion. See [tool errors](./tool-errors.md), [recovery](./execution-recovery.md) and [shell execution](./shell-execution.md).

## 0.0.8 compact interface and request groups

Titles, editing and run controls share a compact area and wrap in narrow sidebars. Context and artifacts sit side by side, initially closed; opening either closes the other and clicking it again closes both. Switching preserves internal state. VS Code theme variables drive backgrounds and controls, including live light, dark and high-contrast changes.

Each request shows Reviewer, Worker and system turns in order. A turn keeps its streaming text and structured result together. A revision opens new Worker and Reviewer folds. **View evidence** opens the corresponding turn. Chat and evidence remember independent expansion choices per task. Older records group by consecutive role and recorded round.
