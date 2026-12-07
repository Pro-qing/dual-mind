import { PythonDiscovery } from '../../src/execution/python';
import { BundledTools } from '../../src/execution/bundledTools';
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fixture, taskInput } from './fixtures';
import { modelServer } from './modelServer';
import { GitProcess } from '../../src/git/process';
import {
  TaskWorkspaces,
  taskGitStorageKey,
  type TaskGitWorkspace,
} from '../../src/git/taskWorkspaces';
import { OperationError } from '../../src/shared/errors';
import type { EditorContext } from '../../src/shared/editor';
import { ExecutionService } from '../../src/execution/service';
import { Inference } from '../../src/providers/inference';
import { RunRecords, validateConfig } from '../../src/execution/records';
import { terminalStatuses, type RunSummary, type Protocol } from '../../src/shared/execution';
import {
  CommandShutdownError,
  LocalCommands,
  type CommandRunner,
} from '../../src/execution/commands';
async function waitUntil(check: () => boolean, max = process.platform === 'win32' ? 60000 : 15000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > max) {
      throw new Error('Expected execution state was not reached.');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
function nodeCommand(script: string) {
  const quote = (value: string) =>
    "'" + value.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''") + "'";
  return `${process.platform === 'win32' ? '& ' : ''}${quote(process.execPath)} -e ${quote(script)}`;
}
type ReviewReply =
  | 'tool-only'
  | 'handoff'
  | 'text-marker'
  | 'read'
  | 'bad-arguments'
  | 'low-confidence'
  | 'continue-without-plan';
async function setup(
  t: TestContext,
  options: {
    toolBehavior?: {
      mode: 'file' | 'command' | 'order' | 'unknown';
      enabled: boolean;
      agent?: 'worker' | 'reviewer';
    };
    longExchange?: { agent: 'worker' | 'reviewer'; turns: number; calls: number; holdAt?: number };
    backgroundCommand?: boolean;
    unresolvedSubmission?: boolean;
    splitCommandOutput?: boolean;
    contextOverflow?: { once: boolean; summaryFailure?: boolean; large: boolean };
    git?: import('../../src/shared/model').GitStrategy;
    workspaceGit?: ConstructorParameters<typeof GitProcess>[0];
    flip?: boolean;
    reviewProtocol?: Protocol;
    reviewReplies?: readonly ReviewReply[];
    workerCompletionReplies?: readonly ('text' | 'read')[];
    requirements?: string;
    approve?: boolean;
    slow?: boolean;
    holdPlanningRequests?: boolean;
    slowWorker?: boolean;
    fixedInitially?: boolean;
    finishImmediately?: boolean;
    holdReview?: boolean;
    badReviewer?: boolean;
    invalidCommandReference?: boolean;
    reviewerReadsCommandOutput?: boolean;
    badCheck?: boolean;
    mutateCheck?: boolean;
    switchDuringCheck?: boolean;
    autonomous?: boolean;
    artifactDirectory?: string;
    readingOnly?: boolean;
    unavailable?: boolean;
    shutdownFailure?: boolean;
    realCommands?: boolean;
    bundledTools?: boolean;
    python?: PythonDiscovery;
    badArguments?: 'once' | 'always' | 'json';
    streamSecret?: string;
    editorContext?: EditorContext;
    failure?: {
      agent: 'worker' | 'reviewer';
      phase?: 'planning' | 'answering' | 'reviewer';
      at: number;
      enabled: boolean;
      status?: number;
    };
  } = {},
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dualmind-execution-test-')));
  const cleanup: { service?: ExecutionService; server?: { close(): Promise<void> } } = {};
  t.after(async () => {
    await cleanup.service?.shutdown();
    await cleanup.server?.close();
    await rm(root, { recursive: true, force: true });
  });
  const repo = join(root, 'repo'),
    storage = join(root, 'storage');
  await mkdir(repo);
  await mkdir(storage);
  const config = join(root, 'gitconfig');
  await writeFile(config, '');
  const gitEnv = { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };
  const git = new GitProcess({ env: gitEnv });
  for (const args of [
    ['init'],
    ['symbolic-ref', 'HEAD', 'refs/heads/main'],
    ['config', 'user.name', 'test'],
    ['config', 'user.email', 'test@example.invalid'],
  ]) {
    await git.checked(args, repo);
  }
  await writeFile(join(repo, 'file.txt'), 'baseline');
  await git.checked(['add', 'file.txt'], repo);
  await git.checked(['commit', '-m', 'fixture'], repo);
  const f = fixture();
  let workerCalls = 0,
    reviewerCalls = 0;
  let reviewTurns = 0;
  let workerCompletionDetours = 0;
  let invalidCommandReferenceInjected = false;
  const captured: { agent: string; body: Record<string, unknown> }[] = [];
  let release: (() => void) | undefined;
  const server = await modelServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => {
      raw += String(chunk);
    });
    request.on('end', () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      const agent = body.model === 'worker-model' ? 'worker' : 'reviewer';
      captured.push({ agent, body });
      const count = agent === 'worker' ? ++workerCalls : ++reviewerCalls;
      const tools = body.tools as { name?: string; function?: { name: string } }[];
      const planning = tools.some((tool) => (tool.name || tool.function?.name) === 'submit_plan');
      const texts = JSON.stringify(body);
      const answering = tools.some(
        (tool) => (tool.name || tool.function?.name) === 'submit_answer',
      );
      const phase = answering ? 'answering' : planning ? 'planning' : agent;
      const summarize = tools.some(
        (tool) => (tool.name || tool.function?.name) === 'submit_context_summary',
      );
      const sendSummary = () => {
        const call = {
          name: 'submit_context_summary',
          arguments: JSON.stringify({
            summary:
              'Goal: change file.txt to fixed. Original files were inspected. Preserve acceptance criterion artifact; read saved operation output if needed. No acceptance has been granted yet.',
          }),
        };
        response.setHeader('Content-Type', 'text/event-stream');
        const events = body.input
          ? [
              {
                type: 'response.completed',
                response: {
                  status: 'completed',
                  output: [{ type: 'function_call', call_id: 'summary', ...call }],
                },
              },
            ]
          : [
              {
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [{ index: 0, id: 'summary', type: 'function', function: call }],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
              '[DONE]',
            ];
        response.end(
          events
            .map(
              (event) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`,
            )
            .join(''),
        );
      };
      if (summarize) {
        if (agent === 'worker') {
          workerCalls--;
        } else {
          reviewerCalls--;
        }
        if (options.contextOverflow?.summaryFailure) {
          response.writeHead(401);
          response.end('{}');
        } else {
          sendSummary();
        }
        return;
      }
      if (options.contextOverflow?.once && agent === 'worker' && count === 2) {
        options.contextOverflow.once = false;
        workerCalls--;
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { code: 'context_length_exceeded' } }));
        return;
      }
      if (
        options.failure?.enabled &&
        agent === options.failure.agent &&
        count >= options.failure.at &&
        (!options.failure.phase || options.failure.phase === phase)
      ) {
        if (agent === 'worker') {
          workerCalls--;
        } else {
          reviewerCalls--;
        }
        response.writeHead(options.failure.status ?? 401, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { code: 'temporary', message: 'fixture failure' } }));
        return;
      }
      const reviewReply = phase === 'reviewer' ? options.reviewReplies?.[reviewTurns++] : undefined;
      const plan = {
        objective: 'Change file.txt to fixed.',
        requirements: texts.includes('Human-only correction')
          ? 'Human-only correction'
          : 'Change file.txt to fixed.',
        steps: ['Inspect file.txt', 'Implement and verify the requested change'],
        criteria: [
          {
            id: 'artifact',
            description: 'file.txt contains fixed',
            verification: options.autonomous ? 'command' : 'reading',
            evidence: 'Inspect the actual artifact and test result',
            reason: options.autonomous ? '' : 'A single text artifact can be directly inspected',
          },
        ],
        revisionReason: planning ? '' : 'Repair the failed artifact and provide current evidence',
      };
      const messages = (body.messages || body.input) as Record<string, unknown>[];
      const commandIds = messages
        .flatMap((message) => {
          if (
            message.role !== 'tool' &&
            message.type !== 'function_call_output' &&
            message.role !== 'user'
          ) {
            return [];
          }
          try {
            const result = JSON.parse(String(message.content || message.output));
            if (result.handoff === 'execution_recovery') {
              return result.commands
                .filter(
                  (command: { purpose: string; ok: boolean }) =>
                    command.purpose === 'verify' && command.ok,
                )
                .map((command: { id: string }) => command.id);
            }
            return result.id && result.purpose === 'verify' ? [result.id as string] : [];
          } catch {
            return [];
          }
        })
        .slice(-1);
      const handoff = messages
        .flatMap((m) => {
          if (m.role !== 'user') {
            return [];
          }
          try {
            const value = JSON.parse(String(m.content));
            return value.handoff === 'worker_artifacts' ? [value] : [];
          } catch {
            return [];
          }
        })
        .at(-1);
      const rejected = /"accepted":false/.test(
        messages
          .filter((m) => m.role === 'tool' || m.type === 'function_call_output')
          .map((m) => String(m.content || m.output))
          .at(-1) || '',
      );
      const approve =
        reviewReply === 'tool-only' ||
        reviewReply === 'handoff' ||
        reviewReply === 'low-confidence' ||
        (!rejected &&
          (options.approve ||
            options.readingOnly ||
            options.fixedInitially ||
            (handoff?.round ?? 0) > 1) &&
          !options.backgroundCommand &&
          !handoff?.submission?.unresolved?.length);
      const preparing = options.autonomous && options.flip && count === 1;
      const workerStep =
        count -
        workerCompletionDetours -
        (options.longExchange?.agent === 'worker' ? options.longExchange.turns : 0) -
        (options.autonomous && options.flip ? 1 : 0) -
        (options.badArguments && options.badArguments !== 'always' && count > 1 ? 1 : 0);
      const step = options.finishImmediately
        ? 1
        : options.autonomous
          ? (workerStep - 1) % 3
          : (workerStep - 1) % 2;
      const injectInvalidCommandReference =
        options.invalidCommandReference &&
        agent === 'worker' &&
        !invalidCommandReferenceInjected &&
        step === (options.autonomous ? 2 : 1);
      if (injectInvalidCommandReference) {
        invalidCommandReferenceInjected = true;
      }
      const reviewerReadCommandOutput =
        options.reviewerReadsCommandOutput && agent === 'reviewer' && !planning && count === 2;
      const reviewerReadRecordedCommandOutput =
        options.reviewerReadsCommandOutput && agent === 'reviewer' && !planning && count === 3;
      const userHandoff = messages
        .filter((m) => m.role === 'user')
        .map((m) => {
          try {
            return JSON.parse(String(m.content));
          } catch {
            return undefined;
          }
        })
        .filter((m) => m?.handoff === 'user_messages')
        .at(-1);
      if (answering && userHandoff?.currentPlan) {
        plan.revisionReason = 'Apply queued user requirements';
      }
      const invalidArguments =
        agent === 'worker' &&
        options.badArguments &&
        (options.badArguments === 'always' || count === 1);
      const call = invalidArguments
        ? {
            name: 'run_command',
            arguments:
              options.badArguments === 'json'
                ? '{"secret":"must-not-log"'
                : JSON.stringify({
                    name: 'invalid',
                    command: [17, 'must-not-log'],
                    purpose: 'explore',
                    criterionIds: [],
                  }),
          }
        : answering && !JSON.stringify(userHandoff?.messages).includes('modification')
          ? {
              name: 'submit_answer',
              arguments: JSON.stringify({
                answer: 'Read-only answer about the current artifact.',
              }),
            }
          : options.badReviewer && agent === 'reviewer'
            ? {
                name: 'write_file',
                arguments: '{"path":"file.txt","content":"reviewer-write"}',
              }
            : options.badCheck && agent === 'worker'
              ? { name: 'run_check', arguments: '{"id":"check","program":"injected"}' }
              : planning
                ? { name: 'submit_plan', arguments: JSON.stringify(plan) }
                : preparing && agent === 'worker'
                  ? {
                      name: 'run_command',
                      arguments: JSON.stringify({
                        name: 'Prepare dependencies',
                        command: options.realCommands
                          ? nodeCommand('process.stdout.write("ready")')
                          : 'prepare-test-double',
                        purpose: 'prepare',
                        criterionIds: [],
                      }),
                    }
                  : agent === 'worker'
                    ? step === 0
                      ? {
                          name: 'write_file',
                          arguments: JSON.stringify({
                            path: options.artifactDirectory
                              ? `${options.artifactDirectory}/file.txt`
                              : 'file.txt',
                            content:
                              workerStep === 1 && !options.readingOnly && !options.fixedInitially
                                ? 'bad'
                                : 'fixed',
                          }),
                        }
                      : options.autonomous && step === 1
                        ? {
                            name: 'run_command',
                            arguments: JSON.stringify({
                              name: 'Verify artifact',
                              cwd: options.artifactDirectory,
                              command: options.realCommands
                                ? nodeCommand(
                                    options.backgroundCommand
                                      ? 'const c=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"}); c.unref()'
                                      : 'if(require("node:fs").readFileSync("file.txt","utf8")!=="fixed")process.exit(1)',
                                  )
                                : 'test-double',
                              purpose: 'verify',
                              criterionIds: ['artifact'],
                            }),
                          }
                        : {
                            name: 'finish_work',
                            arguments: JSON.stringify({
                              summary: 'Inspect the updated artifact.',
                              completedSteps: ['Changed file.txt'],
                              evidence: [
                                {
                                  criterionId: 'artifact',
                                  commandIds,
                                  evidence: 'Read file.txt and the recorded result',
                                },
                              ],
                              unresolved: options.unresolvedSubmission
                                ? ['Required check failed; test-secret-worker']
                                : [],
                            }),
                          }
                    : {
                        name: 'submit_review',
                        arguments: JSON.stringify({
                          verdict: approve ? 'pass' : 'fail',
                          risk: approve ? 'low' : 'medium',
                          confidence:
                            reviewReply === 'low-confidence' ? 0.79 : approve ? 0.94 : 0.82,
                          issues: approve ? [] : ['The submitted work still needs changes.'],
                          evidence: [
                            'Inspected actual file.txt and the recorded command evidence',
                            ...(handoff?.commands ?? []).map(
                              (command: { id: string }) =>
                                `Command ${command.id} recorded as verification evidence`,
                            ),
                          ],
                          reasoning: approve
                            ? 'The current artifacts satisfy the requested outcome.'
                            : 'The current artifacts or unresolved work need another iteration.',
                          summary: approve ? 'Verified.' : 'Fix the failing check.',
                          nextStep: {
                            action:
                              approve && reviewReply !== 'continue-without-plan'
                                ? 'finish'
                                : 'continue',
                            instructions:
                              reviewReply === 'handoff'
                                ? 'Confirm the commit and merge into master in Task artifacts.'
                                : approve
                                  ? 'No further changes are required.'
                                  : 'Address the review findings.',
                          },
                          ...(approve || reviewReply === 'continue-without-plan'
                            ? {}
                            : { nextPlan: plan }),
                        }),
                      };
      if (injectInvalidCommandReference && call.name === 'finish_work') {
        const args = JSON.parse(call.arguments) as { evidence: { commandIds: string[] }[] };
        args.evidence[0].commandIds = [...commandIds, 'invented-command-id'];
        call.arguments = JSON.stringify(args);
      }
      const id = `${agent}-${count}`;
      let batch = injectInvalidCommandReference
        ? [
            { id: `${id}-first`, name: 'list_files', arguments: '{}' },
            { id, ...call },
          ]
        : (options.badCheck && agent === 'worker') || invalidArguments
          ? [
              {
                id: `${id}-first`,
                name: 'write_file',
                arguments: '{"path":"file.txt","content":"must-not-execute"}',
              },
              { id, ...call },
            ]
          : [{ id, ...call }];
      if (reviewerReadCommandOutput) {
        batch = [
          {
            id,
            name: 'read_command_output',
            arguments: JSON.stringify({ id: 'legacy-unknown-command-id' }),
          },
        ];
      } else if (reviewerReadRecordedCommandOutput) {
        batch = [
          {
            id,
            name: 'read_command_output',
            arguments: JSON.stringify({
              id:
                handoff?.commands?.find(
                  (command: { purpose: string }) => command.purpose === 'verify',
                )?.id ?? 'missing-host-command-id',
            }),
          },
        ];
      }
      if (options.toolBehavior?.enabled && agent === (options.toolBehavior.agent ?? 'worker')) {
        const mode = options.toolBehavior.mode;
        if (mode === 'unknown') {
          batch = [
            { id, name: 'nonexistent_tool', arguments: '{}' },
            {
              id: `${id}-write`,
              name: 'write_file',
              arguments: '{"path":"file.txt","content":"must-not-execute"}',
            },
          ];
        } else if (mode === 'order') {
          batch = [
            {
              id,
              name: 'finish_work',
              arguments: JSON.stringify({
                summary: 'This batch must be rejected before execution',
                completedSteps: [],
                evidence: [{ criterionId: 'result', commandIds: [], evidence: 'Not executed' }],
                unresolved: [],
              }),
            },
            { id: `${id}-read`, name: 'list_files', arguments: '{}' },
          ];
        } else if (count % 2 === 0) {
          batch = [{ id, name: 'list_files', arguments: '{}' }];
        } else {
          batch = [
            {
              id,
              name: mode === 'file' ? 'read_file' : 'run_command',
              arguments:
                mode === 'file'
                  ? '{"path":"missing.txt"}'
                  : JSON.stringify({
                      name: `Changed label ${count}`,
                      command: nodeCommand('console.error("failed probe"); process.exit(7)'),
                      purpose: 'explore',
                      criterionIds: [],
                    }),
            },
            agent === 'worker'
              ? {
                  id: `${id}-write`,
                  name: 'write_file',
                  arguments: '{"path":"file.txt","content":"must-not-execute"}',
                }
              : { id: `${id}-read`, name: 'list_files', arguments: '{}' },
          ];
        }
      }
      if (
        options.longExchange &&
        agent === options.longExchange.agent &&
        count <= options.longExchange.turns
      ) {
        batch = Array.from({ length: options.longExchange.calls }, (_, index) => ({
          id: `${id}-read-${index}`,
          name: 'read_file',
          arguments: '{"path":"file.txt"}',
        }));
      }
      if (reviewReply === 'text-marker') {
        batch = [];
      } else if (reviewReply === 'read') {
        batch = [{ id, name: 'read_file', arguments: '{"path":"file.txt"}' }];
      } else if (reviewReply === 'bad-arguments') {
        batch = [{ id, name: 'submit_review', arguments: '{"verdict":"pass"}' }];
      }
      const workerCompletionReply =
        batch.length === 1 && batch[0].name === 'finish_work'
          ? options.workerCompletionReplies?.[workerCompletionDetours]
          : undefined;
      if (workerCompletionReply) {
        workerCompletionDetours++;
        batch =
          workerCompletionReply === 'text'
            ? []
            : [{ id, name: 'read_file', arguments: '{"path":"file.txt"}' }];
      }
      const publicText =
        reviewReply === 'tool-only'
          ? ''
          : reviewReply === 'text-marker'
            ? 'TASK_COMPLETE'
            : options.contextOverflow?.large && agent === 'worker' && count === 1
              ? 'public investigation '.repeat(1500)
              : `${agent} public output`;
      const send = () => {
        response.setHeader('Content-Type', 'text/event-stream');
        if (options.streamSecret) {
          const chunks = [
            'filler '.repeat(3000) + options.streamSecret.slice(0, 13),
            options.streamSecret.slice(13),
          ];
          for (const text of chunks) {
            const delta = request.url?.endsWith('/responses')
              ? { type: 'response.output_text.delta', delta: text }
              : { choices: [{ index: 0, delta: { content: text } }] };
            response.write(`data: ${JSON.stringify(delta)}\n\n`);
          }
        }
        const events = request.url?.endsWith('/responses')
          ? [
              ...(publicText ? [{ type: 'response.output_text.delta', delta: publicText }] : []),
              {
                type: 'response.completed',
                response: {
                  status: 'completed',
                  output: [
                    { type: 'reasoning', encrypted_content: `${agent}_PRIVATE_PROTOCOL` },
                    ...(options.contextOverflow?.large && agent === 'worker' && count === 1
                      ? [{ type: 'message', content: [{ type: 'output_text', text: publicText }] }]
                      : []),
                    ...batch.map((item) => ({
                      type: 'function_call',
                      call_id: item.id,
                      id: `item-${item.id}`,
                      name: item.name,
                      arguments: item.arguments,
                    })),
                  ],
                },
              },
            ]
          : request.url?.endsWith('/messages')
            ? [
                { type: 'message_start', message: { usage: { input_tokens: 1 } } },
                ...(publicText
                  ? [
                      {
                        type: 'content_block_start',
                        index: 0,
                        content_block: { type: 'text', text: publicText },
                      },
                    ]
                  : []),
                ...batch.flatMap((item, index) => [
                  {
                    type: 'content_block_start',
                    index: index + 1,
                    content_block: { type: 'tool_use', id: item.id, name: item.name, input: {} },
                  },
                  {
                    type: 'content_block_delta',
                    index: index + 1,
                    delta: { type: 'input_json_delta', partial_json: item.arguments },
                  },
                ]),
                {
                  type: 'message_delta',
                  delta: { stop_reason: batch.length ? 'tool_use' : 'end_turn' },
                },
                { type: 'message_stop' },
              ]
            : [
                {
                  choices: [
                    {
                      index: 0,
                      delta: {
                        content: publicText,
                        tool_calls: batch.map((item, index) => ({
                          index,
                          id: item.id,
                          type: 'function',
                          function: { name: item.name, arguments: item.arguments },
                        })),
                      },
                      finish_reason: batch.length ? 'tool_calls' : 'stop',
                    },
                  ],
                },
                '[DONE]',
              ];
        response.end(
          events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join(''),
        );
      };
      if (options.holdPlanningRequests && planning) {
        return;
      }
      if (
        ((options.longExchange &&
          agent === options.longExchange.agent &&
          count === options.longExchange.holdAt) ||
          options.slow ||
          (options.slowWorker && agent === 'worker') ||
          (options.holdReview && agent === 'reviewer' && !planning)) &&
        !release
      ) {
        release = send;
      } else {
        send();
      }
    });
  });
  cleanup.server = server;
  const connection = async (name: string, protocol: Protocol) => {
    await f.store.dispatch({
      kind: 'connection.save',
      input: { name, baseUrl: `${server.url}/gateway`, defaultModel: '', protocol },
    });
    const id = (await f.store.snapshot()).connections.find((c) => c.name === name)!.id;
    f.setKey(`test-secret-${name}`);
    await f.store.dispatch({ kind: 'connection.key', id });
    return id;
  };
  const worker = await connection('worker', options.flip ? 'responses' : 'chatCompletions');
  const reviewer = await connection(
    'reviewer',
    options.reviewProtocol ?? (options.flip ? 'chatCompletions' : 'responses'),
  );
  await f.store.dispatch({
    kind: 'role.save',
    id: 'bug',
    locale: 'en',
    input: { name: 'Bug', purpose: 'Inspect', instructions: 'REVIEWER_PRIVATE_INSTRUCTION' },
  });
  await f.store.dispatch({
    kind: 'task.save',
    input: taskInput({
      git: options.git,
      requirements: options.requirements ?? 'Change file.txt to fixed.',
      editorContext: options.editorContext,
      worker: { connectionId: worker, model: 'worker-model' },
      reviewer: { connectionId: reviewer, model: 'reviewer-model' },
      maxRounds: options.approve || options.unavailable ? 1 : 3,
    }),
  });
  const task = (await f.store.snapshot()).tasks[0];
  const workspaces = new TaskWorkspaces(
    {
      state: f.workspace,
      folders: () => [repo],
      storageRoot: () => storage,
      trusted: () => true,
      taskExists: async (id) => (await f.store.snapshot()).tasks.some((item) => item.id === id),
    },
    options.workspaceGit
      ? new GitProcess({ ...options.workspaceGit, env: { ...gitEnv, ...options.workspaceGit.env } })
      : git,
  );
  let commands = 0;
  const runner: CommandRunner = {
    run: async (command, directory, signal, output, environment, onProcess) => {
      commands++;
      if (options.realCommands) {
        return new LocalCommands().run(command, directory, signal, output, environment, onProcess);
      }
      if (options.shutdownFailure) {
        throw new CommandShutdownError();
      }
      if (options.unavailable) {
        throw new OperationError('commandNotFound', {
          name: command.name,
          program: 'command' in command ? command.shell.program : command.program,
        });
      }
      if (signal.aborted) {
        throw new Error('Stopped');
      }
      const ok =
        ('command' in command ? command.command : command.program) === 'prepare-test-double' ||
        (await readFile(join(directory, 'file.txt'), 'utf8')) === 'fixed';
      if (options.switchDuringCheck) {
        await git.checked(['switch', '-c', 'check-switched'], directory);
      }
      if (options.mutateCheck) {
        await writeFile(join(directory, 'file.txt'), 'check-modified');
      }
      return {
        id: command.id,
        name: command.name,
        ok,
        exitCode: ok ? 0 : 1,
        output: options.splitCommandOutput
          ? 'test-secret-worker'
          : ok
            ? 'check passed'
            : 'expected fixed',
        ...(options.splitCommandOutput
          ? {
              stdout: 'test-secret-',
              stderr: 'worker',
              durationMs: 1,
              termination: 'exited' as const,
              actualExitCode: ok ? 0 : 1,
            }
          : {}),
      };
    },
  };
  const records = new RunRecords(f.workspace, () => storage);
  const python =
    options.python ??
    (options.bundledTools
      ? new PythonDiscovery()
      : Object.assign(new PythonDiscovery(), {
          // Unrelated execution tests must not depend on installed host interpreters.
          discover: async () => ({ complete: true, interpreters: [] }),
        }));
  const service = new ExecutionService(
    f.store,
    workspaces,
    records,
    runner,
    undefined,
    options.bundledTools ? new BundledTools(resolve('dist/tools')) : undefined,
    python,
  );
  f.ports.assertMutable = (action) => service.assertMutable(action);
  cleanup.service = service;
  await service.ready;
  if (!options.autonomous && !options.readingOnly) {
    await service.request({
      kind: 'config.save',
      config: {
        prepare: [],
        checks: [
          {
            id: 'check',
            name: 'Check artifact',
            program: 'unused-test-double',
            args: [],
            timeoutSeconds: 10,
          },
        ],
      },
    });
  }
  return {
    f,
    repo,
    storage,
    workspaces,
    runner,
    python,
    git,
    gitEnv,
    service,
    records,
    captured,
    commands: () => commands,
    task,
    worker,
    reviewer,
    release: () => release?.(),
    hasRequest: () => Boolean(release),
  };
}

test('task creation and execution prepare a clean repository with Git listings beyond 2 MiB', async (t) => {
  const h = await setup(t, { readingOnly: true, slow: true });
  const blob = (await h.git.checked(['rev-parse', 'HEAD:file.txt'], h.repo)).trim();
  const fileName = (index: number) => `tracked-${String(index).padStart(5, '0')}-${'a'.repeat(70)}`;
  const fileCount = 17000;
  const index = Array.from(
    { length: fileCount },
    (_, i) => `100644 ${blob}\t${fileName(i)}\0`,
  ).join('');
  execFileSync('git', ['update-index', '-z', '--index-info'], {
    cwd: h.repo,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
      ...h.gitEnv,
    },
    input: index,
  });
  await h.git.checked(['commit', '-m', 'large fixture'], h.repo);
  await h.git.checked(['checkout-index', '--all', '--force', '--index'], h.repo);
  for (const args of [
    ['ls-files', '--stage', '-z'],
    ['ls-tree', '-r', '-z', 'HEAD'],
  ]) {
    await assert.rejects(h.git.checked(args, h.repo), { code: 'outputTooLarge' });
  }
  const { repository } = await h.service.request({ kind: 'git.branches' });
  assert.equal(repository?.currentBranch, 'main');
  assert.equal(repository?.dirty, false);

  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.hasRequest() || terminalStatuses.includes(h.records.runs[0].status));
  const run = h.records.runs[0];
  assert.ok(h.hasRequest(), run.error);
  assert.equal(run.git?.phase, 'ready');
  assert.equal(h.captured[0]?.agent, 'reviewer');
  assert.equal(await readFile(join(run.directory!, fileName(fileCount - 1)), 'utf8'), 'baseline');
  await h.service.request({ kind: 'stop', runId: run.id });
  assert.equal(run.status, 'stopped');
});

test('execution writes and runs a build check inside the selected submodule', async (t) => {
  const h = await setup(t, {
    artifactDirectory: 'modules/child',
    autonomous: true,
    realCommands: true,
    readingOnly: true,
  });
  const child = await mkdtemp(join(tmpdir(), 'dualmind-execution-child-'));
  t.after(() => rm(child, { recursive: true, force: true }));
  for (const args of [
    ['init', '--quiet'],
    ['symbolic-ref', 'HEAD', 'refs/heads/main'],
    ['config', 'user.name', 'Fixture'],
    ['config', 'user.email', 'fixture@example.invalid'],
  ]) {
    await h.git.checked(args, child);
  }
  await writeFile(join(child, 'file.txt'), 'baseline');
  await h.git.checked(['add', 'file.txt'], child);
  await h.git.checked(['commit', '-m', 'child fixture'], child);
  await h.git.checked(
    ['-c', 'protocol.file.allow=always', 'submodule', 'add', '--', child, 'modules/child'],
    h.repo,
  );
  await h.git.checked(['commit', '-m', 'register child'], h.repo);
  const { repository } = await h.service.request({ kind: 'git.branches' });
  assert.equal(repository?.dirty, false);
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  const run = h.records.runs[0];
  assert.equal(run.status, 'completed', run.error);
  assert.equal(run.git?.graph?.repositories.length, 2);
  assert.equal(await readFile(join(run.directory!, 'modules/child/file.txt'), 'utf8'), 'fixed');
  assert.equal(await readFile(join(h.repo, 'modules/child/file.txt'), 'utf8'), 'baseline');
  const { artifact } = await h.service.request({ kind: 'git.artifacts', taskId: h.task.id });
  assert.equal(artifact?.accepted, true);
  assert.equal(artifact?.repositories?.[1]?.changes[0]?.path, 'file.txt');
});

test(
  'stopping execution cancels Git during workspace preparation and retains the preparation record',
  { skip: process.platform === 'win32' },
  async (t) => {
    const fake = await mkdtemp(join(tmpdir(), 'dualmind-slow-git-'));
    t.after(() => rm(fake, { recursive: true, force: true }));
    const executable = join(fake, 'sleeping-git');
    const marker = join(fake, 'pid');
    await writeFile(
      executable,
      `#!/bin/sh
case " $* " in
  *" rev-parse HEAD "*)
    if [ ! -e "$DUALMIND_TEST_GIT_PID" ]; then
      printf '%s\\n' "$$" > "$DUALMIND_TEST_GIT_PID"
      exec sleep 30
    fi
    ;;
esac
exec git "$@"
`,
      { mode: 0o700 },
    );
    const h = await setup(t, {
      slow: true,
      workspaceGit: { executable, env: { DUALMIND_TEST_GIT_PID: marker } },
    });
    const sourceHead = await h.git.checked(['rev-parse', 'HEAD'], h.repo);
    await h.service.request({ kind: 'start', taskId: h.task.id });
    const run = h.records.runs[0];
    await waitUntil(() => Boolean(statSync(marker, { throwIfNoEntry: false })?.size));
    const pid = Number((await readFile(marker, 'utf8')).trim());
    assert.ok(pid > 0);
    process.kill(pid, 0);
    const preparation = () =>
      h.f.workspace.get<{ entries: TaskGitWorkspace[] }>(taskGitStorageKey, { entries: [] })
        .entries[0];
    assert.equal(preparation().phase, 'preparing');
    const directory = preparation().directory;

    await h.service.request({ kind: 'stop', runId: run.id });
    assert.equal(run.status, 'stopped');
    assert.equal(run.fault?.code, 'executionStopped');
    assert.equal(run.fault.params?.gitCommand, 'rev-parse');
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(preparation().phase, 'preparing');
    assert.equal(h.captured.length, 0);
    assert.equal(await h.git.checked(['rev-parse', 'HEAD'], h.repo), sourceHead);
    assert.equal(await readFile(join(directory, 'file.txt'), 'utf8'), 'baseline');

    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(h.hasRequest);
    assert.equal(preparation().phase, 'ready');
    assert.equal(h.records.runs[0].directory, directory);
    await h.service.request({ kind: 'stop', runId: h.records.runs[0].id });
  },
);

test('workspace preparation persists safe Git diagnostics and still reads older faults', async (t) => {
  const limit = 512;
  const h = await setup(t, { workspaceGit: { maxBytes: limit } });
  const key = `filter.${'private-filter-'.repeat(50)}.clean`;
  await h.git.checked(['config', key, 'private-config-value'], h.repo);
  await h.service.request({ kind: 'start', taskId: h.task.id });
  const run = h.records.runs[0];
  await waitUntil(() => run.status === 'failed');
  assert.equal(h.captured.length, 0);
  const faultEvent = (await h.records.history(run.id)).find((event) => event.kind === 'error');
  assert.ok(faultEvent);
  assert.equal(faultEvent.taskId, h.task.id);
  assert.equal(faultEvent.runId, run.id);
  assert.equal(faultEvent.fault?.code, 'outputTooLarge');
  assert.deepEqual(faultEvent.fault.params, {
    gitCommand: 'config',
    gitPhase: 'preflight',
    stdoutBytes: Buffer.byteLength(key) + 1,
    stderrBytes: 0,
    limitBytes: limit,
  });
  assert.doesNotMatch(JSON.stringify(faultEvent), /private-filter|private-config-value/);
  assert.ok(!JSON.stringify(faultEvent).includes(h.repo));
  const historicalFault = {
    code: 'outputTooLarge',
    details: 'Git output exceeds the size limit; no partial result was returned.',
  } as const;
  const legacySequence = run.sequence + 1;
  await h.records.event({ ...faultEvent, sequence: legacySequence, fault: historicalFault });
  assert.deepEqual(
    (await h.records.history(run.id)).find((event) => event.sequence === legacySequence)?.fault,
    historicalFault,
  );
});

for (const flip of [false, true]) {
  test(`executes two isolated agents across protocols, fixes failed checks and preserves source (flip=${flip})`, async (t) => {
    const h = await setup(t, { flip });
    const activities: import('../../src/shared/execution').ExecutionActivity[] = [];
    h.service.subscribe((update) => {
      if (update.state.activity) {
        activities.push(update.state.activity);
      }
    });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => terminalStatuses.includes(h.service.snapshot().runs[0].status));
    const run = h.service.snapshot().runs[0];
    assert.equal(run.status, 'completed', run.error);
    assert.equal(run.round, 2);
    assert.equal(h.service.snapshot().activity, undefined);
    assert.ok(
      activities.some(
        (a) => a.agent === 'reviewer' && a.phase === 'planning' && a.stage === 'waiting',
      ),
    );
    for (const stage of ['waiting', 'receiving', 'tool', 'command']) {
      assert.ok(
        activities.some((a) => a.stage === stage),
        stage,
      );
    }
    assert.ok(
      activities.every(
        (a) =>
          a.runId === run.id && a.taskId === h.task.id && Number.isFinite(Date.parse(a.startedAt)),
      ),
    );
    assert.ok(!JSON.stringify(activities).includes('test-secret'));
    assert.ok(!JSON.stringify(activities).includes('PRIVATE_PROTOCOL'));
    const publicMessages = (
      await h.service.request({ kind: 'conversation', taskId: h.task.id, includeProcess: true })
    ).conversation!.messages;
    assert.ok(publicMessages.some((m) => m.kind === 'process' && m.role === 'worker'));
    assert.ok(publicMessages.some((m) => m.kind === 'process' && m.role === 'reviewer'));
    const phases = publicMessages.filter((message) =>
      ['plan', 'submission', 'review'].includes(message.kind),
    );
    assert.deepEqual(
      phases.map((message) => message.kind),
      ['plan', 'submission', 'review', 'plan', 'submission', 'review'],
    );
    assert.ok(phases.every((message) => message.turnId));
    assert.equal(phases[2].turnId, phases[3].turnId);
    assert.notEqual(phases[1].turnId, phases[4].turnId);
    assert.notEqual(phases[2].turnId, phases[5].turnId);
    assert.ok(!JSON.stringify(publicMessages).includes('PRIVATE_PROTOCOL'));
    assert.ok(!JSON.stringify(publicMessages).includes('test-secret'));

    assert.equal(await readFile(join(run.directory!, 'file.txt'), 'utf8'), 'fixed');
    assert.equal(await readFile(join(h.repo, 'file.txt'), 'utf8'), 'baseline');
    const history = await h.records.history(run.id);
    assert.ok(
      history.some(
        (event) =>
          event.kind === 'check' &&
          event.text.includes('FAIL') &&
          event.fault?.code === 'commandFailed',
      ),
    );
    assert.ok(
      history
        .filter((event) => event.fault)
        .every((event) => !JSON.stringify(event.fault).includes('test-secret')),
    );
    assert.ok(history.some((event) => event.kind === 'check' && event.text.includes('PASS')));
    assert.ok(!JSON.stringify(history).includes('PRIVATE_PROTOCOL'));
    assert.ok(!JSON.stringify(history).includes('test-secret'));
    for (const request of h.captured) {
      const text = JSON.stringify(request.body);
      assert.ok(!text.includes('test-secret'));
      if (request.agent === 'worker') {
        assert.ok(!text.includes('REVIEWER_PRIVATE_INSTRUCTION'));
        assert.ok(!text.includes('reviewer_PRIVATE_PROTOCOL'));
      } else {
        assert.ok(!text.includes('worker_PRIVATE_PROTOCOL'));
        assert.ok(!text.includes('"name":"write_file"'));
      }
    }
    const requestCount = h.captured.length;
    await h.service.request({ kind: 'restart', taskId: h.task.id });
    assert.notEqual(h.service.snapshot().runs[0].id, run.id);
    await waitUntil(() => h.captured.length > requestCount);
    assert.equal(h.captured[requestCount].agent, 'reviewer', 'Restart must plan again');
    await h.service.request({ kind: 'stop', runId: h.service.snapshot().runs[0].id });
  });
}
test('Reviewer can finish despite failed host checks when its Pair-style judgment passes', async (t) => {
  const h = await setup(t, { approve: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.service.snapshot().runs[0].status));
  assert.equal(h.service.snapshot().runs[0].status, 'completed');
  assert.equal(h.service.snapshot().runs[0].review?.verdict, 'pass');
  assert.ok(
    (await h.records.history(h.service.snapshot().runs[0].id)).some(
      (event) => event.kind === 'check' && event.fault?.code === 'commandFailed',
    ),
  );
});
test('pauses at operation boundaries, locks inputs, accepts feedback and stops without consuming late output', async (t) => {
  const h = await setup(t, { slow: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  const run = h.service.snapshot().runs[0];
  await waitUntil(h.hasRequest);
  await assert.rejects(h.service.request({ kind: 'start', taskId: h.task.id }), {
    code: 'singleExecution',
  });
  await assert.rejects(
    h.f.store.dispatch({ kind: 'task.save', id: h.task.id, input: taskInput() }),
    { code: 'executionLocked' },
  );
  await assert.rejects(h.f.store.dispatch({ kind: 'connection.key', id: h.worker }), {
    code: 'executionLocked',
  });
  await h.service.request({ kind: 'pause', runId: run.id });
  h.release();
  await waitUntil(() => h.service.snapshot().runs[0].status === 'paused');
  assert.equal(
    await readFile(join(h.service.snapshot().runs[0].directory!, 'file.txt'), 'utf8'),
    'baseline',
  );
  await h.service.request({ kind: 'feedback', runId: run.id, text: 'Human feedback marker' });
  await h.service.request({ kind: 'stop', runId: run.id });
  assert.equal(h.service.snapshot().runs[0].status, 'stopped');
  assert.equal(
    await readFile(join(h.service.snapshot().runs[0].directory!, 'file.txt'), 'utf8'),
    'baseline',
  );
});
test('stored unfinished executions become interrupted without starting commands', async (t) => {
  const h = await setup(t);
  const old: RunSummary = {
    id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    taskId: h.task.id,
    status: 'worker',
    round: 1,
    maxRounds: 5,
    createdAt: '',
    updatedAt: '',
    sequence: 0,
  };
  h.records.runs.push(old);
  await h.records.save();
  await h.records.initialize();
  assert.equal(h.records.runs[0].status, 'interrupted');
  assert.equal(h.captured.length, 0);
});
test('command configuration rejects arbitrary extra argument forms and invalid timeouts', () => {
  for (const timeoutSeconds of [0, 9, 901, NaN]) {
    assert.throws(() =>
      validateConfig({
        prepare: [],
        checks: [{ id: 'id', name: 'Check', program: 'npm', args: ['test'], timeoutSeconds }],
      }),
    );
  }
  assert.throws(() =>
    validateConfig({
      prepare: [],
      checks: [{ id: 'id', name: 'Check', program: 'npm', args: 'test', timeoutSeconds: 10 }],
    }),
  );
});

test('continue delivers paused feedback through Reviewer planning and preserves frozen configuration and roles', async (t) => {
  const h = await setup(t, { slow: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  const id = h.service.snapshot().runs[0].id;
  await waitUntil(h.hasRequest);
  await h.service.request({ kind: 'pause', runId: id });
  h.release();
  await waitUntil(() => h.service.snapshot().runs[0].status === 'paused');
  await h.service.request({ kind: 'feedback', runId: id, text: 'Human-only correction' });
  await h.service.request({ kind: 'config.save', config: { prepare: [], checks: [] } });
  await h.f.store.dispatch({
    kind: 'role.save',
    id: 'bug',
    locale: 'en',
    input: { name: 'Bug', purpose: 'changed', instructions: 'FUTURE_REVIEWER_ONLY' },
  });
  await h.service.request({ kind: 'resume', runId: id });
  await waitUntil(() => h.captured.some((request) => request.agent === 'worker'));
  assert.ok(
    JSON.stringify(h.captured.find((request) => request.agent === 'worker')!.body).includes(
      'Check artifact',
    ),
    'The active run keeps its original additional checks',
  );
  await h.service.request({ kind: 'stop', runId: id });
  assert.ok(
    h.captured
      .filter((request) => request.agent === 'worker')
      .some((request) => JSON.stringify(request.body).includes('Human-only correction')),
  );
  assert.ok(
    h.captured.every((request) => !JSON.stringify(request.body).includes('FUTURE_REVIEWER_ONLY')),
  );
});
test('external artifact changes invalidate review evidence and pause for explicit continuation', async (t) => {
  const h = await setup(t, { holdReview: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(h.hasRequest);
  const run = h.service.snapshot().runs[0];
  await writeFile(join(run.directory!, 'file.txt'), 'external edit');
  h.release();
  await waitUntil(() => h.service.snapshot().runs[0].status === 'paused');
  assert.ok(
    (await h.records.history(run.id)).some((event) => event.fault?.code === 'reviewChanged'),
  );
  await h.service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => h.service.snapshot().runs[0].plan?.version === 2);
  assert.ok(h.service.snapshot().runs[0].plan?.revisionReason);
  await h.service.request({ kind: 'stop', runId: run.id });
});
test('stopping a pending Worker response prevents late tools from mutating the worktree', async (t) => {
  const h = await setup(t, { slowWorker: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(h.hasRequest);
  const run = h.service.snapshot().runs[0];
  await h.service.request({ kind: 'stop', runId: run.id });
  h.release();
  assert.equal(h.service.snapshot().runs[0].status, 'stopped');
  assert.equal(await readFile(join(run.directory!, 'file.txt'), 'utf8'), 'baseline');
});
for (const option of ['badReviewer', 'badCheck'] as const) {
  test(`rejects unauthorized model tool use (${option})`, async (t) => {
    const h = await setup(t, { [option]: true });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => h.service.snapshot().runs[0].status === 'paused');
    const run = h.service.snapshot().runs[0];
    assert.equal(run.status, 'paused');
    assert.equal(run.toolPause?.reason, 'toolBatchRejected');
    assert.notEqual(await readFile(join(run.directory!, 'file.txt'), 'utf8'), 'reviewer-write');
    assert.notEqual(await readFile(join(run.directory!, 'file.txt'), 'utf8'), 'must-not-execute');
    assert.equal(await readFile(join(h.repo, 'file.txt'), 'utf8'), 'baseline');
  });
}

test('checks cannot certify an artifact version that changes during command execution', async (t) => {
  const h = await setup(t, { mutateCheck: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.service.snapshot().runs[0].status === 'paused');
  const run = h.service.snapshot().runs[0];
  assert.equal(h.captured.filter((request) => request.agent === 'reviewer').length, 1);
  assert.ok(
    (await h.records.history(run.id)).some((event) =>
      event.text.includes('Check evidence is invalid'),
    ),
  );
  await h.service.request({ kind: 'stop', runId: run.id });
});

test('direct execution runs checks in source, keeps readonly preview separate and reloads the dirty baseline on restart', async (t) => {
  const h = await setup(t, { git: { mode: 'current' }, fixedInitially: true });
  const original = await h.git.checked(['worktree', 'list', '--porcelain'], h.repo);
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  const first = structuredClone(h.records.runs[0]);
  assert.equal(first.status, 'completed', first.error);
  assert.equal(first.directory, h.repo);
  assert.equal(first.git?.strategy?.mode, 'current');
  await assert.rejects(
    h.f.store.dispatch({
      kind: 'task.save',
      id: h.task.id,
      input: taskInput({ git: { mode: 'managed' } }),
    }),
    { code: 'gitLocked' },
  );
  assert.equal(await readFile(join(h.repo, 'file.txt'), 'utf8'), 'fixed');
  assert.equal(await h.service.directory(first.id), h.repo);
  assert.match(await h.service.preview(first.id), /fixed/);
  assert.equal(await h.git.checked(['worktree', 'list', '--porcelain'], h.repo), original);
  await h.service.request({ kind: 'restart', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  assert.equal(h.records.runs[0].status, 'completed', h.records.runs[0].error);
  assert.equal(h.records.runs[0].git?.startingChanges?.[''][0]?.[0], 'file.txt');
  await h.git.checked(['branch', 'another'], h.repo);
  await h.git.checked(['switch', 'another'], h.repo);
  await assert.rejects(h.service.preview(first.id), { code: 'workspaceChanged' });
  assert.equal(
    (await h.git.checked(['symbolic-ref', '--short', 'HEAD'], h.repo)).trim(),
    'another',
  );
});

test('an externally switched branch rejects late Worker writes', async (t) => {
  const h = await setup(t, { git: { mode: 'current' }, slowWorker: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(h.hasRequest);
  await h.git.checked(['switch', '-c', 'external'], h.repo);
  h.release();
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  assert.equal(h.records.runs[0].status, 'failed');
  assert.equal(await readFile(join(h.repo, 'file.txt'), 'utf8'), 'baseline');
});

test('command boundaries reject a preset that switches away from the frozen execution branch', async (t) => {
  const h = await setup(t, { git: { mode: 'current' }, switchDuringCheck: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  assert.equal(h.records.runs[0].status, 'failed');
  assert.equal(h.records.runs[0].fault?.code, 'workspaceChanged');
  assert.equal(h.captured.filter((request) => request.agent === 'reviewer').length, 1);
  assert.equal(await readFile(join(h.repo, 'file.txt'), 'utf8'), 'bad');
});

for (const flip of [false, true]) {
  test(`autonomous commands execute without user presets (flip=${flip})`, async (t) => {
    const h = await setup(t, { autonomous: true, flip });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
    const run = h.records.runs[0];
    assert.equal(run.status, 'completed', run.error);
    assert.equal(h.captured[0].agent, 'reviewer');
    assert.equal(run.plan?.version, 2);
    assert.equal(run.review?.planVersion, 2);
    assert.ok(h.commands() >= 2);
    const events = await h.records.history(run.id);
    assert.equal(events.filter((e) => e.detail?.type === 'plan').length, 2);
    assert.ok(events.some((e) => e.detail?.type === 'command' && e.detail.command.ok));
    assert.equal(run.submission?.evidence[0].commandIds.length, 1);
    if (flip) {
      assert.ok(
        events.some((e) => e.detail?.type === 'command' && e.detail.command.purpose === 'prepare'),
        'Worker prepared dependencies autonomously',
      );
    }
  });
}
test('reading-only acceptance needs no command executable', async (t) => {
  const h = await setup(t, { readingOnly: true, unavailable: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  assert.equal(h.records.runs[0].status, 'completed', h.records.runs[0].error);
  assert.equal(h.records.runs[0].round, 1);
  assert.equal(h.commands(), 0);
});
test('unknown command citations reject the batch and Reviewer can recover a malformed read ID', async (t) => {
  const h = await setup(t, {
    autonomous: true,
    invalidCommandReference: true,
    reviewerReadsCommandOutput: true,
    approve: true,
  });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));

  const run = h.records.runs[0];
  const events = await h.records.history(run.id);
  assert.equal(run.status, 'completed', run.error);
  assert.ok(
    events.some(
      (event) =>
        event.tool?.tool === 'finish_work' && event.fault?.code === 'commandEvidenceUnknown',
    ),
  );
  assert.ok(
    events.some((event) => event.tool?.tool === 'list_files' && event.tool.status === 'skipped'),
  );
  const commandIds = new Set(
    events.flatMap((event) => (event.detail?.type === 'command' ? [event.detail.command.id] : [])),
  );
  assert.ok(run.submission?.evidence[0].commandIds.length);
  assert.ok(
    run.submission?.evidence.every((item) => item.commandIds.every((id) => commandIds.has(id))),
  );
  const unknownRead = events.find(
    (event) =>
      event.tool?.tool === 'read_command_output' && event.fault?.code === 'commandEvidenceUnknown',
  );
  assert.ok(unknownRead);
  assert.ok(
    (unknownRead.fault?.params?.availableCommandIds as string).includes([...commandIds][0]),
  );
  assert.ok(
    events.some((event) => event.tool?.tool === 'read_command_output' && !event.fault),
    'Reviewer can retry with the exact host-recorded ID',
  );
});
test('command launch failures remain structured evidence and cannot approve execution', async (t) => {
  const h = await setup(t, { autonomous: true, unavailable: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  assert.notEqual(h.records.runs[0].status, 'completed');
  assert.ok(
    h.captured.filter((request) => request.agent === 'reviewer').length > 1,
    'A launch failure is returned to the agents for revision',
  );
  assert.ok(
    (await h.records.history(h.records.runs[0].id)).some(
      (e) => e.detail?.type === 'command' && e.detail.command.fault?.code === 'commandNotFound',
    ),
  );
});
test('unconfirmed command shutdown prevents further execution', async (t) => {
  const h = await setup(t, { autonomous: true, shutdownFailure: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  assert.equal(h.records.runs[0].fault?.code, 'commandShutdown');
  await assert.rejects(h.service.request({ kind: 'start', taskId: h.task.id }), {
    code: 'shutdownUnconfirmed',
  });
  assert.equal(h.commands(), 1);
});

for (const flip of [false, true]) {
  for (const mode of ['managed', 'current', 'branch'] as const) {
    test(`follow-up answers then continues uncommitted artifacts (${mode}, flip=${flip})`, async (t) => {
      const ctx = await setup(t, {
        flip,
        readingOnly: true,
        git: mode === 'branch' ? { mode, branch: 'main' } : { mode },
      });
      await ctx.service.request({ kind: 'start', taskId: ctx.task.id });
      await waitUntil(() => ctx.records.runs[0].status === 'completed');
      const original = structuredClone(ctx.records.runs[0]);
      const calls = ctx.captured.filter((c) => c.agent === 'worker').length;
      const id = randomUUID();
      await ctx.service.request({
        kind: 'message.send',
        taskId: ctx.task.id,
        messageId: id,
        text: 'Explain the result',
      });
      await waitUntil(() => ctx.records.runs[0].status === 'answered');
      assert.equal(ctx.captured.filter((c) => c.agent === 'worker').length, calls);
      assert.equal(ctx.commands(), 0);
      assert.deepEqual(ctx.records.runs.find((r) => r.id === original.id)?.review, original.review);
      assert.equal(ctx.records.runs[0].review, undefined);
      const count = ctx.records.runs.length;
      await ctx.service.request({
        kind: 'message.send',
        taskId: ctx.task.id,
        messageId: id,
        text: 'Explain the result',
      });
      assert.equal(ctx.records.runs.length, count);
      await assert.rejects(
        ctx.service.request({
          kind: 'message.send',
          taskId: ctx.task.id,
          messageId: id,
          text: 'Different content',
        }),
        (e: unknown) => e instanceof OperationError && e.code === 'messageConflict',
      );
      await writeFile(
        join(original.directory!, 'user-added.txt'),
        'Keep this uncommitted user work',
      );
      await ctx.service.request({
        kind: 'message.send',
        taskId: ctx.task.id,
        messageId: randomUUID(),
        text: 'Continue modification',
      });
      await waitUntil(() => ctx.records.runs[0].status === 'completed');
      assert.equal(ctx.records.runs[0].previousRunId, original.id);
      assert.equal(ctx.records.runs[0].directory, original.directory);
      assert.equal(ctx.records.runs[0].branch, original.branch);
      assert.equal(ctx.records.runs[0].round, 1);
      assert.equal(ctx.records.runs[0].plan?.version, 1);
      assert.equal(
        await readFile(join(original.directory!, 'user-added.txt'), 'utf8'),
        'Keep this uncommitted user work',
      );
      const conversation = await ctx.service.request({ kind: 'conversation', taskId: ctx.task.id });
      assert.equal(conversation.conversation?.messages.filter((m) => m.role === 'user').length, 2);
      assert.ok(conversation.conversation?.messages.some((m) => m.kind === 'answer'));
      assert.equal((await ctx.records.pending(ctx.task.id)).length, 0);
    });
  }
}
test('queued questions wait through manual pause and are answered before final acceptance', async (t) => {
  const ctx = await setup(t, { readingOnly: true, slowWorker: true });
  await ctx.service.request({ kind: 'start', taskId: ctx.task.id });
  await waitUntil(ctx.hasRequest);
  const run = ctx.records.runs[0];
  await ctx.service.request({ kind: 'pause', runId: run.id });
  await ctx.service.request({
    kind: 'message.send',
    taskId: ctx.task.id,
    messageId: randomUUID(),
    text: 'Explain the result',
  });
  assert.equal((await ctx.records.pending(ctx.task.id)).length, 1);
  ctx.release();
  await waitUntil(() => run.status === 'paused');
  assert.equal((await ctx.records.pending(ctx.task.id)).length, 1);
  await ctx.service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => run.status === 'completed');
  assert.equal(run.round, 1);
  assert.equal((await ctx.records.pending(ctx.task.id)).length, 0);
  assert.ok((await ctx.records.messages(ctx.task.id)).some((m) => m.kind === 'answer'));
});
test('queued modifications create the next plan and retain the active round budget', async (t) => {
  const ctx = await setup(t, { readingOnly: true, slowWorker: true });
  await ctx.service.request({ kind: 'start', taskId: ctx.task.id });
  await waitUntil(ctx.hasRequest);
  const run = ctx.records.runs[0];
  await ctx.service.request({
    kind: 'message.send',
    taskId: ctx.task.id,
    messageId: randomUUID(),
    text: 'Queued modification',
  });
  ctx.release();
  await waitUntil(() => run.status === 'completed');
  assert.equal(run.plan?.version, 2);
  assert.equal(run.round, 2);
  assert.equal(run.maxRounds, ctx.task.maxRounds);
  assert.equal(ctx.records.runs.length, 1);
});
test('binding changes retain the message and block continuation without switching branches', async (t) => {
  const ctx = await setup(t, { readingOnly: true, git: { mode: 'current' } });
  await ctx.service.request({ kind: 'start', taskId: ctx.task.id });
  await waitUntil(() => ctx.records.runs[0].status === 'completed');
  await ctx.git.checked(['switch', '-c', 'external'], ctx.repo);
  await ctx.service.request({
    kind: 'message.send',
    taskId: ctx.task.id,
    messageId: randomUUID(),
    text: 'Continue modification',
  });
  assert.equal(ctx.records.runs.length, 1);
  assert.equal((await ctx.records.pending(ctx.task.id)).length, 1);
  assert.ok((await ctx.records.pending(ctx.task.id))[0].fault);
  await assert.rejects(ctx.service.request({ kind: 'messages.resume', taskId: ctx.task.id }));
  assert.match(await ctx.git.checked(['branch', '--show-current'], ctx.repo), /external/);
});
test('stop and reload preserve queued messages without replaying them', async (t) => {
  const ctx = await setup(t, { readingOnly: true, slowWorker: true });
  await ctx.service.request({ kind: 'start', taskId: ctx.task.id });
  await waitUntil(ctx.hasRequest);
  const run = ctx.records.runs[0];
  await ctx.service.request({
    kind: 'message.send',
    taskId: ctx.task.id,
    messageId: randomUUID(),
    text: 'Explain the result',
  });
  await ctx.service.request({ kind: 'stop', runId: run.id });
  ctx.release();
  await ctx.records.initialize();
  assert.equal((await ctx.records.pending(ctx.task.id)).length, 1);
  assert.equal(ctx.records.runs.length, 1);
  await ctx.service.request({ kind: 'messages.resume', taskId: ctx.task.id });
  await waitUntil(() => ctx.records.runs[0].status === 'answered');
  assert.equal((await ctx.records.pending(ctx.task.id)).length, 0);
});

for (const flip of [false, true]) {
  test(`continuation verifies new artifacts with fresh real command evidence (flip=${flip})`, async (t) => {
    const ctx = await setup(t, { flip, autonomous: true, realCommands: true });
    await ctx.service.request({ kind: 'start', taskId: ctx.task.id });
    await waitUntil(() => ctx.records.runs[0].status === 'completed');
    const oldRun = ctx.records.runs[0];
    const oldCommands = (await ctx.records.history(oldRun.id)).flatMap((e) =>
      e.detail?.type === 'command' ? [e.detail.command.id] : [],
    );
    await ctx.service.request({
      kind: 'message.send',
      taskId: ctx.task.id,
      messageId: randomUUID(),
      text: 'Continue modification',
    });
    await waitUntil(() => ctx.records.runs[0].status === 'completed');
    const current = ctx.records.runs[0];
    assert.notEqual(current.id, oldRun.id);
    const commands = (await ctx.records.history(current.id)).flatMap((e) =>
      e.detail?.type === 'command' ? [e.detail.command] : [],
    );
    assert.ok(commands.some((command) => command.ok && command.before === command.after));
    assert.ok(
      current.review!.evidence?.some((item) =>
        commands.some((command) => item.includes(command.id)),
      ),
    );
    assert.ok(
      current.review!.evidence?.every((item) => oldCommands.every((id) => !item.includes(id))),
    );
  });
}
test('queued modification cannot increase the current round limit', async (t) => {
  const ctx = await setup(t, { readingOnly: true, approve: true, slowWorker: true });
  await ctx.service.request({ kind: 'start', taskId: ctx.task.id });
  await waitUntil(ctx.hasRequest);
  await ctx.service.request({
    kind: 'message.send',
    taskId: ctx.task.id,
    messageId: randomUUID(),
    text: 'Queued modification',
  });
  ctx.release();
  await waitUntil(() => ctx.records.runs[0].status === 'roundLimit');
  assert.equal(ctx.records.runs[0].maxRounds, 1);
  assert.equal(ctx.records.runs[0].round, 1);
  assert.equal(ctx.records.runs[0].plan?.version, 2);
  assert.equal(ctx.records.runs[0].review, undefined);
});
test('messages arriving during final review are answered before completion and secrets are redacted', async (t) => {
  const ctx = await setup(t, { readingOnly: true, holdReview: true });
  await ctx.service.request({ kind: 'start', taskId: ctx.task.id });
  await waitUntil(ctx.hasRequest);
  const id = randomUUID();
  await Promise.all(
    [1, 2].map(() =>
      ctx.service.request({
        kind: 'message.send',
        taskId: ctx.task.id,
        messageId: id,
        text: 'Explain test-secret-worker',
      }),
    ),
  );
  assert.equal((await ctx.records.pending(ctx.task.id)).length, 1);
  assert.ok(!(await ctx.records.messages(ctx.task.id))[0].text.includes('test-secret-worker'));
  ctx.release();
  await waitUntil(() => ctx.records.runs[0].status === 'completed');
  assert.equal((await ctx.records.pending(ctx.task.id)).length, 0);
  assert.ok((await ctx.records.messages(ctx.task.id)).some((m) => m.kind === 'answer'));
});

test('queued questions are processed one at a time and retain their request groups', async (t) => {
  const ctx = await setup(t, { readingOnly: true, holdReview: true });
  await ctx.service.request({ kind: 'start', taskId: ctx.task.id });
  await waitUntil(ctx.hasRequest);
  const requestIds: string[] = [randomUUID(), randomUUID()];
  await Promise.all(
    requestIds.map((messageId) =>
      ctx.service.request({
        kind: 'message.send',
        taskId: ctx.task.id,
        messageId,
        text: 'Explain the result',
      }),
    ),
  );
  ctx.release();
  await waitUntil(() => ctx.records.runs[0].status === 'completed');

  const answeringRequests = ctx.captured.filter((request) =>
    (request.body.tools as { name?: string; function?: { name: string } }[]).some(
      (tool) => (tool.name || tool.function?.name) === 'submit_answer',
    ),
  );
  const handledIds = answeringRequests.map((request) => {
    const messages = (request.body.messages || request.body.input) as Record<string, unknown>[];
    const handoffs = messages.flatMap((message) => {
      if (message.role !== 'user') {
        return [];
      }
      try {
        const value = JSON.parse(String(message.content)) as {
          handoff?: string;
          messages?: { id: string }[];
        };
        return value.handoff === 'user_messages' ? [value] : [];
      } catch {
        return [];
      }
    });
    const handoff = handoffs[handoffs.length - 1];
    assert.ok(handoff?.messages);
    assert.equal(handoff.messages.length, 1);
    return handoff.messages[0].id;
  });
  assert.deepEqual(handledIds, requestIds);

  const answers = (await ctx.records.messages(ctx.task.id)).filter(
    (message) => message.kind === 'answer',
  );
  assert.deepEqual(
    answers.map((message) => message.userRequestId),
    requestIds,
  );
  assert.ok(
    (await ctx.records.history(ctx.records.runs[0].id)).filter((event) =>
      requestIds.includes(event.userRequestId ?? ''),
    ).length > 0,
  );
});

for (const flip of [false, true]) {
  for (const badArguments of ['once', 'json', 'always'] as const) {
    test(`argument correction is atomic and bounded (${badArguments}, flip=${flip})`, async (t) => {
      const h = await setup(t, { flip, badArguments, readingOnly: true, fixedInitially: true });
      await h.service.request({ kind: 'start', taskId: h.task.id });
      await waitUntil(
        () =>
          terminalStatuses.includes(h.records.runs[0].status) ||
          h.records.runs[0].status === 'paused',
      );
      const run = h.records.runs[0];
      const events = await h.records.history(run.id);
      assert.ok(events.some((event) => event.fault?.code === 'toolArgumentsInvalid'));
      assert.ok(events.some((event) => event.tool?.status === 'skipped'));
      assert.ok(!JSON.stringify(events).includes('must-not-log'));
      assert.equal(h.commands(), 0);
      if (badArguments === 'always') {
        assert.equal(run.fault?.code, 'toolBatchRejected');
        assert.equal(h.captured.filter((call) => call.agent === 'worker').length, 3);
        assert.equal(await readFile(join(run.directory!, 'file.txt'), 'utf8'), 'baseline');
      } else {
        assert.equal(run.status, 'completed');
        assert.equal(await readFile(join(run.directory!, 'file.txt'), 'utf8'), 'fixed');
        const requests = h.captured.filter((call) => call.agent === 'worker');
        const corrected = JSON.stringify(requests[1].body);
        assert.ok(corrected.includes('worker-1-first'));
        assert.ok(corrected.includes('executed'));
        if (badArguments === 'once') {
          assert.ok(corrected.includes('$.command'));
        }
      }
    });
  }
}

test('pure reading needs no language configuration and records only shell metadata', async (t) => {
  const h = await setup(t, { readingOnly: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  assert.equal(h.records.runs[0].status, 'completed');
  assert.ok(h.records.runs[0].environment?.shell.program);
  assert.ok(!('env' in h.records.runs[0].environment!));
});

for (const flip of [false, true]) {
  test(`environment credentials split across streamed deltas are redacted (flip=${flip})`, async (t) => {
    const secret = 'dualmind-stream-token-unique/a+b';
    const previous = process.env.DUALMIND_TEST_TOKEN;
    process.env.DUALMIND_TEST_TOKEN = secret;
    t.after(() => {
      if (previous === undefined) {
        delete process.env.DUALMIND_TEST_TOKEN;
      } else {
        process.env.DUALMIND_TEST_TOKEN = previous;
      }
    });
    const h = await setup(t, { flip, readingOnly: true, streamSecret: secret });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
    assert.equal(h.records.runs[0].status, 'completed');
    const events = await h.records.history(
      h.records.runs[0].id,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
    );
    const text = events
      .filter((e) => e.kind === 'text')
      .map((e) => e.text)
      .join('');
    assert.ok(text.includes('[redacted]'));
    assert.ok(!text.includes(secret));
    assert.ok(!text.includes('dualmind-stream-token'));
    assert.ok(!text.includes('unique/a+b'));
  });
}

for (const flip of [false, true]) {
  test(`waiting activity survives silent output, pauses cleanly and is never persisted (flip=${flip})`, async (t) => {
    const h = await setup(t, { flip, slowWorker: true, readingOnly: true });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => h.hasRequest());
    const waiting = h.service.snapshot().activity!;
    assert.equal(waiting.stage, 'waiting');
    assert.equal(waiting.agent, 'worker');
    assert.ok(waiting.requestId);
    waiting.stage = 'command';
    assert.equal(
      h.service.snapshot().activity!.stage,
      'waiting',
      'snapshot must not expose mutable runtime state',
    );
    assert.equal(
      h.records.snapshot().runs.some((run) => 'activity' in run),
      false,
    );
    const run = h.records.runs[0];
    await h.service.request({ kind: 'pause', runId: run.id });
    assert.equal(run.status, 'pausing');
    h.release();
    await waitUntil(() => run.status === 'paused');
    assert.equal(h.service.snapshot().activity, undefined);
    await h.service.request({ kind: 'resume', runId: run.id });
    await waitUntil(() => terminalStatuses.includes(run.status));
    assert.equal(run.status, 'completed', run.error);
    assert.equal(h.service.snapshot().activity, undefined);
    assert.ok(
      !JSON.stringify(h.f.workspace.values.get('dualMind.execution.v1')).includes('"activity"'),
    );
  });
  test(`stopping a silent request clears activity before any late output (flip=${flip})`, async (t) => {
    const h = await setup(t, { flip, slowWorker: true, readingOnly: true });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => h.hasRequest());
    const run = h.records.runs[0];
    assert.equal(h.service.snapshot().activity!.stage, 'waiting');
    await h.service.request({ kind: 'stop', runId: run.id });
    assert.equal(run.status, 'stopped');
    assert.equal(h.service.snapshot().activity, undefined);
    h.release();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(h.service.snapshot().activity, undefined);
  });
}

for (const flip of [false, true]) {
  for (const failedRole of ['worker', 'reviewer'] as const) {
    test(`durable recovery resumes ${failedRole} without repeating completed writes (flip=${flip})`, async (t) => {
      const failure = { agent: failedRole, at: 2, enabled: true };
      const h = await setup(t, { flip, failure, readingOnly: true });
      await h.service.request({ kind: 'start', taskId: h.task.id });
      await waitUntil(() => h.service.snapshot().runs[0].status === 'failed');
      await h.service.shutdown();
      const failed = h.service.snapshot().runs[0];
      assert.equal(failed.recovery?.agent, failedRole);
      assert.equal(failed.recovery?.available, true);
      const saved = await h.records.recovery(failed.id).load();
      assert.ok(
        saved?.operations.some((op) => op.name === 'write_file' && op.status === 'succeeded'),
      );
      const journal = await readFile(join(h.storage, 'recovery', `${failed.id}.journal`), 'utf8');
      assert.ok(!journal.includes('PRIVATE_PROTOCOL'));
      assert.ok(!journal.includes('test-secret'));
      const records = new RunRecords(h.f.workspace, () => h.storage);
      const service = new ExecutionService(
        h.f.store,
        h.workspaces,
        records,
        h.runner,
        new Inference(),
        undefined,
        h.python,
      );
      t.after(() => service.shutdown());
      await service.ready;
      failure.enabled = false;
      const recoveryStates: RunSummary[] = [];
      service.subscribe(({ state }) => {
        if (state.runs[0].status === 'recovering') {
          recoveryStates.push(structuredClone(state.runs[0]));
        }
      });
      const count = h.captured.length;
      const results = await Promise.allSettled([
        service.request({ kind: 'resume', runId: failed.id }),
        service.request({ kind: 'resume', runId: failed.id }),
      ]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      await waitUntil(() => terminalStatuses.includes(service.snapshot().runs[0].status));
      await service.shutdown();
      const run = service.snapshot().runs[0];
      assert.equal(run.status, 'completed', run.error);
      assert.equal(run.id, failed.id);
      assert.equal(run.round, 1);
      assert.equal(run.directory, failed.directory);
      assert.equal(h.captured[count].agent, failedRole);
      assert.ok(JSON.stringify(h.captured[count].body).includes('execution_recovery'));
      const restored = await records.recovery(run.id).load();
      assert.equal(
        restored!.operations.filter((op) => op.name === 'write_file' && op.status === 'succeeded')
          .length,
        1,
      );
      assert.equal(run.recovery?.attempts, 1);
      assert.deepEqual(
        [...new Set(recoveryStates.map((state) => state.recovery?.step).filter(Boolean))],
        ['processes', 'workspace', 'environment', 'artifacts'],
      );
      assert.ok(recoveryStates.every((state) => state.recovery?.agent === failedRole));
    });
  }
}
test('authentication failure while planning can continue with the current endpoint key and protocol', async (t) => {
  const failure = { agent: 'reviewer' as const, at: 1, enabled: true };
  const h = await setup(t, { failure, readingOnly: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.service.snapshot().runs[0].status === 'failed');
  const run = h.service.snapshot().runs[0];
  assert.equal(run.recovery?.phase, 'planning');
  assert.equal(h.captured.length, 1, 'authentication must not retry automatically');
  const c = (await h.f.store.snapshot()).connections.find((c) => c.id === h.reviewer)!;
  h.f.setKey('replacement-key');
  await h.f.store.dispatch({ kind: 'connection.key', id: c.id });
  await h.f.store.dispatch({
    kind: 'connection.save',
    id: c.id,
    input: {
      name: c.name,
      baseUrl: c.baseUrl,
      defaultModel: c.defaultModel,
      protocol: 'chatCompletions',
    },
  });
  failure.enabled = false;
  await h.service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => terminalStatuses.includes(h.service.snapshot().runs[0].status));
  assert.equal(h.service.snapshot().runs[0].status, 'completed');
  assert.equal(h.service.snapshot().runs[0].models?.reviewer.protocol, 'chatCompletions');
  const journal = await readFile(join(h.storage, 'recovery', `${run.id}.journal`), 'utf8');
  assert.ok(!journal.includes('replacement-key'));
});

test('messages sent during a failure wait for explicit recovery and return to the interrupted Worker', async (t) => {
  const failure = { agent: 'worker' as const, at: 2, enabled: true };
  const h = await setup(t, { failure, readingOnly: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.service.snapshot().runs[0].status === 'failed');
  const run = h.service.snapshot().runs[0];
  const count = h.captured.length;
  const messageId = randomUUID();
  await h.service.request({
    kind: 'message.send',
    taskId: h.task.id,
    messageId,
    text: 'Explain the current result before continuing',
  });
  assert.equal(h.records.runs.length, 1);
  assert.equal(h.captured.length, count);
  assert.equal(
    (await h.records.messages(h.task.id)).find((m) => m.id === messageId)?.status,
    'pending',
  );
  failure.enabled = false;
  await h.service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => terminalStatuses.includes(h.service.snapshot().runs[0].status));
  assert.equal(h.service.snapshot().runs[0].status, 'completed');
  assert.equal(h.captured[count].agent, 'reviewer');
  assert.equal(h.captured[count + 1].agent, 'worker');
  assert.equal(h.service.snapshot().runs[0].round, 1);
  assert.equal((await h.records.messages(h.task.id)).filter((m) => m.kind === 'answer').length, 1);
});
test('recovering interrupted answers handles the saved user messages exactly once', async (t) => {
  const failure = {
    agent: 'reviewer' as const,
    phase: 'answering' as const,
    at: 3,
    enabled: false,
  };
  const editorContext: EditorContext = {
    source: 'project',
    path: 'file.txt',
    startLine: 1,
    endLine: 1,
    dirty: true,
    text: 'initial editor snapshot',
  };
  const h = await setup(t, { failure, readingOnly: true, editorContext });
  assert.equal(h.captured.length, 0);
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.service.snapshot().runs[0].status === 'completed');
  assert.match(JSON.stringify(h.captured[0].body), /initial editor snapshot/);
  assert.match(
    JSON.stringify(h.captured.find((request) => request.agent === 'worker')?.body),
    /initial editor snapshot/,
  );
  const initial = await h.records.conversation(h.task.id);
  assert.deepEqual(
    initial.requests?.find((request) => request.id.startsWith('initial:'))?.editorContext,
    editorContext,
  );
  failure.enabled = true;
  const messageId = randomUUID();
  const message = {
    kind: 'message.send' as const,
    taskId: h.task.id,
    messageId,
    text: 'Explain the result',
    editorContext: { ...editorContext, text: 'original queued snapshot test-secret-reviewer' },
  };
  await h.service.request(message);
  await waitUntil(() => h.service.snapshot().runs[0].status === 'failed');
  const failed = h.service.snapshot().runs[0];
  assert.equal(failed.recovery?.phase, 'answering');
  await h.service.request(message);
  await assert.rejects(h.service.request({ ...message, editorContext }), {
    code: 'messageConflict',
  });
  await writeFile(join(h.repo, 'file.txt'), 'changed editor content after attachment');
  const requestOffset = h.captured.length;
  failure.enabled = false;
  await h.service.request({ kind: 'resume', runId: failed.id });
  await waitUntil(() => terminalStatuses.includes(h.service.snapshot().runs[0].status));
  assert.equal(h.service.snapshot().runs[0].status, 'answered');
  assert.equal(h.service.snapshot().runs[0].id, failed.id);
  const messages = await h.records.messages(h.task.id);
  assert.equal(messages.find((m) => m.id === messageId)?.status, 'handled');
  assert.equal(
    messages.find((m) => m.id === messageId)?.editorContext?.text,
    'original queued snapshot [redacted]',
  );
  assert.equal(messages.filter((m) => m.kind === 'answer').length, 1);
  const recovered = JSON.stringify(h.captured[requestOffset].body);
  assert.match(recovered, /original queued snapshot \[redacted\]/);
  assert.doesNotMatch(recovered, /test-secret-reviewer|changed editor content after attachment/);
});
test('artifact changes while failed require a new Reviewer plan and fresh Worker artifacts', async (t) => {
  const failure = { agent: 'reviewer' as const, at: 2, enabled: true };
  const h = await setup(t, { failure, readingOnly: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.service.snapshot().runs[0].status === 'failed');
  const run = h.service.snapshot().runs[0];
  const count = h.captured.length;
  await writeFile(join(run.directory!, 'file.txt'), 'external change during failure');
  failure.enabled = false;
  await h.service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => terminalStatuses.includes(h.service.snapshot().runs[0].status));
  const result = h.service.snapshot().runs[0];
  assert.equal(result.status, 'completed', result.error);
  assert.equal(result.plan?.version, 2);
  assert.equal(result.round, 2);
  assert.equal(h.captured[count].agent, 'reviewer');
  assert.equal(await readFile(join(run.directory!, 'file.txt'), 'utf8'), 'fixed');
});
test('uncertain command process blocks recovery and prevents new work from starting', async (t) => {
  const failure = { agent: 'worker' as const, at: 2, enabled: true };
  const h = await setup(t, { failure, readingOnly: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.service.snapshot().runs[0].status === 'failed');
  await h.service.shutdown();
  const run = h.service.snapshot().runs[0];
  const store = h.records.recovery(run.id);
  await store.load();
  await store.operation({
    id: randomUUID(),
    generation: 1,
    kind: 'command',
    phase: 'worker',
    agent: 'worker',
    name: 'unknown process',
    status: 'started',
    time: '',
  });
  const records = new RunRecords(h.f.workspace, () => h.storage);
  const service = new ExecutionService(
    h.f.store,
    h.workspaces,
    records,
    h.runner,
    undefined,
    undefined,
    h.python,
  );
  t.after(() => service.shutdown());
  await service.ready;
  const count = h.captured.length;
  await service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => service.snapshot().runs[0].status === 'failed');
  assert.equal(service.snapshot().runs[0].fault?.code, 'recoveryProcessUnknown');
  assert.equal(h.captured.length, count);
  await assert.rejects(service.deleteTask(h.task.id), { code: 'shutdownUnconfirmed' });
  await assert.rejects(service.request({ kind: 'restart', taskId: h.task.id }), {
    code: 'shutdownUnconfirmed',
  });
  await service.shutdown();
});
for (const protocol of ['chatCompletions', 'responses', 'anthropic'] as const) {
  test(`a tool-only review can finish the task (${protocol})`, async (t) => {
    const h = await setup(t, {
      readingOnly: true,
      reviewProtocol: protocol,
      reviewReplies: ['tool-only'],
    });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    const run = h.records.runs[0];
    await waitUntil(() => terminalStatuses.includes(run.status));
    assert.equal(run.status, 'completed', run.error);
    assert.equal(run.review?.nextStep?.action, 'finish');
    assert.equal(run.review?.completionMarker, undefined);
    assert.ok((await h.workspaces.artifacts.inspect(h.task.id)).accepted);
    const review = h.captured.filter((request) => hasReviewTool(request.body));
    assert.equal(review.length, 1);
    assert.doesNotMatch(JSON.stringify(review[0]), /TASK_COMPLETE/);
  });
}

function hasReviewTool(body: Record<string, unknown>) {
  return (body.tools as { name?: string; function?: { name: string } }[]).some(
    (tool) => (tool.name || tool.function?.name) === 'submit_review',
  );
}

test('acceptance hands off a requested master merge for user confirmation', async (t) => {
  const h = await setup(t, {
    fixedInitially: true,
    reviewReplies: ['handoff'],
    requirements: 'Change file.txt to fixed, then merge into master.',
  });
  await h.git.checked(['branch', '-m', 'master'], h.repo);
  const targetHead = (await h.git.checked(['rev-parse', 'HEAD'], h.repo)).trim();
  await h.service.request({ kind: 'start', taskId: h.task.id });
  const run = h.records.runs[0];
  await waitUntil(() => terminalStatuses.includes(run.status));
  assert.equal(run.status, 'completed', run.error);
  assert.equal(run.round, 1);
  assert.equal(run.review?.nextStep?.action, 'finish');
  assert.match(run.review?.nextStep?.instructions ?? '', /merge into master/);
  assert.equal(run.review?.nextPlan, undefined);
  const requests = h.captured.length;
  assert.equal(h.captured.filter((request) => request.agent === 'worker').length, 2);
  const planning = h.captured.find((request) => request.agent === 'reviewer')!;
  assert.match(JSON.stringify(planning.body), /Plan work that Worker can execute/);
  const review = h.captured.find((request) => hasReviewTool(request.body))!;
  assert.match(JSON.stringify(review.body.tools), /manual commit or merge/);
  assert.match(JSON.stringify(review.body), /nextStep\.instructions/);

  const preview = await h.workspaces.artifacts.inspect(h.task.id);
  assert.equal(preview.acceptedRunId, run.id);
  assert.equal(preview.accepted, true);
  assert.match(preview.changes, /file\.txt/);
  assert.equal(await readFile(join(h.repo, 'file.txt'), 'utf8'), 'baseline');
  const { artifact: committed } = await h.service.request({
    kind: 'git.commit',
    taskId: h.task.id,
    operationId: randomUUID(),
    token: preview.token,
    message: 'Save accepted changes',
  });
  assert.equal(committed?.accepted, true);
  assert.equal(await readFile(join(h.repo, 'file.txt'), 'utf8'), 'baseline');
  const { artifact: merged } = await h.service.request({
    kind: 'git.merge',
    taskId: h.task.id,
    operationId: randomUUID(),
    token: committed!.token,
    targetBranch: 'master',
    expectedTargetHead: targetHead,
  });
  assert.equal(merged?.merge?.state, 'integrated');
  assert.equal(await readFile(join(h.repo, 'file.txt'), 'utf8'), 'fixed');

  await writeFile(join(run.directory!, 'file.txt'), 'changed after review');
  const changed = await h.workspaces.artifacts.inspect(h.task.id);
  assert.equal(changed.accepted, false);
  const { artifact: unreviewed } = await h.service.request({
    kind: 'git.commit',
    taskId: h.task.id,
    operationId: randomUUID(),
    token: changed.token,
    message: 'Save unreviewed changes',
  });
  assert.equal(unreviewed?.accepted, false);
  await assert.rejects(
    h.service.request({
      kind: 'git.merge',
      taskId: h.task.id,
      operationId: randomUUID(),
      token: unreviewed!.token,
      targetBranch: 'master',
    }),
    { code: 'artifactNotAccepted' },
  );
  assert.equal(h.captured.length, requests);
  assert.equal(await readFile(join(h.repo, 'file.txt'), 'utf8'), 'fixed');
});

test('Worker can submit the same work after one missing finish_work call', async (t) => {
  const h = await setup(t, {
    autonomous: true,
    fixedInitially: true,
    reviewReplies: ['tool-only'],
    workerCompletionReplies: ['text'],
  });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  const run = h.records.runs[0];
  await waitUntil(() => terminalStatuses.includes(run.status));
  assert.equal(run.status, 'completed', run.error);
  const worker = h.captured.filter((request) => request.agent === 'worker');
  assert.equal(worker.length, 4);
  assert.match(JSON.stringify(worker.at(-1)?.body), /Your response did not call finish_work/);
  const history = await h.records.history(run.id);
  assert.equal(history.filter((event) => event.fault?.code === 'completionMissing').length, 1);
  assert.equal(history.filter((event) => event.tool?.tool === 'write_file').length, 1);
  assert.equal(h.commands(), 1);
  assert.equal(run.submission?.evidence[0].commandIds.length, 1);
  assert.equal((await h.workspaces.artifacts.inspect(h.task.id)).accepted, true);
});

test('Worker finish_work correction survives reload and pauses after a second omission', async (t) => {
  const failure = { agent: 'worker' as const, at: 4, enabled: true };
  const h = await setup(t, {
    autonomous: true,
    fixedInitially: true,
    failure,
    reviewReplies: ['tool-only'],
    workerCompletionReplies: ['text', 'read', 'text', 'text'],
  });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  const run = h.records.runs[0];
  await waitUntil(() => run.status === 'failed');
  const key = '1:1:worker:';
  const saved = await h.records.recovery(run.id).load();
  assert.equal(saved?.state.budgets[key].workerCompletionMisses, 1);
  await h.service.shutdown();

  const records = new RunRecords(h.f.workspace, () => h.storage);
  const service = new ExecutionService(
    h.f.store,
    h.workspaces,
    records,
    h.runner,
    undefined,
    undefined,
    h.python,
  );
  t.after(() => service.shutdown());
  await service.ready;
  failure.enabled = false;
  await service.request({ kind: 'resume', runId: run.id });
  const resumed = records.runs[0];
  await waitUntil(() => resumed.status === 'paused');
  assert.equal(resumed.fault?.code, 'workerCompletionExhausted');
  assert.equal(resumed.toolPause?.tool, 'finish_work');
  assert.equal(resumed.toolPause?.count, 2);
  assert.equal(resumed.recovery?.available, true);
  assert.equal(resumed.recovery?.phase, 'worker');
  assert.equal(
    (await records.recovery(run.id).load())?.state.budgets[key].workerCompletionMisses,
    2,
  );
  assert.equal((await h.workspaces.artifacts.inspect(h.task.id)).accepted, false);

  await service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => terminalStatuses.includes(resumed.status));
  assert.equal(resumed.status, 'completed', resumed.error);
  assert.equal(resumed.round, 1);
  assert.equal(resumed.submission?.evidence[0].commandIds.length, 1);
  const history = await records.history(run.id);
  assert.equal(history.filter((event) => event.fault?.code === 'completionMissing').length, 3);
  assert.equal(history.filter((event) => event.tool?.tool === 'write_file').length, 1);
  assert.equal(history.filter((event) => event.tool?.tool === 'read_file').length, 1);
  assert.equal(h.commands(), 1);
  assert.equal(
    (await records.recovery(run.id).load())?.state.budgets[key].workerCompletionMisses,
    0,
  );
});

for (const legacy of [false, true]) {
  test(`review failure cap survives read-only calls and explicit resume (legacy=${legacy})`, async (t) => {
    const h = await setup(t, {
      readingOnly: true,
      reviewReplies: ['text-marker', 'read', 'bad-arguments', 'low-confidence', 'tool-only'],
    });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    const run = h.records.runs[0];
    await waitUntil(() => run.status === 'paused');
    assert.equal(run.fault?.code, 'reviewCorrectionExhausted');
    assert.equal(run.toolPause?.count, 2);
    assert.equal(h.captured.filter((request) => hasReviewTool(request.body)).length, 3);
    const key = run.toolPause!.budgetKey;
    const history = await h.records.history(run.id);
    assert.ok(history.some((event) => event.fault?.code === 'completionMissing'));
    assert.ok(history.some((event) => event.tool?.tool === 'read_file' && !event.fault));
    assert.ok(history.some((event) => event.fault?.code === 'toolArgumentsInvalid'));
    assert.ok(!(await h.workspaces.artifacts.inspect(h.task.id)).accepted);
    const saved = await h.records.recovery(run.id).load();
    assert.equal(saved!.state.budgets[key].reviewCorrections, 2);
    assert.equal(saved!.state.budgets[key].corrections, 0);
    const submission = run.submission;
    let service = h.service;
    let records = h.records;
    if (legacy) {
      await service.shutdown();
      records = new RunRecords(h.f.workspace, () => h.storage);
      const journal = records.recovery(run.id);
      const old = (await journal.load())!.state;
      old.budgets[key].corrections = 2;
      old.corrections = 2;
      delete old.budgets[key].reviewCorrections;
      await journal.state(old);
      service = new ExecutionService(
        h.f.store,
        h.workspaces,
        records,
        h.runner,
        undefined,
        undefined,
        h.python,
      );
      t.after(() => service.shutdown());
      await service.ready;
    }
    const workers = h.captured.filter((request) => request.agent === 'worker').length;
    await service.request({ kind: 'resume', runId: run.id });
    await waitUntil(() => records.runs[0].status === 'completed');
    const resumed = records.runs[0];
    assert.equal(resumed.id, run.id);
    assert.deepEqual(resumed.submission, submission);
    assert.equal(h.captured.filter((request) => request.agent === 'worker').length, workers);
    const continued = await records.recovery(resumed.id).load();
    assert.equal(continued!.state.budgets[key].reviewCorrections, 0);
    assert.equal(continued!.state.budgets[key].calls, 4);
  });
}

test('a saved semantic review rejection contributes to the cap after an interruption', async (t) => {
  const failure = { agent: 'reviewer' as const, phase: 'reviewer' as const, at: 3, enabled: true };
  const h = await setup(t, {
    readingOnly: true,
    failure,
    reviewReplies: ['low-confidence', 'continue-without-plan'],
  });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  const run = h.records.runs[0];
  await waitUntil(() => run.status === 'failed');
  await h.service.shutdown();
  const records = new RunRecords(h.f.workspace, () => h.storage);
  const service = new ExecutionService(
    h.f.store,
    h.workspaces,
    records,
    h.runner,
    undefined,
    undefined,
    h.python,
  );
  t.after(() => service.shutdown());
  await service.ready;
  failure.enabled = false;
  const requests = h.captured.length;
  await service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => records.runs[0].status === 'paused');
  const paused = records.runs[0];
  assert.equal(paused.fault?.code, 'reviewCorrectionExhausted');
  assert.equal(h.captured.length, requests + 1);
  assert.equal(
    (await records.recovery(run.id).load())!.state.budgets[paused.toolPause!.budgetKey]
      .reviewCorrections,
    2,
  );
  const faults = (await records.history(run.id))
    .filter((event) => event.tool?.tool === 'submit_review')
    .map((event) => event.fault?.code);
  assert.deepEqual(faults, ['reviewFinishInvalid', 'reviewIncomplete']);
  assert.ok(!(await h.workspaces.artifacts.inspect(h.task.id)).accepted);
});

test('feedback on a paused review requires a new plan before acceptance', async (t) => {
  const h = await setup(t, {
    readingOnly: true,
    holdReview: true,
    reviewReplies: ['tool-only', 'tool-only'],
  });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(h.hasRequest);
  const run = h.records.runs[0];
  await h.service.request({ kind: 'pause', runId: run.id });
  h.release();
  await waitUntil(() => run.status === 'paused');
  await h.service.request({ kind: 'feedback', runId: run.id, text: 'Verify another condition.' });
  await h.service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => run.fault?.code === 'reviewCorrectionExhausted' && run.status === 'paused');
  const errors = (await h.records.history(run.id)).filter(
    (event) => event.fault?.code === 'feedbackPending',
  );
  assert.equal(errors.length, 2);
  assert.ok(!(await h.workspaces.artifacts.inspect(h.task.id)).accepted);
});

test('an edit at artifact acceptance requires a fresh structured review', async (t) => {
  const h = await setup(t, { readingOnly: true, reviewReplies: ['tool-only', 'tool-only'] });
  const accept = h.workspaces.artifacts.accept.bind(h.workspaces.artifacts);
  let edits = 0;
  h.workspaces.artifacts.accept = async (taskId, runId, revision) => {
    if (edits++ === 0) {
      await writeFile(join(h.records.runs[0].directory!, 'file.txt'), 'new revision');
    }
    return accept(taskId, runId, revision);
  };
  await h.service.request({ kind: 'start', taskId: h.task.id });
  const run = h.records.runs[0];
  await waitUntil(() => run.status === 'paused');
  assert.ok(!(await h.workspaces.artifacts.inspect(h.task.id)).accepted);
  assert.equal(run.review, undefined);
  assert.ok(
    (await h.records.history(run.id)).some((event) => event.fault?.code === 'reviewChanged'),
  );
  await h.service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => run.status === 'completed');
  assert.equal(h.captured.filter((request) => hasReviewTool(request.body)).length, 2);
  assert.ok((await h.workspaces.artifacts.inspect(h.task.id)).accepted);
});

test('correction pause survives storage and explicit resume keeps total call budgets', async (t) => {
  const h = await setup(t, { badArguments: 'always', readingOnly: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.service.snapshot().runs[0].status === 'paused');
  const run = h.service.snapshot().runs[0];
  assert.equal(run.fault?.code, 'toolBatchRejected');
  assert.equal(run.recovery?.available, true);
  const saved = await h.records.recovery(run.id).load();
  const key = run.toolPause!.budgetKey;
  assert.equal(saved!.state.budgets[key].corrections, 3);
  assert.equal(saved!.state.budgets[key].calls, 6);
  await h.service.request({ kind: 'resume', runId: run.id });
  await waitUntil(
    () =>
      h.captured.filter((call) => call.agent === 'worker').length >= 6 &&
      h.records.runs[0].status === 'paused',
  );
  const next = await h.records.recovery(run.id).load();
  assert.equal(next!.state.budgets[key].turn, 6);
  assert.equal(next!.state.budgets[key].calls, 12);
});

test('stop during recovery initialization waits for cleanup and cannot launch a model afterwards', async (t) => {
  const failure = { agent: 'worker' as const, at: 2, enabled: true };
  const h = await setup(t, { failure, readingOnly: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.service.snapshot().runs[0].status === 'failed');
  const run = h.service.snapshot().runs[0];
  const count = h.captured.length;
  const save = h.records.save.bind(h.records);
  let entered = false;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.records.save = async () => {
    if (!entered && h.records.runs[0].status === 'recovering') {
      entered = true;
      await pending;
    }
    await save();
  };
  const resuming = h.service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => entered);
  const stopping = h.service.request({ kind: 'stop', runId: run.id });
  release();
  await resuming;
  await stopping;
  assert.equal(h.service.snapshot().runs[0].status, 'stopped');
  assert.equal(h.captured.length, count);
  assert.equal(h.service.snapshot().activity, undefined);
});

test('a failed recovery preflight remains retryable after missing credentials are repaired', async (t) => {
  const failure = { agent: 'worker' as const, at: 2, enabled: true };
  const h = await setup(t, { failure, readingOnly: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.service.snapshot().runs[0].status === 'failed');
  const run = h.service.snapshot().runs[0];
  const secrets = [...h.f.secrets];
  h.f.secrets.clear();
  await assert.rejects(h.service.request({ kind: 'resume', runId: run.id }), { code: 'required' });
  assert.equal(h.service.snapshot().runs[0].recovery?.available, true);
  assert.equal(h.service.snapshot().runs[0].recovery?.agent, 'worker');
  assert.equal(h.service.snapshot().runs[0].recovery?.phase, 'worker');
  for (const [key, value] of secrets) {
    h.f.secrets.set(key, value);
  }
  failure.enabled = false;
  await h.service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => terminalStatuses.includes(h.service.snapshot().runs[0].status));
  assert.equal(h.service.snapshot().runs[0].status, 'completed');
});

for (const flip of [false, true]) {
  test(`context overflow summarizes and resumes the same request without replaying tools (flip=${flip})`, async (t) => {
    const h = await setup(t, {
      flip,
      readingOnly: true,
      contextOverflow: { once: true, large: true },
    });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => terminalStatuses.includes(h.records.runs[0]?.status));
    const run = h.records.runs[0];
    assert.equal(run.status, 'completed', run.error);
    assert.ok((run.context?.worker?.summaries ?? 0) > 0);
    const saved = await h.records.recovery(run.id).load();
    assert.ok(saved?.state.contexts?.worker);
    assert.equal(
      saved?.operations.filter(
        (op) => op.kind === 'tool' && op.name === 'write_file' && op.status === 'succeeded',
      ).length,
      1,
    );
    assert.equal(
      saved?.state.budgets['1:1:worker:']?.turn,
      2,
      'summary/rejected requests do not spend business tool turns',
    );
    assert.equal(await readFile(join(run.directory!, 'file.txt'), 'utf8'), 'fixed');
    const summary = await h.records.recovery(run.id).context(saved!.state.contexts!.worker!.id);
    assert.ok(!JSON.stringify(summary).includes('PRIVATE_PROTOCOL'));
    assert.equal((await h.workspaces.artifacts.inspect(h.task.id)).accepted, true);
  });
}

test('failed summary remains recoverable and a later continuation keeps the same accepted file work', async (t) => {
  const options = { once: true, summaryFailure: true, large: true };
  const h = await setup(t, { readingOnly: true, contextOverflow: options });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0]?.status));
  const failed = h.records.runs[0];
  assert.equal(failed.status, 'failed');
  assert.equal(failed.recovery?.available, true);
  assert.equal(await readFile(join(failed.directory!, 'file.txt'), 'utf8'), 'fixed');
  options.summaryFailure = false;
  options.large = false;
  await h.service.request({ kind: 'resume', runId: failed.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0]?.status));
  assert.equal(h.records.runs[0].id, failed.id);
  assert.equal(h.records.runs[0].status, 'completed', h.records.runs[0].error);
  const saved = await h.records.recovery(failed.id).load();
  assert.equal(
    saved?.operations.filter(
      (op) => op.kind === 'tool' && op.name === 'write_file' && op.status === 'succeeded',
    ).length,
    1,
  );
});

test('host reload restores a persisted role summary and does not replay earlier file writes', async (t) => {
  const failure = { agent: 'worker' as const, at: 3, enabled: true };
  const h = await setup(t, {
    autonomous: true,
    realCommands: true,
    readingOnly: true,
    failure,
    contextOverflow: { once: true, large: true },
  });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.records.runs[0]?.status === 'failed');
  const run = h.records.runs[0];
  const checkpoint = (await h.records.recovery(run.id).load())?.state.contexts?.worker;
  assert.ok(checkpoint);
  await h.service.shutdown();
  const records = new RunRecords(h.f.workspace, () => h.storage);
  const service = new ExecutionService(
    h.f.store,
    h.workspaces,
    records,
    h.runner,
    undefined,
    undefined,
    h.python,
  );
  t.after(() => service.shutdown());
  await service.ready;
  failure.enabled = false;
  const requests = h.captured.length;
  await service.request({ kind: 'resume', runId: run.id });
  await waitUntil(() => terminalStatuses.includes(records.runs[0].status));
  assert.equal(records.runs[0].status, 'completed', records.runs[0].error);
  assert.ok(JSON.stringify(h.captured[requests].body).includes('DualMind public context summary'));
  const state = await records.recovery(run.id).load();
  assert.equal(
    state?.operations.filter(
      (op) => op.kind === 'tool' && op.name === 'write_file' && op.status === 'succeeded',
    ).length,
    1,
  );
  assert.ok(!JSON.stringify(state).includes('PRIVATE_PROTOCOL'));
});

test('typed artifact actions preserve old delete semantics and restore a deleted task snapshot', async (t) => {
  const h = await setup(t, { readingOnly: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  const preview = await h.service.request({ kind: 'git.artifacts', taskId: h.task.id });
  assert.equal(preview.artifact?.accepted, true);
  const cleanupId = randomUUID();
  await h.service.deleteTask(h.task.id, { operationId: cleanupId, token: preview.artifact!.token });
  assert.equal((await h.f.store.snapshot()).tasks.length, 0);
  const saved = (await h.service.request({ kind: 'git.saved' })).savedArtifacts!;
  assert.equal(saved.length, 1);
  const id = randomUUID();
  const restore = {
    kind: 'git.restore' as const,
    snapshotId: saved[0].id,
    operationId: id,
    input: taskInput({
      name: 'Restored',
      roleId: h.task.role.id,
      worker: h.task.worker,
      reviewer: h.task.reviewer,
    }),
  };
  const result = await h.service.request(restore);
  assert.equal(result.createdTaskId, id);
  await h.service.request(restore);
  assert.equal((await h.f.store.snapshot()).tasks.length, 1);
  const workspace = await h.workspaces.binding(id);
  assert.equal(await readFile(join(workspace.directory, 'file.txt'), 'utf8'), 'fixed');
  await h.service.deleteTask(id);
  assert.equal(
    await readFile(join(workspace.directory, 'file.txt'), 'utf8'),
    'fixed',
    'old delete leaves the worktree',
  );
});

test('an idle Git operation gate allows creation of a new saved task', async (t) => {
  const h = await setup(t, { readingOnly: true });
  const id = await h.f.store.dispatch({
    kind: 'task.save',
    input: taskInput({ name: 'Another task' }),
  });
  assert.ok(id);
  assert.equal((await h.f.store.snapshot()).tasks.length, 2);
});

test('cleaned tasks remain readable but reject new execution, messages and edits before changing history', async (t) => {
  const h = await setup(t, { readingOnly: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  const preview = (await h.service.request({ kind: 'git.artifacts', taskId: h.task.id })).artifact!;
  await h.service.request({
    kind: 'git.cleanup',
    taskId: h.task.id,
    operationId: randomUUID(),
    token: preview.token,
  });
  const count = h.records.runs.length;
  await assert.rejects(h.service.request({ kind: 'start', taskId: h.task.id }), {
    code: 'workspaceArchived',
  });
  await assert.rejects(
    h.service.request({
      kind: 'message.send',
      taskId: h.task.id,
      messageId: randomUUID(),
      text: 'keep working',
    }),
    { code: 'workspaceArchived' },
  );
  await assert.rejects(
    h.f.store.dispatch({ kind: 'task.save', id: h.task.id, input: taskInput() }),
    { code: 'workspaceArchived' },
  );
  assert.equal(h.records.runs.length, count);
  assert.ok((await h.service.request({ kind: 'conversation', taskId: h.task.id })).conversation);
});

for (const flip of [false, true]) {
  for (const mode of ['file', 'command', 'unknown', 'order'] as const) {
    test(`tool ${mode} failures pair all results, skip later writes and pause safely (flip=${flip})`, async (t) => {
      const behavior = { mode, enabled: true };
      const h = await setup(t, {
        flip,
        readingOnly: true,
        realCommands: true,
        toolBehavior: behavior,
      });
      await h.service.request({ kind: 'start', taskId: h.task.id });
      await waitUntil(() => h.records.runs[0].status === 'paused', 30000);
      const run = h.records.runs[0];
      assert.equal(
        run.toolPause?.reason,
        mode === 'unknown' || mode === 'order' ? 'toolBatchRejected' : 'repeatedToolFailure',
      );
      assert.equal(await readFile(join(run.directory!, 'file.txt'), 'utf8'), 'baseline');
      const saved = await h.records.recovery(run.id).load();
      const outcomes = saved!.operations.filter(
        (op) => op.kind === 'tool' && op.agent === 'worker',
      );
      assert.ok(outcomes.every((op) => op.outcome && op.callId));
      if (mode === 'order') {
        assert.ok(
          outcomes
            .filter((op) => op.name === 'finish_work')
            .every((op) => op.outcome?.fault?.code === 'completionOrder'),
        );
      }
      assert.equal(outcomes.filter((op) => op.outcome?.status === 'skipped').length, 3);
      assert.ok(!outcomes.some((op) => op.name === 'write_file' && op.status === 'succeeded'));
      if (mode === 'command') {
        const evidence = (await h.records.evidence(h.task.id)).events.filter(
          (e) => e.detail?.type === 'command',
        );
        assert.equal(evidence.length, 3);
        assert.ok(
          evidence.every(
            (e) =>
              e.tool?.status === 'failed' &&
              e.detail?.type === 'command' &&
              e.detail.command.exitCode === 7,
          ),
        );
        assert.equal((await h.records.evidence(h.task.id)).summary?.errors, 3);
      }
      const before = saved!.state.budgets[run.toolPause!.budgetKey].calls!;
      await h.service.request({
        kind: 'feedback',
        runId: run.id,
        text: 'Inspect paths; do not repeat the failed operation.',
      });
      await h.service.request({ kind: 'resume', runId: run.id });
      await waitUntil(
        () =>
          h.records.runs[0].status === 'paused' &&
          h.captured.filter((r) => r.agent === 'worker').length >
            (mode === 'file' || mode === 'command' ? 5 : 3),
        30000,
      );
      const next = await h.records.recovery(run.id).load();
      assert.ok(next!.state.budgets[run.toolPause!.budgetKey].calls! > before);
    });
  }
}
for (const flip of [false, true]) {
  for (const agent of ['worker', 'reviewer'] as const) {
    test(
      `exchanges exceed legacy model/tool limits and complete (${agent}, flip=${flip})`,
      { timeout: 90000 },
      async (t) => {
        const h = await setup(t, {
          flip,
          readingOnly: true,
          longExchange: { agent, turns: 21, calls: agent === 'worker' ? 10 : 1 },
        });
        await h.service.request({ kind: 'start', taskId: h.task.id });
        await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status), 85000);
        const run = h.records.runs[0];
        assert.equal(run.status, 'completed', run.error);
        const saved = await h.records.recovery(run.id).load();
        assert.ok(Object.values(saved!.state.budgets).some((b) => b.turn > 20));
        if (agent === 'worker') {
          assert.ok(Object.values(saved!.state.budgets).some((b) => b.calls! > 200));
        }
        assert.equal(await readFile(join(run.directory!, 'file.txt'), 'utf8'), 'fixed');
      },
    );
  }
  test(
    `pause/resume and stop work beyond 20 exchanges (flip=${flip})`,
    { timeout: 90000 },
    async (t) => {
      const h = await setup(t, {
        flip,
        readingOnly: true,
        longExchange: { agent: 'worker', turns: 22, calls: 1, holdAt: 22 },
      });
      await h.service.request({ kind: 'start', taskId: h.task.id });
      await waitUntil(() => h.hasRequest(), 80000);
      const run = h.records.runs[0];
      await h.service.request({ kind: 'pause', runId: run.id });
      h.release();
      await waitUntil(() => run.status === 'paused');
      assert.ok(
        Object.values((await h.records.recovery(run.id).load())!.state.budgets).some(
          (b) => b.turn > 20,
        ),
      );
      await h.service.request({ kind: 'resume', runId: run.id });
      await h.service.request({ kind: 'stop', runId: run.id });
      assert.equal(run.status, 'stopped');
      assert.equal(h.service.snapshot().activity, undefined);
    },
  );
  for (const legacyCode of ['toolTurnLimit', 'toolCallLimit'] as const) {
    test(`legacy ${legacyCode} resumes beyond old counters without replay (flip=${flip})`, async (t) => {
      const failure = { agent: 'worker' as const, at: 2, enabled: true };
      const h = await setup(t, { flip, failure, readingOnly: true });
      await h.service.request({ kind: 'start', taskId: h.task.id });
      await waitUntil(() => h.records.runs[0].status === 'failed');
      await h.service.shutdown();
      const run = h.records.runs[0];
      const journal = h.records.recovery(run.id);
      const saved = (await journal.load())!;
      saved.state.summary.fault = { code: legacyCode };
      saved.state.turn = 20;
      saved.state.budgets['1:1:worker:'] = { turn: 20, calls: 200, corrections: 0 };
      await journal.state(saved.state);
      const records = new RunRecords(h.f.workspace, () => h.storage);
      const service = new ExecutionService(
        h.f.store,
        h.workspaces,
        records,
        h.runner,
        undefined,
        undefined,
        h.python,
      );
      t.after(() => service.shutdown());
      await service.ready;
      assert.equal(records.runs[0].recovery?.available, true);
      assert.equal(records.runs[0].recovery?.blocked, undefined);
      failure.enabled = false;
      await service.request({ kind: 'resume', runId: run.id });
      await waitUntil(() => terminalStatuses.includes(records.runs[0].status));
      assert.equal(records.runs[0].status, 'completed', records.runs[0].error);
      const resumed = (await records.recovery(run.id).load())!;
      assert.ok(resumed.state.budgets['1:1:worker:'].turn > 20);
      assert.ok(resumed.state.budgets['1:1:worker:'].calls! > 200);
      assert.equal(
        resumed.operations.filter(
          (op) => op.kind === 'tool' && op.name === 'write_file' && op.status === 'succeeded',
        ).length,
        1,
      );
      assert.equal(records.runs[0].directory, run.directory);
    });
  }
}

for (const flip of [false, true]) {
  test(`Reviewer repeated file failures pause in planning without executing skipped diagnostics (flip=${flip})`, async (t) => {
    const h = await setup(t, {
      flip,
      readingOnly: true,
      toolBehavior: { mode: 'file', enabled: true, agent: 'reviewer' },
    });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => h.records.runs[0].status === 'paused');
    const run = h.records.runs[0];
    assert.equal(run.toolPause?.reason, 'repeatedToolFailure');
    assert.equal(h.captured.filter((r) => r.agent === 'worker').length, 0);
    const saved = await h.records.recovery(run.id).load();
    const calls = saved!.operations.filter((op) => op.kind === 'tool');
    assert.equal(calls.filter((op) => op.status === 'failed').length, 3);
    assert.equal(calls.filter((op) => op.status === 'skipped').length, 3);
    assert.equal(calls.filter((op) => op.status === 'succeeded').length, 2);
    assert.ok(calls.every((op) => op.agent === 'reviewer' && op.outcome?.callId));
    assert.equal(await readFile(join(run.directory!, 'file.txt'), 'utf8'), 'baseline');
  });
  test(`split command credentials are withheld from both channel views and persisted records (flip=${flip})`, async (t) => {
    const h = await setup(t, { flip, splitCommandOutput: true });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
    const run = h.records.runs[0];
    assert.equal(run.status, 'completed');
    const events = await h.records.history(
      run.id,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
    );
    const commands = events.flatMap((e) =>
      e.detail?.type === 'command' ? [e.detail.command] : [],
    );
    assert.ok(commands.length > 0);
    assert.ok(
      commands.every(
        (c) =>
          c.stdout === '[redacted; see combined output]' &&
          c.stderr === '[redacted; see combined output]',
      ),
    );
    const journal = await readFile(join(h.storage, 'recovery', `${run.id}.journal`), 'utf8');
    assert.ok(!JSON.stringify(events).includes('test-secret-'));
    assert.ok(!journal.includes('test-secret-'));
    assert.ok(events.some((e) => e.text.includes('[redacted]')));
  });
}

for (const flip of [false, true]) {
  test(`bundled fallback metadata and search guidance reach both roles and protocols (flip=${flip})`, async (t) => {
    const h = await setup(t, { flip, readingOnly: true, bundledTools: true });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
    assert.equal(h.records.runs[0].status, 'completed');
    assert.equal(h.records.runs[0].environment?.bundledTools?.length, 3);
    for (const agent of ['worker', 'reviewer']) {
      const request = h.captured.find((item) => item.agent === agent);
      assert.ok(request);
      const text = JSON.stringify(request.body);
      assert.match(text, /bundledTools/);
      assert.match(text, /System commands have priority/);
      assert.match(text, /Local Python discovery/);
      assert.match(text, /invocation path/);
      assert.match(text, /interpreters/);
      assert.match(text, /search_status/);
      assert.ok(!text.includes('test-secret-worker'));
    }
  });
}

for (const flip of [false, true]) {
  test(`local Python identity is isolated from public evidence and missing Python is nonfatal (flip=${flip})`, async (t) => {
    const python = new PythonDiscovery();
    let discovered = 0;
    python.discover = async (_directory, _env, signal, observer) => {
      assert.equal(signal.aborted, false);
      await observer!.check();
      const candidate = {
        path: '/fixture/python-secret',
        source: 'path' as const,
        label: 'python3',
      };
      const operation = await observer!.start(candidate);
      const result = { ...candidate, status: 'unavailable' as const, reason: 'missing' as const };
      await operation.finish(result);
      discovered++;
      return { complete: true, interpreters: [result] };
    };
    const h = await setup(t, { flip, readingOnly: true, python });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
    const run = h.records.runs[0];
    assert.equal(run.status, 'completed', run.error);
    assert.equal(discovered, 1);
    assert.equal(run.environment?.python?.interpreters[0].reason, 'missing');
    assert.equal(h.commands(), 0);
    const saved = await h.records.recovery(run.id).load();
    const probes = saved!.operations.filter((op) => op.name === 'Discover local Python');
    assert.equal(probes.length, 1);
    assert.equal(probes[0].kind, 'environment');
    assert.equal(probes[0].status, 'failed');
    assert.equal(probes[0].cleanup, 'confirmed');
    assert.ok(!(await h.records.history(run.id)).some((e) => e.detail?.type === 'command'));
    for (const agent of ['worker', 'reviewer']) {
      const request = h.captured.find((c) => c.agent === agent)!;
      assert.match(JSON.stringify(request.body), /Local Python discovery/);
      assert.match(JSON.stringify(request.body), /python-secret/);
      assert.match(JSON.stringify(request.body), /tasks without Python can continue/);
    }
    assert.ok(Object.values(saved!.state.budgets).every((b) => (b.calls ?? 0) < 10));
  });
}

test('Python discovery failure on persistence or unconfirmed cleanup stops before inference', async (t) => {
  for (const kind of ['persistence', 'unknown', 'trust'] as const) {
    const python = new PythonDiscovery();
    python.discover = async (_directory, _env, _signal, observer) => {
      await observer!.check();
      const candidate = { path: '/fixture/python', source: 'path' as const, label: 'python3' };
      const operation = await observer!.start(candidate);
      const fatal =
        kind === 'unknown'
          ? new CommandShutdownError()
          : new OperationError(kind === 'trust' ? 'workspaceUntrusted' : 'persistenceFailed');
      await operation.finish({ ...candidate, status: 'unavailable' }, fatal);
      throw fatal;
    };
    const h = await setup(t, { readingOnly: true, python });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
    assert.equal(h.records.runs[0].status, 'failed');
    assert.equal(h.captured.length, 0);
    const saved = await h.records.recovery(h.records.runs[0].id).load();
    const probe = saved!.operations.find((op) => op.name === 'Discover local Python')!;
    assert.equal(probe.cleanup, kind === 'unknown' ? 'unconfirmed' : 'confirmed');
    assert.equal(probe.status, kind === 'unknown' ? 'unknown' : 'failed');
    if (kind === 'unknown') {
      await assert.rejects(h.service.request({ kind: 'start', taskId: h.task.id }), {
        code: 'shutdownUnconfirmed',
      });
    }
    await h.service.shutdown();
  }
});

test('Python recovery refreshes identity while keeping business budgets and completed file work', async (t) => {
  const python = new PythonDiscovery();
  let discoveries = 0;
  python.discover = async (_directory, _env, _signal, observer) => {
    await observer!.check();
    const candidate = {
      path: '/fixture/env/bin/python',
      source: 'project' as const,
      label: '.venv',
    };
    const op = await observer!.start(candidate);
    const item = {
      ...candidate,
      status: 'available' as const,
      major: 3 as const,
      version: `3.12.${++discoveries}`,
      implementation: 'cpython',
    };
    await op.finish(item);
    return { complete: true, interpreters: [item] };
  };
  const failure = { agent: 'worker' as const, at: 2, enabled: true };
  const h = await setup(t, { failure, readingOnly: true, python });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.records.runs[0].status === 'failed');
  await h.service.shutdown();
  const original = h.records.runs[0],
    saved = await h.records.recovery(original.id).load();
  assert.equal(original.environment?.python?.interpreters[0].version, '3.12.1');
  const beforeBudgets = structuredClone(saved!.state.budgets);
  const count = h.captured.length;
  const records = new RunRecords(h.f.workspace, () => h.storage);
  const service = new ExecutionService(
    h.f.store,
    h.workspaces,
    records,
    h.runner,
    undefined,
    undefined,
    python,
  );
  t.after(() => service.shutdown());
  await service.ready;
  failure.enabled = false;
  await service.request({ kind: 'resume', runId: original.id });
  await waitUntil(() => terminalStatuses.includes(records.runs[0].status));
  assert.equal(records.runs[0].status, 'completed', records.runs[0].error);
  assert.equal(records.runs[0].environment?.python?.interpreters[0].version, '3.12.2');
  assert.match(JSON.stringify(h.captured[count].body), /3\.12\.2/);
  const after = await records.recovery(original.id).load();
  assert.equal(
    after!.operations.filter((op) => op.name === 'write_file' && op.status === 'succeeded').length,
    1,
  );
  assert.equal(after!.operations.filter((op) => op.name === 'Discover local Python').length, 2);
  for (const [key, previous] of Object.entries(beforeBudgets)) {
    assert.ok(after!.state.budgets[key].turn >= previous.turn);
    assert.ok((after!.state.budgets[key].calls ?? 0) >= (previous.calls ?? 0));
  }
});

test('Python probe journal write failure prevents model requests and records a persistence failure', async (t) => {
  const python = new PythonDiscovery();
  python.discover = async (_directory, _env, _signal, observer) => {
    await breakJournal();
    await observer!.start({ path: '/fixture/python', source: 'path', label: 'python3' });
    throw new Error('A failed operation write must not start a probe');
  };
  const h = await setup(t, { readingOnly: true, python });
  const breakJournal = async () => {
    const run = h.records.runs[0];
    const journal = join(h.storage, 'recovery', `${run.id}.journal`);
    await rm(journal);
    await mkdir(journal);
  };
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  assert.equal(h.records.runs[0].status, 'failed');
  assert.equal(h.records.runs[0].fault?.code, 'persistenceFailed');
  assert.equal(h.captured.length, 0);
});

test('Python unknown-process lock survives a simultaneous probe-journal failure', async (t) => {
  const python = new PythonDiscovery();
  python.discover = async (_directory, _env, _signal, observer) => {
    const op = await observer!.start({ path: '/fixture/python', source: 'path', label: 'python3' });
    await breakJournal();
    await assert.rejects(
      op.onProcess({ platform: 'linux', pid: 2147483647, created: 'nonexistent-test-process' }),
    );
    await op.finish(
      { path: '/fixture/python', source: 'path', label: 'python3', status: 'unavailable' },
      new CommandShutdownError(),
    );
    throw new Error('Unknown process must stop the run');
  };
  const h = await setup(t, { readingOnly: true, python });
  const breakJournal = async () => {
    const journal = join(h.storage, 'recovery', `${h.records.runs[0].id}.journal`);
    await rm(journal);
    await mkdir(journal);
  };
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
  assert.equal(h.records.runs[0].fault?.code, 'persistenceFailed');
  assert.equal(h.captured.length, 0);
  await assert.rejects(h.service.request({ kind: 'start', taskId: h.task.id }), {
    code: 'shutdownUnconfirmed',
  });
});

for (const flip of [false, true]) {
  test(`unresolved diagnosis reaches model feedback and durable tool outcomes (flip=${flip})`, async (t) => {
    const h = await setup(t, {
      flip,
      readingOnly: true,
      approve: true,
      unresolvedSubmission: true,
    });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
    const run = h.records.runs[0];
    assert.equal(run.status, 'roundLimit');
    const saved = (await h.records.recovery(run.id).load())!;
    assert.equal(run.review?.verdict, 'fail');
    assert.equal(run.review?.nextStep?.action, 'continue');
    assert.ok(
      !saved.operations.some((op) => op.name === 'submit_review' && op.status === 'failed'),
    );
    assert.ok(!JSON.stringify(saved).includes('test-secret-worker'));
    const feedback = h.captured
      .filter((r) => r.agent === 'reviewer')
      .map((r) => JSON.stringify(r.body))
      .join('\n');
    assert.match(feedback, /Required check failed/);
    assert.ok(!feedback.includes('test-secret-worker'));
  });
  test(`background launch cannot supply successful verification (flip=${flip})`, async (t) => {
    const h = await setup(t, {
      flip,
      autonomous: true,
      realCommands: true,
      approve: true,
      fixedInitially: true,
      backgroundCommand: true,
    });
    await h.service.request({ kind: 'start', taskId: h.task.id });
    await waitUntil(() => terminalStatuses.includes(h.records.runs[0].status));
    const run = h.records.runs[0];
    assert.notEqual(run.status, 'completed');
    const events = await h.records.history(
      run.id,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
    );
    const commands = events.flatMap((e) =>
      e.detail?.type === 'command' ? [e.detail.command] : [],
    );
    const background = commands.find((c) => c.reason === 'backgroundIncomplete');
    assert.equal(background?.ok, false);
    assert.equal(background?.actualExitCode, 0);
    assert.equal(background?.fault?.code, 'commandBackgroundIncomplete');
  });
}

test('independent tasks run together and stop by run, while a second direct task sees its owner', async (t) => {
  const h = await setup(t, { readingOnly: true, holdPlanningRequests: true });
  const another = async (name: string, git: import('../../src/shared/model').GitStrategy) => {
    return (await h.f.store.dispatch({
      kind: 'task.save',
      input: taskInput({
        name,
        git,
        worker: h.task.worker,
        reviewer: h.task.reviewer,
      }),
    }))!;
  };
  const isolated = await another('Second isolated task', { mode: 'managed' });
  const direct = await another('Current checkout task', { mode: 'current' });
  const conflict = await another('Second direct task', { mode: 'current' });
  for (const taskId of [h.task.id, isolated, direct]) {
    await h.service.request({ kind: 'start', taskId });
  }
  const current = (id: string) => h.service.snapshot().runs.find((run) => run.taskId === id);
  await waitUntil(
    () =>
      h.service.snapshot().activities.length === 3 &&
      [h.task.id, isolated, direct].every((id) => current(id)?.status === 'planning'),
  );
  assert.equal(new Set([h.task.id, isolated, direct].map((id) => current(id)!.directory)).size, 3);
  await h.service.request({ kind: 'start', taskId: conflict });
  await waitUntil(() => current(conflict)?.status === 'failed');
  assert.equal(current(conflict)?.fault?.code, 'workspaceOccupied');
  assert.equal(current(conflict)?.fault?.params?.task, 'Current checkout task');
  await h.service.request({ kind: 'stop', runId: current(direct)!.id });
  assert.equal(current(direct)?.status, 'stopped');
  assert.equal(current(h.task.id)?.status, 'planning');
  assert.equal(current(isolated)?.status, 'planning');
  await h.service.request({ kind: 'restart', taskId: conflict });
  await waitUntil(() => current(conflict)?.status === 'planning');
  assert.equal(current(conflict)?.directory, h.repo);
});

test('the first Worker request after resuming its boundary sees feedback even when it finishes immediately', async (t) => {
  const h = await setup(t, { readingOnly: true, fixedInitially: true, finishImmediately: true });
  const runtime = h.service['runtime'];
  const boundary = runtime.boundary.bind(runtime);
  let waiting = true;
  runtime.boundary = async (a, phase) => {
    if (
      waiting &&
      phase === 'worker' &&
      a.recovery.phase === 'worker' &&
      Object.keys(a.recovery.budgets).some((key) => key.includes(':worker:'))
    ) {
      waiting = false;
      a.pause = true;
    }
    await boundary(a, phase);
  };
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(() => h.records.runs[0]?.status === 'paused');
  const runId = h.records.runs[0].id;
  await h.service.request({ kind: 'feedback', runId, text: 'feedback at the worker boundary' });
  await h.service.request({ kind: 'resume', runId });
  await waitUntil(() => h.captured.some((item) => item.agent === 'worker'));
  assert.match(
    JSON.stringify(h.captured.find((item) => item.agent === 'worker')!.body),
    /feedback at the worker boundary/,
  );
  await waitUntil(() => h.records.runs[0]?.status === 'completed');
});

test('review preview skips an oversized untracked log and includes other untracked text', async (t) => {
  const h = await setup(t, { readingOnly: true, slow: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(h.hasRequest);
  const run = h.records.runs[0];
  await writeFile(join(run.directory!, 'build.log'), Buffer.alloc(2 * 1024 * 1024 + 1, 65));
  await writeFile(join(run.directory!, 'notes.txt'), 'notes visible');
  const preview = await h.service.preview(run.id);
  assert.match(preview, /Skipped build.log: outputTooLarge/);
  assert.match(preview, /notes visible/);
  await h.service.stop(run.id);
});

test('plain task deletion after a paused shutdown recovers its own lease and preserves the direct checkout', async (t) => {
  const h = await setup(t, { git: { mode: 'current' }, readingOnly: true, slow: true });
  await h.service.request({ kind: 'start', taskId: h.task.id });
  await waitUntil(h.hasRequest);
  const id = h.records.runs[0].id;
  await h.service.request({ kind: 'pause', runId: id });
  h.release();
  await waitUntil(() => h.records.runs[0].status === 'paused');
  await h.service.shutdown();
  const service = new ExecutionService(
    h.f.store,
    h.workspaces,
    new RunRecords(h.f.workspace, () => h.storage),
    h.runner,
    undefined,
    undefined,
    h.python,
  );
  t.after(() => service.shutdown());
  await service.ready;
  assert.equal(service.snapshot().runs[0].status, 'interrupted');
  await service.deleteTask(h.task.id);
  assert.equal(service.snapshot().runs.length, 0);
  assert.equal((await h.f.store.snapshot()).tasks.length, 0);
  assert.ok(await readFile(join(h.repo, 'file.txt'), 'utf8'));
});

test('follow-up defaults to the original pinned commit on a detached checkout', async (t) => {
  const h = await setup(t, { readingOnly: true });
  const head = (await h.git.checked(['rev-parse', 'HEAD'], h.repo)).trim();
  await h.git.checked(['checkout', '--detach', head], h.repo);
  await h.f.store.dispatch({
    kind: 'task.save',
    id: h.task.id,
    input: taskInput({ git: { mode: 'managed', baseCommit: head } }),
  });
  await h.workspaces.prepare(h.task.id, { mode: 'managed', baseCommit: head });
  const result = await h.service.request({
    kind: 'task.followup',
    taskId: h.task.id,
    operationId: randomUUID(),
    input: taskInput({ git: { mode: 'managed' } }),
  });
  assert.deepEqual(
    (await h.f.store.snapshot()).tasks.find((task) => task.id === result.createdTaskId)?.git,
    { mode: 'managed', baseCommit: head },
  );
});
