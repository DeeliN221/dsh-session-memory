import { describe, expect, test } from 'bun:test';
import { recallTrigger } from './recall';

describe('DSH recall trigger', () => {
  test('triggers for historical references', () => {
    expect(recallTrigger({ message: '查一下我们上次为什么改这个方案' })).toBe('history-signal');
    expect(recallTrigger({ message: 'Where did we leave off?' })).toBe('history-signal');
  });
  test('skips ordinary and low-signal turns', () => {
    expect(recallTrigger({ message: '请介绍一下 SQLite FTS5' })).toBe('no-signal');
    expect(recallTrigger({ message: '继续' })).toBe('no-signal');
    expect(recallTrigger({ message: '' })).toBe('empty-message');
  });
  test('force bypasses detection and cooldown', () => {
    expect(recallTrigger({ message: '这个设计怎么样？', force: true, turnIndex: 4, lastRecallTurn: 3 })).toBe(
      'explicit',
    );
  });
  test('cooldown suppresses repeated lookups', () => {
    expect(recallTrigger({ message: '继续上次的讨论', turnIndex: 4, lastRecallTurn: 2 })).toBe('cooldown');
    expect(recallTrigger({ message: '继续上次的讨论', turnIndex: 5, lastRecallTurn: 2 })).toBe('history-signal');
  });
});
