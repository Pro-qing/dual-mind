import { useRef, useState } from 'react';
import type { EditorContext } from '../../src/shared/editor';
import { OperationError, toAppError, type AppError } from '../../src/shared/errors';
import { useUI } from './context';
import { ErrorNotice } from './ErrorNotice';

export function EditorContextDetails({ context }: { context: EditorContext }) {
  const { tr } = useUI();
  const location = `${context.path}:${context.startLine}${context.endLine === context.startLine ? '' : `–${context.endLine}`}`;
  return (
    <details className="editor-context-details">
      <summary>
        <code>{location}</code>
        {context.source === 'task' && <small>{tr('editorFromTask')}</small>}
        {context.dirty && <small>{tr('editorUnsaved')}</small>}
      </summary>
      <pre>{context.text}</pre>
    </details>
  );
}

export function EditorAttachment({
  taskId,
  context,
  disabled,
  onChange,
  onBusy,
  intent,
}: {
  taskId?: string;
  context?: EditorContext;
  disabled?: boolean;
  onChange(context: EditorContext | undefined): void;
  onBusy(busy: boolean): void;
  intent: 'task' | 'chat';
}) {
  const { tr, snapshot, execute } = useUI();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError>();
  const capture = async () => {
    if (lock.current) {
      return;
    }
    lock.current = true;
    setBusy(true);
    onBusy(true);
    setError(undefined);
    try {
      const result = await execute({ kind: 'editor.capture', ...(taskId ? { taskId } : {}) });
      if (!result.editorContext) {
        throw new OperationError('editorContextUnavailable');
      }
      onChange(result.editorContext);
    } catch (error) {
      setError(toAppError(error));
    } finally {
      lock.current = false;
      setBusy(false);
      onBusy(false);
    }
  };
  return (
    <div className="editor-attachment" aria-busy={busy}>
      {context && <EditorContextDetails context={context} />}
      {error && <ErrorNotice error={error} locale={snapshot.locale} />}
      <div className="editor-attachment-actions">
        <button type="button" disabled={disabled || busy} onClick={() => void capture()}>
          {tr(context ? 'editorReplace' : 'editorAttach')}
        </button>
        {context && (
          <button
            type="button"
            className="text-button"
            disabled={disabled || busy}
            onClick={() => {
              setError(undefined);
              onChange(undefined);
            }}
          >
            {tr('editorRemove')}
          </button>
        )}
      </div>
      {context && (
        <small className="hint">
          {tr(intent === 'task' ? 'editorTaskHint' : 'editorChatHint')}
        </small>
      )}
    </div>
  );
}
