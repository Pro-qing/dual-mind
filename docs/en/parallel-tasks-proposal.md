# Git branches and parallel tasks in v0.2.0

[简体中文](../zh/parallel-tasks-proposal.md) · [Scenes 43–46](../design/v0.2.0/README.md) · [Roadmap](./roadmap.md)

**Approved for development.** The implementation covers branch selection, parallel execution and conversation turns. The scenes document the development build.

## 43. Choose a development branch

| Option                  | Select or enter                                  | Where and when the task runs                                                                           |
| ----------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Current branch          | See the current branch or detached HEAD commit   | Run in the opened directory. Recheck the displayed branch or commit at start                           |
| Existing local branch   | Choose from a searchable, refreshable list       | At start, preview the repositories and commits, then confirm the switch in place                       |
| New branch with a name  | Enter a new name and choose HEAD or a local base | On first start, create the named task branch and prepare an independent checkout                       |
| DualMind-managed branch | Choose HEAD or a local base                      | Default. On first start, name it `dualmind/<task-name>-<short-id>` and prepare an independent checkout |

Refreshing branches reads the repository. Creating a task saves the choice. The base defaults to the current HEAD. An independent checkout can also pin a specific local commit and follows that commit’s recursive gitlinks. An in-place start retains the current files and submodule state. Switching to another branch requires a preview and confirmation. [Workspace strategies](./usage.md#development-branch-selection-development-builds)

Validate the custom name against Git branch naming rules. At save, report invalid names, existing names and ref path collisions. Check existing local refs and names already reserved by tasks from the same repository, including recursive task checkouts. Show where the branch will be checked out. Verify availability again on first start to handle simultaneous requests for the same name. Users can edit a duplicate name or explicitly switch to **Existing local branch**. Editing the branch options retains the task name, requirements and other settings. Once preparation registers a checkout, retry from the saved record with the established branch, checkout and base.

## 44. Run tasks in the same workspace

- The task home shows how many tasks are running, paused and pending. Each row shows its task, branch and status. Preparation, Reviewer planning, Worker implementation and acceptance update independently. Selecting a row opens that task's details. Execution continues as users move between home and details.
- Task details show their branch, directory, chat, commands, evidence and artifacts. **Start**, **Pause**, **Resume**, **Stop** and **Stop and delete** act on the corresponding task. Allow one active run per task. Route progress, recovery and tool output by task and run ID. Protect the connection settings each task uses.
- Independent checkouts can run together and alongside a task running in place. Reopening the sidebar refreshes each task's state. If the extension host reloads, show the interrupted runs individually. The user chooses which task to resume, and DualMind checks its binding and process state before continuing from the saved phase.
- Use the VS Code theme and keyboard focus styles. Long task and branch names can truncate visually. Hover, focus and assistive technology retain the full names. At 240px, the status can wrap and each task entry and delete control stays reachable. Provide English and Simplified Chinese error messages, states and controls.

## 45. Resolve checkout or branch conflicts

Starting, restarting, resuming and continuing changes from chat use the same reservation rules. The host checks and reserves the physical checkout paths of all participating repositories together. A parent repository task and a task opened directly in a submodule conflict if they use the same physical submodule checkout. Git ref updates, including branch creation and artifact integration, are coordinated by the actual Git common directory and fully qualified ref. Independent worktrees can run on separate branches while sharing an object database. Check the owner of shared resources across windows before modifying a checkout.

A conflict shows the affected directory or branch and the task name and status when available. Before a checkout is bound, users can **View occupying task**, **Retry start**, or **Edit development branch** to use an independent checkout. When switching from an existing local branch to an independent checkout, use the previously selected branch as the default base. Bound tasks retry the operation with their original checkout. Paused tasks and tasks whose stop is unconfirmed retain the affected checkout. Release it after the run ends and its processes have exited. A retry requires a user action and checks cleanliness and Git state again.

Commit, merge, cleanup and restore check the checkouts and refs they touch. If another run uses a merge target, prompt the user to release that target and verify its HEAD again at confirmation. A named new branch uses the managed artifact and snapshot flows. The cleanup preview lists the checkouts and any task branches eligible for removal by the existing cleanup flow. Existing tasks and recovery records retain their stored strategy. [Artifacts and snapshots](./task-lifecycle.md)

## 46. Conversation turns within one request

Reviewer planning, Worker submissions, system checks and Reviewer assessments appear in order. A requested revision opens a new Worker and Reviewer pair. A resumed reply keeps its original fold. **View evidence** opens the corresponding turn.

## Implementation acceptance scenarios

- In one temporary repository, start two isolated tasks and an in-place task in one window. Check their branches and directories. Pause or stop one and verify that the others continue and each run owns its logs and artifacts.
- Test a duplicate custom name, a detached HEAD base, a branch held by another worktree, and conflicts between the same checkout or a shared nested submodule checkout. A conflict holds only the affected operation and a retry preserves saved input.
- Simulate a window reload, a command that cannot be confirmed stopped, and a merge into a branch used by an active run. Check process state and target commits before recovery. Verify that completed writes and commands retain their results. Check long names, focus and recovery actions in narrow English and Chinese layouts.
