import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { CentralStore } from './central-index';

function message(overrides: Partial<Parameters<CentralStore['ingest']>[0][number]> = {}) {
  return {
    userId: 'zzl',
    deviceId: 'mac',
    profile: 'web',
    sessionId: 's1',
    turnIndex: 1,
    role: 'user' as const,
    content: '我们决定把会话索引放到 NAS',
    cwd: '/projects/demo',
    source: 'dsh-native-hook',
    ...overrides,
  };
}

test('central store is idempotent, CJK searchable, and durable across restart', () => {
  const path = '/tmp/dsh-central-index-test.sqlite';
  rmSync(path, { force: true });
  let store = new CentralStore(path);
  expect(store.ingest([message()])).toEqual({ accepted: 1, skipped: 0 });
  expect(store.ingest([message()])).toEqual({ accepted: 0, skipped: 1 });
  const hits = store.search('会话索引', { userId: 'zzl' });
  expect(hits.length).toBe(1);
  expect(hits[0]?.deviceId).toBe('mac');
  expect(hits[0]?.sessionId).toBe('s1');
  store.close();

  store = new CentralStore(path);
  expect(store.search('会话索引', { userId: 'zzl' })[0]?.content).toContain('会话索引');
  store.close();
  rmSync(path, { force: true });
});

test('search enforces principal, repository, and current-session boundaries', () => {
  const path = '/tmp/dsh-central-scope-test.sqlite';
  rmSync(path, { force: true });
  const store = new CentralStore(path);
  store.ingest([
    message({ sessionId: 'current', content: 'shared project decision', cwd: '/projects/demo' }),
    message({ sessionId: 'old', content: 'shared project decision from old session', cwd: '/projects/demo' }),
    message({
      userId: 'other',
      deviceId: 'work',
      sessionId: 'other',
      content: 'shared project decision other user',
      cwd: '/projects/demo',
    }),
    message({ sessionId: 'outside', content: 'shared project decision outside repo', cwd: '/other' }),
  ]);
  const hits = store.search('shared project decision', {
    userId: 'zzl',
    cwd: '/projects/demo',
    excludeSessionId: 'current',
  });
  expect(hits.map((hit) => hit.sessionId)).toEqual(['old']);
  store.close();
  rmSync(path, { force: true });
});

test('FTS failures surface instead of falling back to LIKE', () => {
  const path = '/tmp/dsh-central-fts-error-test.sqlite';
  rmSync(path, { force: true });
  const store = new CentralStore(path);
  store.ingest([message({ content: 'alpha beta' })]);
  store.db.exec('DROP TABLE messages_fts');
  expect(() => store.search('alpha', { userId: 'zzl' })).toThrow();
  store.close();
  rmSync(path, { force: true });
});
