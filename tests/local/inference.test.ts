import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Inference, toolResult, type ToolDefinition } from '../../src/providers/inference';
import { modelServer } from './modelServer';
import type { ServerResponse } from 'node:http';
const definitions: ToolDefinition[] = [
  {
    name: 'read_file',
    description: 'Read',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
];
function send(res: ServerResponse, events: unknown[]) {
  res.setHeader('Content-Type', 'text/event-stream');
  const data = events
    .map((event) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\r\n\r\n`)
    .join('');
  const cut = Math.floor(data.length / 2);
  res.write(data.slice(0, cut));
  setImmediate(() => res.end(data.slice(cut)));
}
for (const protocol of ['chatCompletions', 'responses'] as const) {
  test(`${protocol} streams text and complete tool arguments, preserving own protocol output`, async () => {
    let received = '';
    const server = await modelServer((req, res) => {
      assert.equal(req.headers.authorization, 'Bearer test-key');
      assert.equal(
        req.url,
        protocol === 'responses' ? '/gateway/responses' : '/gateway/chat/completions',
      );
      req.on('data', (chunk) => {
        received += String(chunk);
      });
      req.on('end', () =>
        send(
          res,
          protocol === 'responses'
            ? [
                { type: 'response.output_text.delta', delta: 'Hello' },
                { type: 'response.function_call_arguments.delta', delta: '{"path":' },
                {
                  type: 'response.completed',
                  response: {
                    status: 'completed',
                    output: [
                      {
                        type: 'reasoning',
                        id: 'reasoning-own',
                        encrypted_content: 'PRIVATE_PROTOCOL_STATE',
                      },
                      {
                        type: 'function_call',
                        id: 'item1',
                        call_id: 'call1',
                        name: 'read_file',
                        arguments: '{"path":"file.txt"}',
                      },
                    ],
                  },
                },
              ]
            : [
                {
                  choices: [
                    {
                      index: 0,
                      delta: {
                        content: 'Hello',
                        tool_calls: [
                          {
                            index: 0,
                            id: 'call1',
                            type: 'function',
                            function: { name: 'read_file', arguments: '{"path":' },
                          },
                        ],
                      },
                    },
                  ],
                },
                {
                  choices: [
                    {
                      index: 0,
                      delta: { tool_calls: [{ index: 0, function: { arguments: '"file.txt"}' } }] },
                      finish_reason: 'tool_calls',
                    },
                  ],
                },
                '[DONE]',
              ],
        ),
      );
    });
    try {
      let text = '';
      let progress = 0;
      const turn = await new Inference().turn(
        { baseUrl: `${server.url}/gateway`, key: 'test-key', model: 'fixture', protocol },
        [{ role: 'system', content: 'Own role instructions' }],
        definitions,
        new AbortController().signal,
        (delta) => {
          text += delta;
        },
        () => {
          progress++;
        },
      );
      assert.equal(text, 'Hello');
      assert.equal(progress, 1);
      assert.equal(turn.calls[0].arguments, '{"path":"file.txt"}');
      assert.ok(received.includes('Own role instructions'));
      assert.ok(!received.includes('test-key'));
      const result = toolResult(protocol, turn.calls[0], { content: 'file' });
      assert.equal(result[protocol === 'responses' ? 'call_id' : 'tool_call_id'], 'call1');
      assert.equal(
        JSON.stringify(turn.output).includes('PRIVATE_PROTOCOL_STATE'),
        protocol === 'responses',
      );
    } finally {
      await server.close();
    }
  });
}
test('Anthropic Messages streams text and tool input, uses native history and reports usage', async () => {
  let received = '';
  const server = await modelServer((req, res) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/gateway/v1/messages');
    assert.equal(req.headers['x-api-key'], 'test-key');
    assert.equal(req.headers['anthropic-version'], '2023-06-01');
    req.on('data', (chunk) => {
      received += String(chunk);
    });
    req.on('end', () =>
      send(res, [
        { type: 'message_start', message: { usage: { input_tokens: 17 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'tool_use', id: 'call1', name: 'read_file', input: {} },
        },
        {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'input_json_delta', partial_json: '{"path":"file.txt"}' },
        },
        { type: 'content_block_stop', index: 1 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
        { type: 'message_stop' },
      ]),
    );
  });
  try {
    let text = '';
    const turn = await new Inference().turn(
      {
        baseUrl: `${server.url}/gateway/v1`,
        key: 'test-key',
        model: 'fixture',
        protocol: 'anthropic',
      },
      [
        { role: 'system', content: 'Private role instructions' },
        { role: 'user', content: 'Inspect a file' },
      ],
      definitions,
      new AbortController().signal,
      (delta) => {
        text += delta;
      },
    );
    assert.equal(text, 'Hello');
    assert.deepEqual(turn.usage, { inputTokens: 17, outputTokens: 5 });
    assert.deepEqual(turn.calls, [
      { id: 'call1', name: 'read_file', arguments: '{"path":"file.txt"}' },
    ]);
    const body = JSON.parse(received);
    assert.equal(body.system, 'Private role instructions');
    assert.equal(body.messages[0].content, 'Inspect a file');
    assert.equal(body.tools[0].input_schema.properties.path.type, 'string');
    const result = toolResult('anthropic', turn.calls[0], { content: 'file' });
    assert.deepEqual(result, {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'call1', content: '{"content":"file"}' }],
    });
    const assistantContent = turn.output[0].content as Record<string, unknown>[];
    assert.deepEqual(assistantContent[1], {
      type: 'tool_use',
      id: 'call1',
      name: 'read_file',
      input: { path: 'file.txt' },
    });
  } finally {
    await server.close();
  }
});
test('inference rejects redirects and malformed/incomplete streams', async () => {
  for (const scenario of ['redirect', 'invalid', 'incomplete']) {
    const server = await modelServer((_req, res) => {
      if (scenario === 'redirect') {
        res.writeHead(302, { Location: 'http://127.0.0.1:1' });
        res.end();
        return;
      }
      if (scenario === 'invalid') {
        send(res, ['not-json']);
        return;
      }
      send(res, [
        {
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call',
                    type: 'function',
                    function: {
                      name: scenario === 'tool' ? 'write_file' : 'read_file',
                      arguments: scenario === 'arguments' ? '{' : '{"path":"a"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
        ...(scenario === 'incomplete' ? [] : ['[DONE]']),
      ]);
    });
    try {
      await assert.rejects(
        new Inference().turn(
          {
            baseUrl: server.url,
            key: 'PRIVATE-KEY',
            model: 'fixture',
            protocol: 'chatCompletions',
          },
          [],
          definitions,
          new AbortController().signal,
          () => undefined,
        ),
        (error: unknown) => {
          assert.ok(!String(error).includes('PRIVATE-KEY'));
          return true;
        },
      );
    } finally {
      await server.close();
    }
  }
});
test('inference enforces timeout, cancellation, response and context limits', async () => {
  const endpoint = {
    baseUrl: '',
    key: 'fake-key',
    model: 'fixture',
    protocol: 'chatCompletions' as const,
  };
  const server = await modelServer((_req, _res) => undefined);
  try {
    endpoint.baseUrl = server.url;
    await assert.rejects(
      new Inference({ timeoutMs: 30, maxBytes: 1000, contextBytes: 1000 }).turn(
        endpoint,
        [],
        definitions,
        new AbortController().signal,
        () => undefined,
      ),
      /timed out/,
    );
    const controller = new AbortController();
    const call = new Inference().turn(
      endpoint,
      [],
      definitions,
      controller.signal,
      () => undefined,
    );
    controller.abort();
    await assert.rejects(call, /stopped/);
    await assert.rejects(
      new Inference({ timeoutMs: 100, maxBytes: 1000, contextBytes: 1 }).turn(
        endpoint,
        [],
        definitions,
        new AbortController().signal,
        () => undefined,
      ),
      { code: 'inferenceContext' },
    );
  } finally {
    await server.close();
  }
  const large = await modelServer((_req, res) => send(res, ['x'.repeat(2000)]));
  try {
    await assert.rejects(
      new Inference({ timeoutMs: 1000, maxBytes: 100, contextBytes: 1000 }).turn(
        { ...endpoint, baseUrl: large.url },
        [],
        definitions,
        new AbortController().signal,
        () => undefined,
      ),
      /size limit/,
    );
  } finally {
    await large.close();
  }
});

for (const protocol of ['chatCompletions', 'responses'] as const) {
  test(`${protocol} reports response progress without publishing tool arguments or private reasoning`, async () => {
    const server = await modelServer((_req, res) =>
      send(
        res,
        protocol === 'responses'
          ? [
              { type: 'response.reasoning.delta', delta: 'PRIVATE_REASONING' },
              {
                type: 'response.function_call_arguments.delta',
                delta: '{"path":"PRIVATE_ARGUMENT"}',
              },
              {
                type: 'response.completed',
                response: {
                  status: 'completed',
                  output: [
                    {
                      type: 'function_call',
                      call_id: 'id',
                      name: 'read_file',
                      arguments: '{"path":"PRIVATE_ARGUMENT"}',
                    },
                    { type: 'reasoning', encrypted_content: 'PRIVATE_STATE' },
                  ],
                },
              },
            ]
          : [
              {
                choices: [
                  {
                    index: 0,
                    delta: {
                      reasoning_content: 'PRIVATE_REASONING',
                      tool_calls: [
                        {
                          index: 0,
                          id: 'id',
                          function: { name: 'read_file', arguments: '{"path":"PRIVATE_ARGUMENT"}' },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
              '[DONE]',
            ],
      ),
    );
    try {
      let text = '',
        progress = 0;
      const result = await new Inference().turn(
        { baseUrl: server.url, model: 'test', protocol, key: 'test-key' },
        [],
        definitions,
        new AbortController().signal,
        (delta) => {
          text += delta;
        },
        () => {
          progress++;
        },
      );
      assert.equal(progress, 1);
      assert.equal(text, '');
      assert.equal(result.calls[0].name, 'read_file');
    } finally {
      await server.close();
    }
  });
  test(`${protocol} timeout before response ends without public output or progress`, async () => {
    const server = await modelServer(() => undefined);
    try {
      let progress = 0,
        text = '';
      await assert.rejects(
        new Inference({ timeoutMs: 50, maxBytes: 1024, contextBytes: 4096 }).turn(
          { baseUrl: server.url, model: 'test', protocol, key: 'test-key' },
          [],
          definitions,
          new AbortController().signal,
          (delta) => {
            text += delta;
          },
          () => {
            progress++;
          },
        ),
        { code: 'inferenceTimeout' },
      );
      assert.equal(progress, 0);
      assert.equal(text, '');
    } finally {
      await server.close();
    }
  });
}

for (const protocol of ['chatCompletions', 'responses'] as const) {
  test(`${protocol} retries only the model request before the first valid stream event`, async () => {
    let requests = 0;
    const waits: number[] = [];
    const started: number[] = [];
    const server = await modelServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (++requests < 3) {
          res.writeHead(503, { 'Retry-After': '0' });
          res.end('temporary');
          return;
        }
        send(
          res,
          protocol === 'responses'
            ? [{ type: 'response.completed', response: { status: 'completed', output: [] } }]
            : [
                { choices: [{ index: 0, delta: { content: 'done' }, finish_reason: 'stop' }] },
                '[DONE]',
              ],
        );
      });
    });
    try {
      await new Inference().turn(
        { baseUrl: `${server.url}/gateway`, model: 'fixture', key: 'key', protocol },
        [],
        definitions,
        new AbortController().signal,
        () => {},
        undefined,
        (attempt) => {
          waits.push(attempt);
        },
        (attempt) => {
          started.push(attempt);
        },
      );
      assert.equal(requests, 3);
      assert.deepEqual(waits, [2, 3]);
      assert.deepEqual(started, [2, 3]);
    } finally {
      await server.close();
    }
  });
}
for (const status of [401, 402, 429]) {
  test(`authentication and quota failures never retry (${status})`, async () => {
    let requests = 0;
    const server = await modelServer((req, res) => {
      req.resume();
      req.on('end', () => {
        requests++;
        res.writeHead(status);
        res.end(
          JSON.stringify({
            error: {
              code: status === 401 ? 'authentication' : 'insufficient_quota',
              message: 'secret-body-must-not-be-returned',
            },
          }),
        );
      });
    });
    try {
      await assert.rejects(
        new Inference().turn(
          { baseUrl: server.url, model: 'fixture', key: 'key', protocol: 'responses' },
          [],
          definitions,
          new AbortController().signal,
          () => {},
        ),
        (error: unknown) => {
          assert.equal(
            (error as { code: string }).code,
            status === 401 ? 'inferenceAuth' : 'inferenceQuota',
          );
          assert.ok(!JSON.stringify(error).includes('secret-body'));
          return true;
        },
      );
      assert.equal(requests, 1);
    } finally {
      await server.close();
    }
  });
}
test('retry-after beyond the shared request budget stops without an early retry', async () => {
  let requests = 0;
  const server = await modelServer((req, res) => {
    req.resume();
    req.on('end', () => {
      requests++;
      res.writeHead(429, { 'Retry-After': '120' });
      res.end('slow down');
    });
  });
  try {
    await assert.rejects(
      new Inference({ timeoutMs: 1000, maxBytes: 1024, contextBytes: 4096 }).turn(
        { baseUrl: server.url, model: 'fixture', key: 'key', protocol: 'responses' },
        [],
        definitions,
        new AbortController().signal,
        () => {},
      ),
      { code: 'inferenceHttp' },
    );
    assert.equal(requests, 1);
  } finally {
    await server.close();
  }
});
test('retry waiting can be cancelled and a partial stream is never retried', async () => {
  let requests = 0;
  let partial = false;
  const server = await modelServer((req, res) => {
    req.resume();
    req.on('end', () => {
      requests++;
      if (partial) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"type":"response.output_text.delta","delta":"partial"}\n\n');
        setTimeout(() => res.destroy(), 20);
      } else {
        res.writeHead(503);
        res.end('temporary');
      }
    });
  });
  const endpoint = {
    baseUrl: server.url,
    model: 'fixture',
    key: 'key',
    protocol: 'responses' as const,
  };
  try {
    const controller = new AbortController();
    await assert.rejects(
      new Inference().turn(
        endpoint,
        [],
        definitions,
        controller.signal,
        () => {},
        undefined,
        () => controller.abort(),
      ),
      { code: 'executionStopped' },
    );
    assert.equal(requests, 1);
    partial = true;
    await assert.rejects(
      new Inference().turn(endpoint, [], definitions, new AbortController().signal, () => {}),
    );
    assert.equal(requests, 2);
  } finally {
    await server.close();
  }
});

for (const protocol of ['chatCompletions', 'responses'] as const) {
  for (const streamed of [false, true]) {
    test(`${protocol} classifies ${streamed ? 'streamed' : 'HTTP'} context overflow without transport retry or raw error exposure`, async () => {
      let requests = 0;
      const server = await modelServer((_req, res) => {
        requests++;
        const error = {
          code: 'context_length_exceeded',
          message: 'maximum context length exceeded; echoed-secret',
        };
        if (streamed) {
          send(
            res,
            protocol === 'responses'
              ? [{ type: 'response.failed', response: { status: 'failed', error } }]
              : [{ error }],
          );
        } else {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error }));
        }
      });
      try {
        await assert.rejects(
          new Inference().turn(
            { baseUrl: server.url, key: 'test', model: 'test', protocol },
            [],
            definitions,
            new AbortController().signal,
            () => undefined,
          ),
          (error: unknown) => {
            assert.equal((error as { code: string }).code, 'inferenceContext');
            assert.ok(!String(error).includes('echoed-secret'));
            return true;
          },
        );
        assert.equal(requests, 1);
      } finally {
        await server.close();
      }
    });
  }
  test(`${protocol} exposes validated token usage for budget calibration`, async () => {
    const server = await modelServer((_req, res) =>
      send(
        res,
        protocol === 'responses'
          ? [
              {
                type: 'response.completed',
                response: {
                  status: 'completed',
                  output: [],
                  usage: { input_tokens: 123, output_tokens: 7 },
                },
              },
            ]
          : [
              { choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] },
              { choices: [], usage: { prompt_tokens: 123, completion_tokens: 7 } },
              '[DONE]',
            ],
      ),
    );
    try {
      const result = await new Inference().turn(
        { baseUrl: server.url, key: 'test', model: 'test', protocol },
        [],
        definitions,
        new AbortController().signal,
        () => undefined,
      );
      assert.deepEqual(result.usage, { inputTokens: 123, outputTokens: 7 });
    } finally {
      await server.close();
    }
  });
}

test('mixed-case SSE accepts a final short DONE only after a completed chat turn', async (t) => {
  let completed = true;
  const server = await modelServer((_req, res) => {
    res.setHeader('Content-Type', 'Text/Event-Stream; charset=UTF-8');
    res.end(
      'data: ' +
        JSON.stringify({
          choices: [
            { index: 0, delta: { content: 'hello' }, finish_reason: completed ? 'stop' : null },
          ],
        }) +
        '\n\ndata: [DONE]\n',
    );
  });
  t.after(() => server.close());
  const turn = () =>
    new Inference().turn(
      { protocol: 'chatCompletions', baseUrl: server.url, model: 'fixture', key: 'key' },
      [],
      [],
      new AbortController().signal,
      () => {},
    );
  assert.equal((await turn()).text, 'hello');
  completed = false;
  await assert.rejects(turn(), { code: 'inferenceEnded' });
});

test('Anthropic usage can arrive with the final delta and malformed tool JSON fails explicitly', async (t) => {
  let json = '{"path":"a"}';
  const server = await modelServer((_req, res) =>
    send(res, [
      { type: 'message_start', message: {} },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'call', name: 'read_file', input: {} },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: json },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'tool_use' },
        usage: { input_tokens: 8, output_tokens: 2 },
      },
      { type: 'message_stop' },
    ]),
  );
  t.after(() => server.close());
  const turn = () =>
    new Inference().turn(
      { protocol: 'anthropic', baseUrl: server.url, model: 'fixture', key: 'key' },
      [],
      definitions,
      new AbortController().signal,
      () => {},
    );
  assert.deepEqual((await turn()).usage, { inputTokens: 8, outputTokens: 2 });
  json = '{';
  await assert.rejects(turn(), { code: 'inferenceInvalid' });
});
