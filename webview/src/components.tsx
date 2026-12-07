import { ModelPicker } from './ModelPicker';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import type { ConnectionSummary, ModelBinding } from '../../src/shared/model';
import { useUI } from './context';

export function Icon({
  name,
  className = '',
}: {
  name:
    | 'plus'
    | 'settings'
    | 'trash'
    | 'close'
    | 'arrow'
    | 'tasks'
    | 'edit'
    | 'play'
    | 'pause'
    | 'stop'
    | 'check'
    | 'expand'
    | 'compact'
    | 'minimize'
    | 'restore';
  className?: string;
}) {
  const paths = {
    expand: 'M10 2h4v4M14 2 9 7M6 14H2v-4M2 14l5-5',
    compact: 'M14 2 9 7m0-4v4h4M2 14l5-5m-4 0h4v4',
    minimize: 'M3 8h10',
    restore: 'M3 5h8v8H3zM6 2h8v8',
    plus: 'M8 2v12M2 8h12',
    settings: 'M8 1v2m0 10v2M1 8h2m10 0h2M3 3l2 2m6 6 2 2M3 13l2-2m6-6 2-2M8 4a4 4 0 1 0 .01 0',
    trash: 'M3 4h10M6 4V2h4v2M4 4l1 10h6l1-10M7 6v5m2-5v5',
    close: 'm3 3 10 10M13 3 3 13',
    arrow: 'm10 3-5 5 5 5',
    tasks: 'M2 2h12v12H2zM6 2v12',
    edit: 'm3 10 8-8 3 3-8 8-4 1z',
    play: 'm4 2 9 6-9 6z',
    pause: 'M5 3v10m6-10v10',
    stop: 'M3 3h10v10H3z',
    check: 'm2 8 4 4 8-9',
  };
  return (
    <svg
      className={`icon ${className}`}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function Dialog({
  title,
  children,
  footer,
  onClose,
  danger = false,
  busy = false,
}: {
  title: string;
  children: ReactNode;
  footer: ReactNode;
  onClose(): void;
  danger?: boolean;
  busy?: boolean;
}) {
  const { tr, pending: globalPending } = useUI();
  const pending = globalPending || busy;
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const target = ref.current;
    const controls =
      'button:enabled, input:enabled:not([type="hidden"]), textarea:enabled, select:enabled, [tabindex="0"]:not(:disabled)';
    const first =
      target?.querySelector<HTMLElement>(
        '.dialog-content input:enabled:not([type="hidden"]), .dialog-content select:enabled, .dialog-content textarea:enabled',
      ) ??
      target?.querySelector<HTMLElement>('footer button:enabled') ??
      target?.querySelector<HTMLElement>(controls);
    first?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        [...document.querySelectorAll('.modal-backdrop [role="dialog"]')].at(-1) !== target
      ) {
        return;
      }
      if (event.key === 'Escape' && !event.defaultPrevented && !pendingRef.current) {
        event.preventDefault();
        closeRef.current();
      }
      if (event.key === 'Tab' && target) {
        const focusable = [...target.querySelectorAll<HTMLElement>(controls)];
        const first = focusable[0],
          last = focusable.at(-1);
        if (
          event.shiftKey &&
          (document.activeElement === first || !target.contains(document.activeElement))
        ) {
          event.preventDefault();
          last?.focus();
        } else if (
          !event.shiftKey &&
          (document.activeElement === last || !target.contains(document.activeElement))
        ) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
      if (previous?.isConnected) {
        previous.focus();
      }
    };
  }, []);
  return (
    <div className="modal-backdrop">
      <section
        className={`dialog ${danger ? 'dialog-danger' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        ref={ref}
      >
        <header className="dialog-header">
          <h2 id={titleId}>{title}</h2>
          <button
            className="icon-button"
            aria-label={tr('close')}
            onClick={onClose}
            disabled={pending}
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="dialog-content">{children}</div>
        <footer className="dialog-footer">{footer}</footer>
      </section>
    </div>
  );
}
export function Confirm({
  title,
  name,
  hint,
  actionLabel,
  onConfirm,
  onClose,
  danger = false,
}: {
  title: string;
  name?: string;
  hint: string;
  actionLabel: string;
  onConfirm(): Promise<unknown>;
  onClose(): void;
  danger?: boolean;
}) {
  const { tr, pending } = useUI();
  return (
    <Dialog
      title={title}
      onClose={onClose}
      danger={danger}
      footer={
        <>
          <button onClick={onClose} disabled={pending}>
            {tr('cancel')}
          </button>
          <button
            className={danger ? 'danger' : 'primary'}
            onClick={() => {
              void onConfirm()
                .then(onClose)
                .catch(() => undefined);
            }}
            disabled={pending}
          >
            {actionLabel}
          </button>
        </>
      }
    >
      {name && <h3 className="break-text">{name}</h3>}
      <p>{hint}</p>
    </Dialog>
  );
}
export function ModelFields({
  agent,
  value,
  onChange,
  connections,
  disabled = false,
}: {
  agent: 'worker' | 'reviewer';
  value: ModelBinding;
  onChange(value: ModelBinding): void;
  connections: ConnectionSummary[];
  disabled?: boolean;
}) {
  const { tr } = useUI();
  const known = connections.some((c) => c.id === value.connectionId);
  return (
    <fieldset className={`model-fields ${agent}`} disabled={disabled}>
      <legend>{tr(agent)}</legend>
      <label>
        {tr('connection')}
        <select
          aria-label={`${tr(agent)} ${tr('connection')}`}
          value={value.connectionId}
          onChange={(event) => {
            const c = connections.find((item) => item.id === event.target.value);
            onChange({ connectionId: c?.id || '', model: c?.defaultModel || '' });
          }}
        >
          <option value="">{tr('selectConnection')}</option>
          {value.connectionId && !known && (
            <option value={value.connectionId}>{tr('missingConnection')}</option>
          )}
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <ModelPicker
        label={`${tr(agent)} ${tr('modelId')}`}
        connectionId={value.connectionId}
        value={value.model}
        onChange={(model) => onChange({ ...value, model })}
      />
    </fieldset>
  );
}
