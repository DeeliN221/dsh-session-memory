import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { createCentralServer } from './central-server';

test('central HTTP auth derives identity from bearer scope', async () => {
  const path = '/tmp/dsh-central-server-test.sqlite';
  rmSync(path, { force: true });
  const { server, store } = createCentralServer({
    dbPath: path,
    host: '127.0.0.1',
    port: 0,
    tokens: {
      'token-mac': { userId: 'zzl', deviceId: 'mac' },
      'token-other': { userId: 'other', deviceId: 'work' },
    },
  });
  const base = 'http://127.0.0.1:' + server.port;
  try {
    expect((await fetch(base + '/healthz')).status).toBe(200);
    expect(
      (await fetch(base + '/v1/search', { method: 'POST', body: JSON.stringify({ query: 'secret' }) })).status,
    ).toBe(401);
    const ingest = await fetch(base + '/v1/ingest', {
      method: 'POST',
      headers: { authorization: 'Bearer token-mac', 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [
          {
            userId: 'other',
            deviceId: 'other',
            sessionId: 's1',
            turnIndex: 1,
            role: 'user',
            content: 'secret decision',
            cwd: '/repo',
          },
        ],
      }),
    });
    expect(ingest.status).toBe(202);
    const search = await fetch(base + '/v1/search', {
      method: 'POST',
      headers: { authorization: 'Bearer token-mac', 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'secret', userId: 'other', limit: 5 }),
    });
    expect(search.status).toBe(200);
    const result = (await search.json()) as { hits: { userId: string; deviceId: string }[] };
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]?.userId).toBe('zzl');
    expect(result.hits[0]?.deviceId).toBe('mac');
    const other = await fetch(base + '/v1/search', {
      method: 'POST',
      headers: { authorization: 'Bearer token-other', 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'secret' }),
    });
    expect(((await other.json()) as { hits: unknown[] }).hits).toHaveLength(0);
  } finally {
    server.stop(true);
    store.close();
    rmSync(path, { force: true });
  }
});

test('remote central bind requires authentication configuration', () => {
  expect(() => createCentralServer({ dbPath: '/tmp/dsh-central-no-auth.sqlite', host: '0.0.0.0', port: 0 })).toThrow(
    /bearer/,
  );
  rmSync('/tmp/dsh-central-no-auth.sqlite', { force: true });
});
