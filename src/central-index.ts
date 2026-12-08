import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { cjkIndexText, cjkQuery, cjkSnippet, hasCjk } from './cjk';

export interface CentralMessage {
  userId: string;
  deviceId: string;
  profile?: string;
  sessionId: string;
  turnIndex: number;
  role: 'user' | 'assistant';
  content: string;
  cwd?: string;
  createdAt?: string;
  source?: string;
}

export interface CentralSearchHit extends CentralMessage {
  id: string;
  score: number;
}

export interface CentralSearchOptions {
  userId?: string;
  deviceIds?: string[];
  profile?: string;
  excludeSessionId?: string;
  cwd?: string;
  limit?: number;
}

const MAX_CONTENT_CHARS = 32_000;
const MAX_QUERY_CHARS = 1_200;
const MAX_DEVICE_FILTERS = 32;

function keyFor(message: CentralMessage): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        message.userId,
        message.deviceId,
        message.profile ?? '',
        message.sessionId,
        message.turnIndex,
        message.role,
        message.content,
      ]),
    )
    .digest('hex');
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string'
    ? value
        .replace(/\u0000/g, '')
        .trim()
        .slice(0, max)
    : '';
}

function searchTerms(query: string): string[] {
  return [...query.normalize('NFKC').matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
    .map((match) => match[0]!.slice(0, 120))
    .filter(Boolean)
    .slice(0, 32);
}

function safeLimit(value: number | undefined): number {
  return Math.max(1, Math.min(20, Number.isSafeInteger(value) ? value! : 5));
}

function normalizedRoot(cwd: string): string {
  const value = cwd.trim().replace(/[\\]+/g, '/').replace(/\/+$/, '');
  return value || '/';
}

function rowToHit(row: any): CentralSearchHit {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    deviceId: String(row.device_id),
    profile: String(row.profile ?? ''),
    sessionId: String(row.session_id),
    turnIndex: Number(row.turn_index),
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: String(row.content),
    cwd: String(row.cwd ?? ''),
    createdAt: String(row.created_at),
    source: String(row.source ?? ''),
    score: Number(row.score ?? 0),
  };
}

export class CentralStore {
  readonly db: Database;

  constructor(path: string) {
    this.db = new Database(path, { create: true });
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        source_key TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        profile TEXT NOT NULL DEFAULT '',
        session_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        cwd TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS messages_user_session_idx ON messages(user_id, session_id, turn_index);
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        message_id UNINDEXED,
        content,
        user_id UNINDEXED,
        device_id UNINDEXED,
        session_id UNINDEXED
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_cjk_fts USING fts5(message_id UNINDEXED, cjk);
      CREATE TABLE IF NOT EXISTS messages_cjk_indexed (message_id TEXT PRIMARY KEY);
    `);
    this.backfillCjkIndex();
  }

  close(): void {
    this.db.close();
  }

  ingest(messages: CentralMessage[]): { accepted: number; skipped: number } {
    let accepted = 0;
    let skipped = 0;
    const insert = this.db.query(
      'INSERT OR IGNORE INTO messages (id, source_key, user_id, device_id, profile, session_id, turn_index, role, content, cwd, created_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const fts = this.db.query(
      'INSERT INTO messages_fts (message_id, content, user_id, device_id, session_id) VALUES (?, ?, ?, ?, ?)',
    );
    const cjk = this.db.query('INSERT INTO messages_cjk_fts (message_id, cjk) VALUES (?, ?)');
    const markCjk = this.db.query('INSERT OR IGNORE INTO messages_cjk_indexed (message_id) VALUES (?)');

    const run = this.db.transaction((items: CentralMessage[]) => {
      for (const message of items) {
        const userId = cleanText(message.userId, 160);
        const deviceId = cleanText(message.deviceId, 160);
        const sessionId = cleanText(message.sessionId, 256);
        const content = cleanText(message.content, MAX_CONTENT_CHARS);
        const profile = cleanText(message.profile, 160);
        const cwd = cleanText(message.cwd, 2_000);
        const source = cleanText(message.source, 160);
        const turnIndex = Number(message.turnIndex);
        if (!userId || !deviceId || !sessionId || !content || !Number.isSafeInteger(turnIndex) || turnIndex < 0) {
          skipped++;
          continue;
        }
        if (message.role !== 'user' && message.role !== 'assistant') {
          skipped++;
          continue;
        }
        const normalized = { ...message, userId, deviceId, sessionId, content, profile, cwd, source, turnIndex };
        const sourceKey = keyFor(normalized);
        const id = sourceKey.slice(0, 24);
        const result = insert.run(
          id,
          sourceKey,
          userId,
          deviceId,
          profile,
          sessionId,
          turnIndex,
          message.role,
          content,
          cwd,
          message.createdAt ?? new Date().toISOString(),
          source,
        );
        if (result.changes === 0) {
          skipped++;
          continue;
        }
        fts.run(id, content, userId, deviceId, sessionId);
        const cjkText = cjkIndexText(content);
        if (cjkText) cjk.run(id, cjkText);
        markCjk.run(id);
        accepted++;
      }
    });
    run(messages);
    return { accepted, skipped };
  }

  search(query: string, options: CentralSearchOptions = {}): CentralSearchHit[] {
    const clean = cleanText(query, MAX_QUERY_CHARS);
    if (!clean) return [];
    const terms = searchTerms(clean);
    if (terms.length === 0) return [];
    const limit = safeLimit(options.limit);
    const conditions: string[] = [];
    const conditionArgs: unknown[] = [];
    if (options.userId) {
      conditions.push('m.user_id = ?');
      conditionArgs.push(options.userId);
    }
    const devices = (options.deviceIds ?? []).filter(Boolean).slice(0, MAX_DEVICE_FILTERS);
    if (devices.length > 0) {
      conditions.push(`m.device_id IN (${devices.map(() => '?').join(', ')})`);
      conditionArgs.push(...devices);
    }
    if (options.profile) {
      conditions.push('m.profile = ?');
      conditionArgs.push(options.profile);
    }
    if (options.excludeSessionId) {
      conditions.push('m.session_id <> ?');
      conditionArgs.push(options.excludeSessionId);
    }
    if (options.cwd) {
      const root = normalizedRoot(options.cwd);
      conditions.push(root === '/' ? "(m.cwd = '/' OR m.cwd LIKE '/%')" : '(m.cwd = ? OR m.cwd LIKE ?)');
      if (root !== '/') conditionArgs.push(root, root + '/%');
    }
    const where = conditions.length > 0 ? ' AND ' + conditions.join(' AND ') : '';
    const hits = new Map<string, CentralSearchHit>();
    const primaryQuery = terms
      .map((term) => `"${term.replace(/"/g, '')}"`)
      .filter(Boolean)
      .join(' OR ');
    if (primaryQuery) {
      const rows = this.db
        .query(
          `SELECT m.*, bm25(messages_fts) AS score
         FROM messages_fts JOIN messages m ON m.id = messages_fts.message_id
         WHERE messages_fts MATCH ?${where}`,
        )
        .all(primaryQuery, ...(conditionArgs as any[])) as any[];
      for (const row of rows) hits.set(String(row.id), rowToHit(row));
    }
    const cjkMatch = cjkQuery(terms);
    if (cjkMatch) {
      const rows = this.db
        .query(
          `SELECT m.*, bm25(messages_cjk_fts) AS score
         FROM messages_cjk_fts JOIN messages m ON m.id = messages_cjk_fts.message_id
         WHERE messages_cjk_fts MATCH ?${where}`,
        )
        .all(cjkMatch, ...(conditionArgs as any[])) as any[];
      for (const row of rows) {
        const hit = rowToHit(row);
        const previous = hits.get(hit.id);
        if (!previous || hit.score < previous.score) hits.set(hit.id, hit);
      }
    }
    return [...hits.values()]
      .sort((a, b) => a.score - b.score || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
      .slice(0, limit)
      .map((hit) => (hasCjk(hit.content) ? { ...hit, content: cjkSnippet(hit.content, terms) } : hit));
  }

  private backfillCjkIndex(): void {
    const rows = this.db
      .query(
        `SELECT m.id, m.content FROM messages m
       LEFT JOIN messages_cjk_indexed i ON i.message_id = m.id
       WHERE i.message_id IS NULL`,
      )
      .all() as { id: string; content: string }[];
    if (rows.length === 0) return;
    const insert = this.db.query('INSERT INTO messages_cjk_fts (message_id, cjk) VALUES (?, ?)');
    const mark = this.db.query('INSERT OR IGNORE INTO messages_cjk_indexed (message_id) VALUES (?)');
    const run = this.db.transaction((items: { id: string; content: string }[]) => {
      for (const row of items) {
        const value = cjkIndexText(row.content);
        if (value) insert.run(row.id, value);
        mark.run(row.id);
      }
    });
    run(rows);
  }
}
