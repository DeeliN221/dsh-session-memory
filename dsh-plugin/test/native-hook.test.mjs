import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apply } from '../lib/index.js';
import { MemoryClient, extractText, recallReason } from '../lib/memory.js';

test('the plugin keeps its 0.2 range and admits only tested DSH 0.3 release candidates', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.engines.dsh.split(/\s*\|\|\s*/).sort(), [
    '0.3.0-rc.1',
    '0.3.0-rc.2',
    '0.3.0-rc.4',
    '>=0.2.2-rc.1 <0.3.0-0',
  ]);
});

function harness() {
  const listeners = new Map();
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on(name, handler) {
      listeners.set(name, handler);
      return { dispose() {} };
    },
  };
  return { ctx, listeners };
}

function user(text, source = 'user') {
  return { role: 'user', source: { kind: source }, content: [{ type: 'text', text }] };
}

function assistant(text) {
  return {
    role: 'assistant',
    source: { kind: 'model' },
    content: [
      { type: 'reasoning', text: 'private chain of thought' },
      { type: 'text', text },
      { type: 'tool-call', name: 'internal_tool', arguments: '{}' },
    ],
  };
}

test('native session events capture only direct user and final visible assistant text', async () => {
  const calls = [];
  const client = {
    userId: 'alice',
    deviceId: 'mac',
    profile: 'web',
    async ingest(messages) {
      calls.push(messages);
    },
    async flushOutbox() {},
    async shouldRecall() {
      return false;
    },
    async search() {
      return [];
    },
  };
  const { ctx, listeners } = harness();
  apply(ctx, { client });
  const session = { id: 'session-1', header: { cwd: '/repo' } };
  const event = listeners.get('session/event');
  event(session, { type: 'turn/start', data: { turn: 1 }, time: 1000 });
  event(session, { type: 'user/message', data: user('唯一用户输入'), time: 1001 });
  event(session, { type: 'user/message', data: user('注入上下文', 'agent-context'), time: 1002 });
  event(session, { type: 'assistant/message', data: { turn: 1, message: assistant('最终可见答复') }, time: 1003 });
  event(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, time: 1004 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.deepEqual(
    calls[0].map((item) => item.content),
    ['唯一用户输入', '最终可见答复'],
  );
  assert.equal(extractText(assistant('答复')), '答复');
  assert.equal(calls[0][0].source, 'dsh-native-hook');
});

test('pre-step retrieves before downstream admission and appends cited recall message', async () => {
  const order = [];
  const client = {
    userId: 'alice',
    deviceId: 'work',
    profile: 'web',
    force: false,
    async flushOutbox() {
      order.push('flush');
    },
    async shouldRecall() {
      order.push('cooldown');
      return true;
    },
    async search() {
      order.push('search');
      return [
        {
          sessionId: 'old-session',
          deviceId: 'mac',
          role: 'user',
          createdAt: '2026-11-18T08:00:00Z',
          cwd: '/repo',
          content: '以前决定使用 SQLite',
        },
      ];
    },
    async ingest() {},
  };
  const { ctx, listeners } = harness();
  apply(ctx, {
    client,
    messageFactory(input) {
      return { role: 'user', ...input, id: 'recall-1' };
    },
  });
  const direct = user('查一下我们上次决定什么');
  const result = await listeners.get('agent/pre-step')(
    {
      agent: { session: { id: 'current', header: { cwd: '/repo' } } },
      messages: [direct],
      turn: 4,
      step: 1,
    },
    async () => {
      order.push('next');
      return { kind: 'enter', messages: [direct] };
    },
  );
  assert.deepEqual(order, ['flush', 'cooldown', 'search', 'next']);
  assert.equal(result.messages.length, 2);
  assert.equal(result.messages[1].source.kind, 'session-reference');
  assert.equal(result.messages[1].source.form, 'recall');
  assert.match(result.messages[1].content[0].text, /old-session/);
});

test('cooldown state survives a new native hook client', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dsh-memory-test-'));
  try {
    const first = new MemoryClient({
      env: { DSH_MEMORY_STATE_DIR: stateDir, USER: 'alice' },
      stateDir,
      centralUrl: '',
    });
    assert.equal(await first.shouldRecall('session-1', 1), true);
    assert.equal(await first.shouldRecall('session-1', 2), false);
    const second = new MemoryClient({
      env: { DSH_MEMORY_STATE_DIR: stateDir, USER: 'alice' },
      stateDir,
      centralUrl: '',
    });
    assert.equal(await second.shouldRecall('session-1', 2), false);
    assert.equal(await second.shouldRecall('session-1', 4), true);
    const status = JSON.parse(await readFile(join(stateDir, 'cooldowns.json'), 'utf8'));
    assert.equal(status['session-1'], 4);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('central outage queues ingest and local search remains available', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dsh-memory-outbox-'));
  const requests = [];
  try {
    const client = new MemoryClient({
      stateDir,
      centralUrl: 'http://nas:8787',
      token: 'secret-token',
      userId: 'alice',
      deviceId: 'mac',
      fetchImpl: async (url, init) => {
        requests.push({ url, init });
        throw new Error('offline');
      },
      localSearch: async () => [{ sessionId: 'local-old', content: 'local fallback hit', role: 'user' }],
    });
    assert.deepEqual(
      await client.ingest([
        {
          userId: 'body-user',
          deviceId: 'body-device',
          sessionId: 's',
          turnIndex: 1,
          role: 'user',
          content: 'queued text',
        },
      ]),
      { accepted: 0, queued: 1 },
    );
    const outbox = await readFile(join(stateDir, 'outbox.jsonl'), 'utf8');
    assert.match(outbox, /queued text/);
    assert.equal(requests[0].init.headers.authorization, 'Bearer secret-token');
    const hits = await client.search({ query: 'history', sessionId: 'current' });
    assert.equal(hits[0].sessionId, 'local-old');
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('recall trigger keeps ordinary turns out of the network', () => {
  assert.equal(recallReason('请介绍一下 SQLite FTS5'), 'no-signal');
  assert.equal(recallReason('/recall 这个设计的历史'), 'explicit');
});
test('token file selects the authenticated device principal without exposing the token', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dsh-memory-token-'));
  const tokenFile = join(stateDir, 'tokens.json');
  const requests = [];
  try {
    await writeFile(tokenFile, JSON.stringify({ 'token-mac': { userId: 'alice', deviceId: 'mac' } }), { mode: 0o600 });
    const client = new MemoryClient({
      env: {
        DSH_MEMORY_STATE_DIR: stateDir,
        DSH_MEMORY_USER_ID: 'alice',
        DSH_MEMORY_DEVICE_ID: 'mac',
        DSH_MEMORY_CENTRAL_TOKEN_FILE: tokenFile,
      },
      stateDir,
      centralUrl: 'http://nas:8787',
      fetchImpl: async (url, init) => {
        requests.push({ url, init });
        return new Response(JSON.stringify({ hits: [] }), { status: 200 });
      },
    });
    assert.deepEqual(await client.search({ query: 'history', sessionId: 'current' }), []);
    assert.equal(requests[0].init.headers.authorization, 'Bearer token-mac');
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
