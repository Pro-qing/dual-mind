import { TaskLifecyclePanels, DeleteTaskDialog } from './Lifecycle';
import type { DerivedTask } from './derivedTask';
import { OperationError, toAppError, type AppError } from '../../src/shared/errors';
import { ErrorNotice } from './ErrorNotice';
import type { ReactNode } from 'react';
import { TaskChat } from './TaskChat';
import { EditorAttachment } from './EditorAttachment';
import { ExecutionControls, statusKey } from './Execution';
import { terminalStatuses } from '../../src/shared/execution';
import { useEffect, useRef, useState } from 'react';
import type {
  GitStrategy,
  RepositoryInfo,
  RoleSnapshot,
  TaskDraft,
  TaskInput,
} from '../../src/shared/model';
import { builtInRole } from '../../src/shared/roles';
import { Dialog, Icon, ModelFields } from './components';
import { useUI } from './context';

type TaskView = Omit<TaskDraft, 'status'> & {
  status: 'draft' | 'reviewing' | 'working' | 'paused' | 'completed';
  round?: number;
};
export function TaskForm({
  task,
  derived,
  onClose,
  onSaved,
}: {
  task?: TaskDraft;
  derived?: DerivedTask;
  onClose(): void;
  onSaved(id: string): void;
}) {
  const { snapshot, tr, run, pending, execute, execution } = useUI();
  const source = task ?? derived?.source;
  const operationId = useRef(derived?.operationId ?? crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [input, setInput] = useState<TaskInput>(() => ({
    git: derived
      ? { mode: 'managed', ...(derived.baseBranch ? { baseBranch: derived.baseBranch } : {}) }
      : (task?.git ?? { mode: 'managed' }),
    name: source?.name || '',
    requirements: source?.requirements || '',
    editorContext: task?.editorContext,
    roleId: source?.role.id || '',
    maxRounds: source?.maxRounds || 5,
    worker: { ...(source?.worker || snapshot.defaults.worker) },
    reviewer: { ...(source?.reviewer || snapshot.defaults.reviewer) },
  }));
  const [repository, setRepository] = useState<RepositoryInfo>();
  const [branchError, setBranchError] = useState<AppError>();
  const [saveError, setSaveError] = useState<AppError>();
  const [loadingBranches, setLoadingBranches] = useState(false);
  const managed = input.git?.mode === 'managed' ? input.git : undefined;
  const [commitBase, setCommitBase] = useState(Boolean(managed?.baseCommit));
  const [commitHash, setCommitHash] = useState(managed?.baseCommit ?? '');
  const customBranch = managed?.branchName !== undefined;
  const strategyLocked = Boolean(
    task &&
    (snapshot.preparedTaskIds?.includes(task.id) ||
      execution.preparedTaskIds?.includes(task.id) ||
      execution.runs.some((item) => item.taskId === task.id && item.directory)),
  );
  const refreshBranches = async () => {
    setLoadingBranches(true);
    setBranchError(undefined);
    try {
      setRepository((await execute({ kind: 'git.branches' })).repository);
    } catch (error) {
      setBranchError(toAppError(error));
    } finally {
      setLoadingBranches(false);
    }
  };
  useEffect(() => {
    void refreshBranches();
  }, []);
  const builtIn = snapshot.roles.filter((role) => role.builtIn),
    custom = snapshot.roles.filter((role) => !role.builtIn);
  const incomplete = [input.worker, input.reviewer].some(
    (binding) =>
      !binding.model ||
      !snapshot.connections.some((c) => c.id === binding.connectionId && c.hasKey),
  );
  const save = async () => {
    if (saving || capturing) {
      return;
    }
    setSaving(true);
    setSaveError(undefined);
    try {
      let value = input;
      if (managed && commitBase && !strategyLocked) {
        const baseCommit = (await execute({ kind: 'git.base.resolve', hash: commitHash.trim() }))
          .baseCommit;
        if (!baseCommit) {
          throw new OperationError('invalidMessage');
        }
        value = { ...input, git: { mode: 'managed', branchName: managed.branchName, baseCommit } };
      }
      if (derived) {
        const result = await execute(
          derived.kind === 'restore'
            ? {
                kind: 'git.restore',
                snapshotId: derived.snapshotId!,
                operationId: operationId.current,
                input: value,
              }
            : {
                kind: 'task.followup',
                taskId: derived.taskId!,
                operationId: operationId.current,
                input: value,
              },
        );
        if (!result.createdTaskId) {
          throw new OperationError('notFound');
        }
        onSaved(result.createdTaskId);
        return;
      }
      const next = await run({ kind: 'task.save', id: task?.id, input: value });
      const id = next.savedTaskId || task?.id || next.selectedTaskId;
      if (!id) {
        throw new OperationError('notFound');
      }
      onSaved(id);
    } catch (error) {
      setSaveError(toAppError(error));
      if (derived) {
        setUncertain(
          [
            'operationTimeout',
            'workbenchClosed',
            'artifactRestorePartial',
            'artifactStorage',
          ].includes(toAppError(error).code) ||
            Boolean(snapshot.tasks.find((item) => item.id === operationId.current)),
        );
      }
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={tr(
        derived
          ? derived.kind === 'restore'
            ? 'artifactRestore'
            : 'artifactFollowup'
          : task
            ? 'editTask'
            : 'newTask',
      )}
      busy={saving}
      onClose={onClose}
      footer={
        <>
          <span className="footer-hint">{tr('taskSaveHint')}</span>
          <button disabled={pending || saving} onClick={onClose}>
            {tr('cancel')}
          </button>
          <button
            className="primary"
            type="submit"
            form="task-form"
            disabled={
              pending ||
              saving ||
              capturing ||
              (input.git?.mode === 'branch' && !input.git.branch) ||
              (customBranch && !managed?.branchName?.trim()) ||
              (managed && commitBase && !commitHash.trim())
            }
          >
            {tr(uncertain ? 'artifactRetry' : task ? 'saveTask' : 'createTask')}
          </button>
        </>
      }
    >
      <form
        id="task-form"
        className="form-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save().catch(() => undefined);
        }}
      >
        {derived && (
          <p className="notice">
            {tr(derived.kind === 'restore' ? 'artifactRestoreHint' : 'artifactFollowupHint')}
          </p>
        )}
        {uncertain && <p className="notice warning">{tr('operationUncertain')}</p>}
        <fieldset disabled={saving || uncertain} className="form-fields">
          {saveError && <ErrorNotice error={saveError} locale={snapshot.locale} />}
          <label>
            {tr('taskName')} <span className="required">*</span>
            <input
              required
              maxLength={200}
              value={input.name}
              onChange={(event) => setInput({ ...input, name: event.target.value })}
            />
          </label>
          <label>
            {tr('requirements')} <span className="required">*</span>
            <textarea
              required
              rows={3}
              maxLength={50000}
              value={input.requirements}
              onChange={(event) => setInput({ ...input, requirements: event.target.value })}
            />
          </label>
          <EditorAttachment
            taskId={task?.id}
            context={input.editorContext}
            disabled={saving || pending || uncertain}
            onChange={(editorContext) => setInput((current) => ({ ...current, editorContext }))}
            onBusy={setCapturing}
            intent="task"
          />
          <fieldset
            className="git-choice"
            disabled={strategyLocked || pending || derived?.kind === 'restore'}
          >
            <label>
              {tr('gitStrategy')}
              <select
                value={customBranch ? 'custom' : (input.git?.mode ?? 'managed')}
                onChange={(event) => {
                  const mode = event.target.value as GitStrategy['mode'] | 'custom';
                  const git: GitStrategy =
                    mode === 'custom' || mode === 'managed'
                      ? {
                          ...managed,
                          ...(input.git?.mode === 'branch' && input.git.branch
                            ? { baseBranch: input.git.branch }
                            : {}),
                          mode: 'managed',
                          branchName: mode === 'custom' ? '' : undefined,
                        }
                      : mode === 'branch'
                        ? { mode, branch: '' }
                        : { mode };
                  if (mode !== 'managed' && mode !== 'custom') {
                    setCommitBase(false);
                  }
                  setInput({ ...input, git });
                }}
              >
                <option value="managed">{tr('gitManaged')}</option>
                {!derived && <option value="current">{tr('gitCurrent')}</option>}
                {!derived && <option value="branch">{tr('gitBranch')}</option>}
                {!derived && <option value="custom">{tr('gitCustom')}</option>}
              </select>
            </label>
            {managed && (
              <>
                {customBranch && (
                  <label>
                    {tr('gitCustomName')}
                    <input
                      maxLength={1000}
                      value={managed.branchName}
                      onChange={(event) =>
                        setInput({ ...input, git: { ...managed, branchName: event.target.value } })
                      }
                    />
                  </label>
                )}
                <label>
                  {tr('baseBranch')}
                  <select
                    value={commitBase ? ':commit' : (managed.baseBranch ?? '')}
                    onChange={(event) => {
                      const value = event.target.value;
                      setCommitBase(value === ':commit');
                      setInput({
                        ...input,
                        git: {
                          mode: 'managed',
                          branchName: managed.branchName,
                          ...(value && value !== ':commit' ? { baseBranch: value } : {}),
                        },
                      });
                    }}
                  >
                    <option value="">
                      {tr('baseCurrent')}
                      {repository
                        ? ` · ${repository.currentBranch || `${tr('gitDetached')} ${repository.headCommit?.slice(0, 12) ?? ''}`}`
                        : ''}
                    </option>
                    {input.git?.mode === 'managed' &&
                      input.git.baseBranch &&
                      !repository?.branches.includes(input.git.baseBranch) && (
                        <option value={input.git.baseBranch}>{input.git.baseBranch}</option>
                      )}
                    {repository?.branches.map((branch) => (
                      <option key={branch} value={branch}>
                        {branch}
                      </option>
                    ))}
                    {!derived && <option value=":commit">{tr('gitCommitBase')}</option>}
                  </select>
                </label>
                {commitBase && (
                  <>
                    <label>
                      {tr('gitCommitId')}
                      <input
                        value={commitHash}
                        maxLength={64}
                        onChange={(event) => setCommitHash(event.target.value)}
                      />
                    </label>
                    {!!repository?.commits?.length && (
                      <label>
                        {tr('gitRecentCommit')}
                        <select
                          value={
                            repository.commits.some((entry) => entry.id === commitHash)
                              ? commitHash
                              : ''
                          }
                          onChange={(event) => setCommitHash(event.target.value)}
                        >
                          <option value="">{tr('gitCommitBase')}</option>
                          {repository.commits.map(({ id, subject }) => (
                            <option key={id} value={id}>
                              {id.slice(0, 12)} · {subject}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </>
                )}
                {repository?.dirty && <p className="notice warning">{tr('baseDirty')}</p>}
              </>
            )}
            {input.git?.mode === 'branch' && (
              <>
                <label>
                  {tr('localBranch')}
                  <select
                    value={input.git.branch}
                    onChange={(event) =>
                      setInput({ ...input, git: { mode: 'branch', branch: event.target.value } })
                    }
                  >
                    <option value="">{tr('selectBranch')}</option>
                    {input.git.branch && !repository?.branches.includes(input.git.branch) && (
                      <option value={input.git.branch}>{input.git.branch}</option>
                    )}
                    {repository?.branches.map((branch) => (
                      <option key={branch} value={branch}>
                        {branch}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {!managed && repository && (
              <p className="hint">
                {tr('gitCurrentBranch')} · {repository.currentBranch || tr('gitDetached')}{' '}
                {repository.headCommit?.slice(0, 12)}
              </p>
            )}
            {!managed &&
              repository?.dirty &&
              (input.git?.mode === 'current' ||
                (input.git?.mode === 'branch' &&
                  input.git.branch === repository.currentBranch)) && (
                <p className="notice">{tr('gitUseInProgress')}</p>
              )}
            <button type="button" disabled={loadingBranches} onClick={() => void refreshBranches()}>
              {tr('refreshBranches')}
            </button>
            {branchError && <ErrorNotice error={branchError} locale={snapshot.locale} />}
          </fieldset>
          {strategyLocked && <p className="hint">{tr('gitLocked')}</p>}
          {input.git?.mode !== 'managed' && <p className="notice warning">{tr('gitDirectHint')}</p>}
          <fieldset className="role-choice">
            <legend>
              {tr('reviewerRole')} <span className="required">*</span>
            </legend>
            {source ? (
              <>
                <div className="readonly-field">{source.role.name}</div>
                <p className="hint">{tr('taskRoleFixed')}</p>
              </>
            ) : (
              <>
                <div className="role-choice-grid">
                  {builtIn.map((role) => (
                    <label
                      key={role.id}
                      className={`role-choice-card ${input.roleId === role.id ? 'selected' : ''}`}
                    >
                      <input
                        type="radio"
                        name="reviewer-role"
                        value={role.id}
                        checked={input.roleId === role.id}
                        onChange={() => setInput({ ...input, roleId: role.id })}
                      />
                      <strong>{role.name}</strong>
                      <span>{role.purpose}</span>
                    </label>
                  ))}
                </div>
                {custom.length > 0 && (
                  <label className="custom-role-select">
                    {tr('custom')}
                    <select
                      aria-label={tr('custom')}
                      value={custom.some((role) => role.id === input.roleId) ? input.roleId : ''}
                      onChange={(event) => setInput({ ...input, roleId: event.target.value })}
                    >
                      <option value="">{tr('chooseRole')}</option>
                      {custom.map((role) => (
                        <option key={role.id} value={role.id}>
                          {role.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}
          </fieldset>
          <p className="hint worker-text">{tr('workerRole')}</p>
          <div className="two-fields">
            <ModelFields
              agent="worker"
              connections={snapshot.connections}
              value={input.worker}
              onChange={(worker) => setInput({ ...input, worker })}
            />
            <ModelFields
              agent="reviewer"
              connections={snapshot.connections}
              value={input.reviewer}
              onChange={(reviewer) => setInput({ ...input, reviewer })}
            />
          </div>
          <label className="round-field">
            {tr('maximumRounds')}
            <input
              type="number"
              min={1}
              step={1}
              required
              value={Number.isNaN(input.maxRounds) ? '' : input.maxRounds}
              onChange={(event) => setInput({ ...input, maxRounds: event.target.valueAsNumber })}
            />
          </label>
          {incomplete && <p className="notice warning">{tr('apiIncomplete')}</p>}
        </fieldset>
      </form>
    </Dialog>
  );
}
function AgentPanel({
  agent,
  task,
  example,
}: {
  agent: 'worker' | 'reviewer';
  task: TaskView;
  example: boolean;
}) {
  const { execution, tr } = useUI();
  const runtime = execution.runs.find((r) => r.taskId === task.id);
  const model =
    (!example && runtime?.models?.[agent]?.model) || task[agent].model || tr('missingModel');
  return (
    <div className={`model-bar ${agent}`} aria-label={tr(agent)}>
      <strong>{tr(agent)}</strong>
      <span title={model}>{model}</span>
    </div>
  );
}
function TaskHome({
  tasks,
  preview,
  onSelect,
  onDelete,
  newButton,
  onPreview,
}: {
  tasks: TaskView[];
  preview: boolean;
  onSelect(task: TaskView): void;
  onDelete(task: TaskDraft): void;
  newButton: ReactNode;
  onPreview(): void;
}) {
  const { snapshot, execution, tr, pending } = useUI();
  const state = (task: TaskView) =>
    execution.runs.find(
      (run) =>
        run.taskId === task.id &&
        (run.kind !== 'conversation' || !terminalStatuses.includes(run.status)),
    );
  const paused = tasks.filter((task) =>
    preview ? task.status === 'paused' : state(task)?.status === 'paused',
  ).length;
  const active = tasks.filter((task) =>
    preview
      ? ['working', 'reviewing'].includes(task.status)
      : (state(task) &&
          state(task)?.status !== 'paused' &&
          !terminalStatuses.includes(state(task)!.status)) ||
        execution.startingTaskIds?.includes(task.id),
  ).length;
  const waiting = tasks.filter((task) =>
    preview
      ? task.status === 'draft'
      : !state(task) && !execution.startingTaskIds?.includes(task.id),
  ).length;
  const completed = tasks.filter((task) =>
    preview ? task.status === 'completed' : state(task)?.status === 'completed',
  ).length;
  return (
    <main className="task-home" aria-label={tr('home')}>
      <header className="section-heading">
        <div>
          <h2>{tr('workspaceTasks')}</h2>
          <p>{tr('homeHint')}</p>
        </div>
        {newButton}
      </header>
      {tasks.length ? (
        <>
          <div className="task-counts" aria-label={tr('workspaceTasks')}>
            <span>
              {tr('allTasks')} {tasks.length}
            </span>
            <span>
              {tr('activeTasks')} {active}
            </span>
            {paused > 0 && (
              <span>
                {tr('paused')} {paused}
              </span>
            )}
            <span>
              {tr('pendingTask')} {waiting}
            </span>
            <span>
              {tr('completed')} {completed}
            </span>
          </div>
          <div className="task-list">
            {tasks.map((task) => {
              const run = state(task);
              const starting = execution.startingTaskIds?.includes(task.id);
              return (
                <article className="task-item" key={task.id}>
                  <button
                    className="task-select"
                    onClick={() => onSelect(task)}
                    aria-label={task.name}
                    title={task.name}
                  >
                    <strong>{task.name}</strong>
                    {(run || starting) && (
                      <small className="task-row-status" title={run?.branch}>
                        {tr(statusKey(run?.status ?? 'preparing'))}
                        {run?.branch && ` · ${run.branch}`}
                      </small>
                    )}
                  </button>
                  <button
                    className="icon-button task-delete"
                    aria-label={`${tr('deleteTask')}: ${task.name}`}
                    title={tr(preview ? 'readonly' : 'deleteTask')}
                    disabled={preview || pending}
                    onClick={() => onDelete(task as TaskDraft)}
                  >
                    <Icon name="trash" />
                  </button>
                </article>
              );
            })}
          </div>
        </>
      ) : (
        <section className="empty-workbench">
          <span className="empty-symbol">+</span>
          <h2>{tr('noTasks')}</h2>
          <p>{tr(snapshot.hasWorkspace ? 'emptyDescription' : 'noWorkspace')}</p>
          <div className="empty-role-pair">
            <div className="worker">
              <h3>{tr('worker')}</h3>
              <p>{tr('workerRole')}</p>
            </div>
            <div className="reviewer">
              <h3>{tr('reviewer')}</h3>
              <p>{tr('reviewerRole')}</p>
            </div>
          </div>
        </section>
      )}
      <footer className="home-footer">
        <p>{tr('homeExecutionHint')}</p>
        {!preview && (
          <button className="text-button" onClick={onPreview}>
            {tr('samplePreview')}
          </button>
        )}
      </footer>
    </main>
  );
}
function ResultActions({ runId, available }: { runId: string; available: boolean }) {
  const { execute, tr, execution } = useUI();
  return (
    <div className="button-row">
      {(['preview', 'openDirectory'] as const).map((kind) => (
        <button
          key={kind}
          disabled={!available}
          onClick={() => void execute({ kind, runId }).catch(() => undefined)}
        >
          {tr(
            kind === 'preview'
              ? 'previewChanges'
              : execution.runs.find((r) => r.id === runId)?.git?.strategy?.mode &&
                  execution.runs.find((r) => r.id === runId)?.git?.strategy?.mode !== 'managed'
                ? 'revealProject'
                : 'openTaskDirectory',
          )}
        </button>
      ))}
    </div>
  );
}
function TaskDetail({
  task,
  preview,
  visible,
  onEdit,
  onDelete,
  onSettings,
}: {
  task: TaskView;
  preview: boolean;
  visible: boolean;
  onEdit(task: TaskDraft): void;
  onDelete(task: TaskDraft): void;
  onSettings(): void;
}) {
  const { execution, tr, pending, chatViews, updateChatView } = useUI();
  const cleaned = execution.artifacts?.some((entry) => entry.taskId === task.id && entry.cleaned);
  const currentRun = !preview
    ? execution.runs.find(
        (item) =>
          item.taskId === task.id &&
          (item.kind !== 'conversation' ||
            !terminalStatuses.includes(item.status) ||
            ['failed', 'interrupted'].includes(item.status)),
      )
    : undefined;
  const locked = currentRun && !terminalStatuses.includes(currentRun.status);
  return (
    <main className="task-content" aria-label={tr('taskDetail')}>
      <div className="task-overview">
        <header className="task-heading">
          <h1 title={task.name}>{task.name}</h1>
          <div className="task-heading-actions">
            <button
              disabled={preview || pending || Boolean(locked) || cleaned}
              onClick={() => onEdit(task as TaskDraft)}
            >
              <Icon name="edit" />
              {tr('editTask')}
            </button>
            {preview ? (
              <div className="button-row">
                {(['start', 'pause', 'stop'] as const).map((key) => (
                  <button key={key} disabled>
                    {tr(key)}
                  </button>
                ))}
              </div>
            ) : cleaned ? (
              <p className="notice">{tr('artifactCleaned')}</p>
            ) : (
              <ExecutionControls taskId={task.id} run={currentRun} onSettings={onSettings} />
            )}
            <button
              aria-expanded={Boolean(chatViews[task.id]?.detailsExpanded)}
              onClick={() =>
                updateChatView(task.id, { detailsExpanded: !chatViews[task.id]?.detailsExpanded })
              }
            >
              {tr('taskActions')}
            </button>
            {!currentRun && (
              <span className="status-badge">
                {tr(task.status === 'draft' ? 'pendingTask' : task.status)}
              </span>
            )}
          </div>
        </header>
        <details
          className="task-details"
          open={Boolean(chatViews[task.id]?.detailsExpanded)}
          onToggle={(event) =>
            updateChatView(task.id, { detailsExpanded: event.currentTarget.open })
          }
        >
          <summary>{tr('taskDetailsActions')}</summary>
          <div className="task-details-body">
            <div className="task-metadata">
              <span>
                {tr('gitStrategy')}:{' '}
                {currentRun?.branch ||
                  (task.git?.mode === 'branch'
                    ? task.git.branch
                    : tr(task.git?.mode === 'current' ? 'gitCurrent' : 'gitManaged'))}
              </span>
              <span>
                {tr('maximumRounds')} {task.maxRounds}
              </span>
            </div>
            <div className="button-row task-edit-actions">
              {!preview && currentRun && (
                <ResultActions
                  runId={currentRun.id}
                  available={Boolean(currentRun.directory) && !cleaned}
                />
              )}
              <button
                className="danger"
                disabled={preview || pending}
                aria-label={`${tr('deleteTask')}: ${task.name}`}
                onClick={() => onDelete(task as TaskDraft)}
              >
                <Icon name="trash" />
                {tr('deleteTask')}
              </button>
            </div>
            <div className="model-bars">
              <AgentPanel agent="worker" task={task} example={preview} />
              <AgentPanel agent="reviewer" task={task} example={preview} />
            </div>{' '}
          </div>
        </details>
        {!preview && <TaskLifecyclePanels task={task as TaskDraft} />}
      </div>
      <TaskChat key={task.id} task={task} preview={preview} visible={visible} />
    </main>
  );
}
export function Tasks({
  taskId,
  visible = true,
  preview,
  onPreviewChange,
  onSettings,
  onSelect,
  onNewTask,
  onEditTask,
  onDeleted,
}: {
  taskId?: string;
  visible?: boolean;
  preview: boolean;
  onPreviewChange(value: boolean): void;
  onSettings(): void;
  onSelect(id: string): void;
  onNewTask(): void;
  onEditTask(task: TaskDraft): void;
  onDeleted(id: string): void;
}) {
  const { snapshot, tr, run, pending } = useUI();
  const [deleting, setDeleting] = useState<TaskDraft | null>(null);
  const [sampleId, setSampleId] = useState<string>();
  const samples: TaskView[] = (['bug', 'feature', 'review', 'refactor'] as const).map(
    (role, index) => ({
      id: `sample-${role}`,
      name: tr((['sampleBug', 'sampleFeature', 'sampleReview', 'sampleRefactor'] as const)[index]),
      requirements: tr('sampleRequirement'),
      role: {
        ...builtInRole(role, snapshot.locale),
        id: role,
        builtIn: true,
        locale: snapshot.locale,
      } satisfies RoleSnapshot,
      status: (['reviewing', 'draft', 'draft', 'completed'] as const)[index],
      maxRounds: 5,
      round: index === 0 ? 2 : 1,
      worker: { connectionId: '', model: 'fast-model' },
      reviewer: { connectionId: '', model: 'reasoning-model' },
      createdAt: '',
      updatedAt: '',
    }),
  );
  const tasks: TaskView[] = preview ? samples : snapshot.tasks;
  const current = tasks.find((task) => task.id === (preview ? sampleId : taskId));
  const select = (task: TaskView) => {
    if (preview) {
      setSampleId(task.id);
    } else {
      void run({ kind: 'task.select', id: task.id }, false)
        .then(() => onSelect(task.id))
        .catch(() => undefined);
    }
  };
  const newButton = (
    <button
      className="primary"
      disabled={pending || preview}
      onClick={() => {
        if (snapshot.hasWorkspace) {
          onNewTask();
        } else {
          void run({ kind: 'workspace.open' }, false).catch(() => undefined);
        }
      }}
    >
      <Icon name="plus" />
      {tr(snapshot.hasWorkspace ? 'newTask' : 'openFolder')}
    </button>
  );
  return (
    <>
      {preview && (
        <div className="preview-banner" role="status">
          <span>{tr('previewBadge')}</span>
          <div className="button-row">
            {sampleId && <button onClick={() => setSampleId(undefined)}>{tr('backToHome')}</button>}
            <button
              onClick={() => {
                setSampleId(undefined);
                onPreviewChange(false);
              }}
            >
              {tr('exitPreview')}
            </button>
          </div>
        </div>
      )}
      {current ? (
        <TaskDetail
          visible={visible}
          key={current.id}
          task={current}
          preview={preview}
          onEdit={onEditTask}
          onDelete={setDeleting}
          onSettings={onSettings}
        />
      ) : (
        <TaskHome
          tasks={tasks}
          preview={preview}
          onSelect={select}
          onDelete={setDeleting}
          newButton={newButton}
          onPreview={() => onPreviewChange(true)}
        />
      )}
      {deleting && (
        <DeleteTaskDialog
          task={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => onDeleted(deleting.id)}
        />
      )}
    </>
  );
}
