import { useEffect, useState } from 'react';
import type { TaskFileChanges } from '../../src/shared/editor';
import { OperationError, toAppError, type AppError } from '../../src/shared/errors';
import { useUI } from './context';
import { ErrorNotice } from './ErrorNotice';

export function TaskFileDiffs({
  taskId,
  expanded,
  disabled,
  refreshCount,
}: {
  taskId: string;
  expanded: boolean;
  disabled: boolean;
  refreshCount: number;
}) {
  const { execute, snapshot, tr } = useUI();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<TaskFileChanges>();
  const [error, setError] = useState<AppError>();
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!expanded || !open || disabled) {
      return;
    }
    let current = true;
    setLoading(true);
    setError(undefined);
    void execute({ kind: 'editor.diff.files', taskId })
      .then((result) => {
        if (!result.taskFileChanges) {
          throw new OperationError('editorDiffUnavailable');
        }
        if (current) {
          setValue(result.taskFileChanges);
        }
      })
      .catch((error: unknown) => {
        if (current) {
          setValue(undefined);
          setError(toAppError(error));
        }
      })
      .finally(() => {
        if (current) {
          setLoading(false);
        }
      });
    return () => {
      current = false;
    };
  }, [disabled, execute, expanded, open, refresh, refreshCount, taskId]);

  const show = async (path: string, token: string) => {
    setError(undefined);
    setOpening(true);
    try {
      await execute({ kind: 'editor.diff', taskId, path, token });
    } catch (error) {
      setError(toAppError(error));
    } finally {
      setOpening(false);
    }
  };
  const busy = loading || opening;
  return (
    <details className="task-file-diffs" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {tr('editorTaskDiffs')}
        {value ? ` (${value.files.length})` : ''}
      </summary>
      <button
        type="button"
        className="text-button"
        disabled={disabled || busy}
        onClick={() => setRefresh((count) => count + 1)}
      >
        {tr('editorRefreshDiffs')}
      </button>
      {error && <ErrorNotice error={error} locale={snapshot.locale} />}
      <div aria-busy={busy}>
        {value?.files.length ? (
          <ul>
            {value.files.map((file) => {
              const name = file.previousPath ? `${file.previousPath} → ${file.path}` : file.path;
              return (
                <li key={file.path}>
                  <small>{tr(`editorDiff_${file.status}`)}</small>{' '}
                  {file.unavailable ? (
                    <>
                      <code>{name}</code> <small>{tr(`editorDiff_${file.unavailable}`)}</small>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="text-button"
                      title={name}
                      disabled={disabled || busy || error?.code === 'artifactChanged'}
                      onClick={() => void show(file.path, value.token)}
                    >
                      <code>{name}</code>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : value ? (
          <p>{tr('editorNoDiffs')}</p>
        ) : null}
        {loading && <p role="status">{tr('loading')}</p>}
      </div>
    </details>
  );
}
