import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCentralServer } from './central-node.mjs';

test('authenticated event contract isolates user/device/profile/seq/time and same-named workspaces', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'scoped-central-'));
  const tokens = {
    mac: { userId: 'u', deviceId: 'mac' },
    work: { userId: 'u', deviceId: 'work' },
    other: { userId: 'v', deviceId: 'mac' },
  };
  const running = startCentralServer({ host: '127.0.0.1', port: 0, dbPath: dir + '/index.sqlite', tokens });
  await new Promise((r) => running.server.once('listening', r));
  t.after(async () => {
    await new Promise((r) => running.server.close(r));
    await running.store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + running.server.address().port;
  async function post(token, path, body) {
    const r = await fetch(url + path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, ...(await r.json()) };
  }
  const msg = {
    sessionId: 'collision',
    turnIndex: 1,
    seq: 7,
    profile: 'test',
    role: 'user',
    content: '星云 Nebula',
    cwd: '/same',
    createdAt: '2026-11-20T00:00:00Z',
    source: 'dsh-native-event',
  };
  for (const token of Object.keys(tokens))
    assert.equal(
      (await post(token, '/v1/ingest', { messages: [{ ...msg, userId: 'spoof', deviceId: 'spoof' }] })).accepted,
      1,
    );
  assert.equal((await post('mac', '/v1/ingest', { messages: [{ ...msg, content: 'changed retry' }] })).accepted, 0);
  assert.equal((await post('mac', '/v1/ingest', { messages: [{ ...msg, seq: 8 }] })).accepted, 1);
  const q = {
    query: 'Nebula',
    contractVersion: 1,
    profile: 'test',
    scope: 'workspace',
    workspaceScopes: [{ deviceId: 'mac', cwd: '/same' }],
  };
  let r = await post('mac', '/v1/search', q);
  assert.equal(r.hits.length, 2);
  assert(r.hits.every((h) => h.userId === 'u' && h.deviceId === 'mac' && [7, 8].includes(h.seq)));
  assert.equal((await post('mac', '/v1/search', { ...q, query: '星云' })).hits.length, 2);
  assert.equal((await post('mac', '/v1/search', { ...q, from: '2026-11-21T00:00:00Z' })).hits.length, 0);
  assert.equal((await post('mac', '/v1/search', { ...q, profile: 'foreign' })).hits.length, 0);
  r = await post('mac', '/v1/search', { ...q, scope: 'all', excludeSessionId: 'collision', excludeDeviceId: 'work' });
  assert.equal(r.hits.length, 1);
  assert.equal(r.hits[0].deviceId, 'work');
  assert.equal((await post('other', '/v1/search', q)).hits.length, 1);
  assert.equal(
    (await post('mac', '/v1/search', { ...q, workspaceScopes: [{ deviceId: 'mac', cwd: '/other' }] })).hits.length,
    0,
  );
  const all = { ...q, scope: 'all', limit: 1 };
  const first = (await post('mac', '/v1/search', all)).hits[0].deviceId;
  const other = first === 'mac' ? 'work' : 'mac';
  const filtered = await post('mac', '/v1/search', { ...all, deviceIds: [other] });
  assert.deepEqual(filtered.hits.map((hit) => hit.deviceId), [other]);
  assert.deepEqual((await post('mac', '/v1/search', { ...q, deviceIds: ['work'] })).hits, []);
  for (const deviceIds of [[], [''], ['mac', 1], 'mac', Array(33).fill('mac')]) {
    assert.equal((await post('mac', '/v1/search', { ...all, deviceIds })).status, 400);
  }
  const messages = Array.from({ length: 20 }, (_, i) => ({
    ...msg, seq: 20 + i, content: 'word '.repeat(1400) + 'Comet',
  }));
  assert.equal((await post('work', '/v1/ingest', { messages })).accepted, 20);
  const long = await post('mac', '/v1/search', { ...all, query: 'Comet', limit: 20, deviceIds: ['work'] });
  assert.equal(long.hits.length, 20);
  assert(long.hits.every((hit) => hit.content.includes('Comet')));
  assert(Buffer.byteLength(JSON.stringify(long)) < 128 * 1024);
  assert.equal((await post('bad', '/v1/search', q)).status, 401);
  assert.equal((await post('mac', '/v1/search', { ...q, workspaceScopes: undefined })).status, 400);
});

test('central queue is bounded and CPU-intensive SQLite runs off the HTTP event loop', async (t) => {
  const { AsyncCentralStore } = await import('./central-worker.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'central-worker-'));
  const store = new AsyncCentralStore(dir + '/central.sqlite');
  t.after(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const messages = Array.from({ length: 2000 }, (_, i) => ({
    userId: 'u',
    deviceId: 'mac',
    profile: 'p',
    sessionId: 's' + i,
    seq: 1,
    turnIndex: 1,
    role: 'user',
    content: 'worker responsiveness Nebula ' + i,
    cwd: '/p',
    createdAt: '2026-11-20T00:00:00Z',
  }));
  let ticks = 0;
  const interval = setInterval(() => ticks++, 1);
  await store.ingest(messages);
  const requests = Array.from({ length: 70 }, () => store.search('Nebula', { userId: 'u', limit: 20 }));
  const results = await Promise.allSettled(requests);
  clearInterval(interval);
  assert(ticks > 0);
  assert(results.some((r) => r.status === 'fulfilled'));
  assert(results.some((r) => r.status === 'rejected' && /queue full/.test(r.reason.message)));
});
