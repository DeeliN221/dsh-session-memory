import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryClient } from '../lib/memory.js';
import { apply } from '../lib/index.js';
test('shared capture is durable and idempotent across restart without dropping failed turns or recursing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'memory-shared-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = {
    stateDir: dir,
    userId: 'u',
    deviceId: 'mac',
    profile: 'test',
    retrievalMode: 'shared',
    centralUrl: '',
  };
  const client = new MemoryClient(options),
    listeners = new Map();
  const hook = apply(
    {
      on(n, h) {
        listeners.set(n, h);
      },
      inject() {},
    },
    { client },
  );
  const events = [];
  const session = { id: 's', header: { cwd: '/repo' }, snapshotEvents: (from) => events.filter((e) => e.seq >= from) };
  const emit = (seq, kind, text) => {
    const event = {
      seq,
      time: seq + 100,
      type: 'user/message',
      data: { role: 'user', source: { kind }, content: [{ type: 'text', text }] },
    };
    events.push(event);
    listeners.get('session/event')(session, event);
  };
  emit(1, 'user', 'first unfinished');
  emit(1, 'user', 'first unfinished');
  emit(2, 'session-reference', 'injected history');
  await hook.settle();
  let out = await readFile(client.stateDir + '/outbox.jsonl', 'utf8');
  assert.equal(out.trim().split('\n').length, 1);
  assert(!out.includes('injected'));
  const next = new MemoryClient(options);
  await next.capture({
    userId: 'u',
    deviceId: 'mac',
    profile: 'test',
    sessionId: 's',
    seq: 1,
    role: 'user',
    content: 'first unfinished',
  });
  assert.equal(await readFile(client.stateDir + '/outbox.jsonl', 'utf8'), out);
  assert.equal(await client.shouldRecall('s', 1, true), true);
  assert.equal(await client.shouldRecall('s', 1, true), false);
});
test('ordinary and repeated pre-step invoke zero automatic queries', async () => {
  const listeners = new Map();
  let queries = 0;
  const client = {
    force: false,
    async shouldRecall() {
      return true;
    },
    async flushOutbox() {},
    async search() {
      queries++;
      return [];
    },
  };
  apply(
    {
      on(n, h) {
        listeners.set(n, h);
      },
    },
    { client },
  );
  const payload = {
    agent: { session: { id: 's', header: { cwd: '/repo' } } },
    turn: 1,
    step: 1,
    messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Explain SQLite FTS' }] }],
  };
  const next = async () => ({ kind: 'enter', messages: [] });
  await listeners.get('agent/pre-step')(payload, next);
  payload.step = 2;
  payload.messages[0].content[0].text = '/recall previous';
  await listeners.get('agent/pre-step')(payload, next);
  assert.equal(queries, 0);
});

test('native archive replay recovers missed events after restart and queue failure without advancing past gaps', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'memory-replay-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = {
    stateDir: dir,
    userId: 'u',
    deviceId: 'mac',
    profile: 'test',
    retrievalMode: 'shared',
    centralUrl: '',
  };
  const events = [1, 2, 3].map((seq) => ({
    seq,
    time: 100 + seq,
    type: 'user/message',
    data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'native ' + seq }] },
  }));
  const { NativeCapture } = await import('../lib/capture.js');
  const query = {
    listSessions: async () => [{ header: { id: 's' } }],
    readSession: async () => ({ session: { id: 's', cwd: '/repo' }, events, inheritedEventCount: 0 }),
  };
  const ctx = { get: (name) => (name === 'sessionQuery' ? query : undefined) };
  const first = new MemoryClient(options);
  const enqueue = first.enqueue.bind(first);
  first.enqueue = async () => {
    throw Object.assign(new Error('full'), { code: 'OUTBOX_FULL' });
  };
  const capture = new NativeCapture(ctx, first, { warn() {} });
  await capture.replay(query);
  assert.equal(await first.captureCursor('s'), -1);
  assert.equal(capture.failed.size, 1);
  first.enqueue = enqueue;
  capture.retry();
  await capture.settle();
  assert.equal(await first.captureCursor('s'), 3);
  events.push({ ...events[2], seq: 4 });
  const second = new MemoryClient(options);
  const restarted = new NativeCapture(ctx, second, { warn() {} });
  await restarted.replay(query);
  const rows = (await readFile(second.stateDir + '/outbox.jsonl', 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    rows.map((r) => r.message.seq),
    [1, 2, 3, 4],
  );
  await restarted.replay(query);
  assert.equal((await second.readOutbox()).length, 4);
});

test('real outbox limit and corrupt storage never discard rows or advance checkpoints', async (t) => {
  const { writeFile, mkdir } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'memory-cap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = {
    stateDir: dir,
    userId: 'u',
    deviceId: 'mac',
    profile: 'test',
    retrievalMode: 'shared',
    centralUrl: '',
  };
  const client = new MemoryClient(config),
    other = new MemoryClient({ ...config, deviceId: 'work' });
  assert.notEqual(client.stateDir, other.stateDir);
  const rows = Array.from({ length: 2000 }, (_, i) => ({
    userId: 'u',
    deviceId: 'mac',
    profile: 'test',
    sessionId: 's',
    seq: i,
    role: 'user',
    content: 'bounded ' + i,
  }));
  await client.enqueue(rows);
  const path = client.stateDir + '/outbox.jsonl';
  const before = await readFile(path, 'utf8');
  await assert.rejects(client.capture({ ...rows[0], seq: 2001 }), /outbox full/);
  assert.equal(await client.captureCursor('s'), -1);
  assert.equal(await readFile(path, 'utf8'), before);
  await writeFile(path, '{broken json\n');
  await assert.rejects(client.enqueue([rows[0]]), SyntaxError);
  assert.equal(await readFile(path, 'utf8'), '{broken json\n');
  await mkdir(other.stateDir, { recursive: true });
  await writeFile(other.stateDir + '/capture-checkpoints.json', 'bad');
  await assert.rejects(other.captureCursor('s'), SyntaxError);
});

test('capture retry memory is bounded and overflow replays after the sink recovers', async () => {
  const { NativeCapture } = await import('../lib/capture.js');
  let fail = true;
  const seen = new Set();
  const headers = Array.from({ length: 4 }, (_, i) => ({ id: 's' + i, cwd: '/repo' }));
  const query = {
    listSessions: async () => headers.map((header) => ({ header })),
    readSession: async (id) => ({
      session: headers.find((h) => h.id === id),
      events: [
        {
          seq: 1,
          time: 100,
          type: 'user/message',
          data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'replay' }] },
        },
      ],
    }),
  };
  const client = {
    userId: 'u',
    deviceId: 'mac',
    profile: 'p',
    lock: Promise.resolve(),
    captureCursor: async () => -1,
    captureBatch: async (rows) => {
      if (fail) throw Error('blocked');
      for (const row of rows) seen.add(row.sessionId);
    },
  };
  const capture = new NativeCapture({ get: (n) => (n === 'sessionQuery' ? query : undefined) }, client, { warn() {} });
  capture.limit = 2;
  await capture.replay(query);
  assert.equal(capture.failed.size, 2);
  assert.equal(capture.replayNeeded, true);
  fail = false;
  capture.retry();
  await capture.replayTask;
  await capture.settle();
  assert.equal(seen.size, 4);
  assert.equal(capture.failed.size, 0);
  await capture.close();
});

test('explicit device search can attach and detach without changing legacy capture or recall', async () => {
  const identity = { userId: 'u', deviceId: 'laptop', profile: 'test' };
  const client = new MemoryClient({ ...identity, retrievalMode: 'legacy', centralUrl: 'https://example.test', token: 'test' });
  let attach, cleanup, remote;
  const ctx = {
    on() {},
    inject(names, run) {
      if (names.includes('sessionRetrieval')) attach = run;
    },
  };
  apply(ctx, { client });
  const service = {
    version: 1,
    identity,
    registerRemote(adapter) {
      remote = adapter;
      return () => { remote = null; };
    },
  };
  const inject = (sessionRetrieval) => attach({ sessionRetrieval, effect: (fn) => { cleanup = fn(); } });
  inject(service);
  assert.equal(remote, undefined);
  service.crossDevice = true;
  inject({ ...service, identity: { ...identity, profile: 'other' } });
  assert.equal(remote, undefined);
  inject(service);
  assert.deepEqual(remote.identity, identity);
  let sent;
  client.post = async (path, body) => {
    sent = body;
    return { version: 1, hits: [] };
  };
  await remote.search({ scope: 'all', query: 'hello', devices: new Set(['laptop']) });
  assert.deepEqual(sent.deviceIds, ['laptop']);
  assert.equal(client.retrievalMode, 'legacy');
  cleanup();
  assert.equal(remote, null);
  assert.equal(client.retrieval, null);
});
