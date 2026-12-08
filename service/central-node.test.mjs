import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startCentralServer } from './central-node.mjs';

async function running(options) {
  const value = startCentralServer(options);
  await new Promise((resolve) => value.server.once('listening', resolve));
  const address = value.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { ...value, base: 'http://127.0.0.1:' + port };
}

async function stop(value) {
  await new Promise((resolve) => value.server.close(resolve));
  await value.store.close();
}

function message(sessionId, content, turnIndex = 1) {
  return { sessionId, content, turnIndex, role: 'user', cwd: '/repo', profile: 'web' };
}

test('Node service authenticates, derives principal, scopes, and excludes current session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-node-'));
  const dbPath = join(root, 'memory.sqlite');
  const value = await running({
    dbPath,
    host: '127.0.0.1',
    port: 0,
    tokens: {
      mac: { userId: 'zzl', deviceId: 'mac' },
      other: { userId: 'other', deviceId: 'work' },
    },
  });
  try {
    assert.equal((await fetch(value.base + '/healthz')).status, 200);
    assert.equal((await fetch(value.base + '/v1/search', { method: 'POST', body: '{}' })).status, 401);
    const ingest = await fetch(value.base + '/v1/ingest', {
      method: 'POST',
      headers: { authorization: 'Bearer mac', 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [
          message('old-session', '跨会话记忆 alpha', 1),
          { ...message('current-session', '当前不应被召回 alpha', 2), userId: 'other', deviceId: 'other' },
        ],
      }),
    });
    assert.equal(ingest.status, 202);
    assert.deepEqual(await ingest.json(), { accepted: 2, skipped: 0 });
    const search = await fetch(value.base + '/v1/search', {
      method: 'POST',
      headers: { authorization: 'Bearer mac', 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'alpha', excludeSessionId: 'current-session' }),
    });
    const result = await search.json();
    assert.equal(search.status, 200);
    assert.deepEqual(
      result.hits.map((hit) => [hit.userId, hit.deviceId, hit.sessionId]),
      [['zzl', 'mac', 'old-session']],
    );
    const excluded = await fetch(value.base + '/v1/search', {
      method: 'POST',
      headers: { authorization: 'Bearer mac', 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'alpha', excludeSessionId: 'old-session' }),
    });
    assert.deepEqual(
      (await excluded.json()).hits.map((hit) => hit.sessionId),
      ['current-session'],
    );
    const other = await fetch(value.base + '/v1/search', {
      method: 'POST',
      headers: { authorization: 'Bearer other', 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'alpha' }),
    });
    assert.deepEqual((await other.json()).hits, []);
  } finally {
    await stop(value);
    await rm(root, { recursive: true, force: true });
  }
});

test('Node service keeps CJK FTS and data across restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-node-'));
  const dbPath = join(root, 'memory.sqlite');
  const options = { dbPath, host: '127.0.0.1', port: 0, tokens: { mac: { userId: 'zzl', deviceId: 'mac' } } };
  const first = await running(options);
  try {
    const response = await fetch(first.base + '/v1/ingest', {
      method: 'POST',
      headers: { authorization: 'Bearer mac', 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [message('s1', '中文跨会话决定', 1)] }),
    });
    assert.equal(response.status, 202);
  } finally {
    await stop(first);
  }
  const second = await running(options);
  try {
    const response = await fetch(second.base + '/v1/search', {
      method: 'POST',
      headers: { authorization: 'Bearer mac', 'content-type': 'application/json' },
      body: JSON.stringify({ query: '会话' }),
    });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.hits[0].sessionId, 's1');
  } finally {
    await stop(second);
    await rm(root, { recursive: true, force: true });
  }
});

test('Node service refuses unauthenticated remote bind', () => {
  assert.throws(
    () => startCentralServer({ host: '0.0.0.0', port: 0, dbPath: '/tmp/dsh-memory-node-no-auth.sqlite', tokens: {} }),
    /bearer tokens/,
  );
});
