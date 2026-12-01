import { editorContextLimit, type EditorContext } from '../shared/editor';
import { OperationError, redactText } from '../shared/errors';

export function editorContextData(value: unknown): EditorContext | undefined {
  if (value === undefined) {
    return undefined;
  }
  const context = value as EditorContext | null;
  if (
    !context ||
    (context.source !== 'project' && context.source !== 'task') ||
    typeof context.path !== 'string' ||
    context.path.length > 4096 ||
    /^[a-z]:/i.test(context.path) ||
    context.path.includes('\\') ||
    [...context.path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    context.path
      .split('/')
      .some((part) => !part || ['.', '..', '.git'].includes(part.toLowerCase())) ||
    !Number.isSafeInteger(context.startLine) ||
    !Number.isSafeInteger(context.endLine) ||
    context.startLine < 1 ||
    context.startLine > context.endLine ||
    typeof context.dirty !== 'boolean' ||
    typeof context.text !== 'string' ||
    context.text.includes('\0')
  ) {
    throw new OperationError('editorContextInvalid');
  }
  if (Buffer.byteLength(context.text) > editorContextLimit) {
    throw new OperationError('editorContextTooLarge');
  }
  const { source, path, startLine, endLine, dirty, text } = context;
  return { source, path, startLine, endLine, dirty, text };
}

export function redactEditorContext(
  value: unknown,
  secrets: readonly string[],
): EditorContext | undefined {
  const context = editorContextData(value);
  if (!context) {
    return undefined;
  }
  return editorContextData({
    ...context,
    path: redactText(context.path, secrets),
    text: redactText(context.text, secrets)
      .replace(
        /(-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----)[\s\S]*?(-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/g,
        '$1\n[redacted]\n$2',
      )
      .replace(
        /(\b[\w-]*(?:api[_-]?key|access[_-]?token|password|client[_-]?secret|private[_-]?key|token)["']?[ \t]*[:=][ \t]*)(?!\[redacted\])("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)(?<!\[redacted\])/gi,
        '$1[redacted]',
      ),
  });
}
