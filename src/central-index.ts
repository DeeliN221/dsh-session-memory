import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';

export interface CentralMessage {
  userId: string; deviceId: string; profile?: string; sessionId: string; turnIndex: number;
  role: 'user' | 'assistant'; content: string; cwd?: string; createdAt?: string; source?: string;
}
export interface CentralSearchHit extends CentralMessage { id: string; score: number; }
function keyFor(message: CentralMessage): string { return createHash('sha256').update(JSON.stringify([message.userId, message.deviceId, message.profile ?? '', message.sessionId, message.turnIndex, message.role, message.content])).digest('hex'); }

export class CentralStore {
  readonly db: Database;
  constructor(path: string) {
    this.db = new Database(path, { create: true });
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;');
    this.db.exec("CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, source_key TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL, device_id TEXT NOT NULL, profile TEXT NOT NULL DEFAULT '', session_id TEXT NOT NULL, turn_index INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, cwd TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, source TEXT NOT NULL DEFAULT ''); CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(message_id UNINDEXED, content, user_id UNINDEXED, device_id UNINDEXED, session_id UNINDEXED);");
  }
  close(): void { this.db.close(); }
  ingest(messages: CentralMessage[]): { accepted: number; skipped: number } {
    const insert = this.db.query('INSERT OR IGNORE INTO messages (id, source_key, user_id, device_id, profile, session_id, turn_index, role, content, cwd, created_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const fts = this.db.query('INSERT INTO messages_fts (message_id, content, user_id, device_id, session_id) VALUES (?, ?, ?, ?, ?)');
    let accepted = 0;
    const run = this.db.transaction((items: CentralMessage[]) => { for (const message of items) { const content = message.content.trim(); if (!content || !message.userId || !message.deviceId || !message.sessionId) continue; const sourceKey = keyFor({...message, content}); const id = sourceKey.slice(0, 24); const result = insert.run(id, sourceKey, message.userId, message.deviceId, message.profile ?? '', message.sessionId, message.turnIndex, message.role, content, message.cwd ?? '', message.createdAt ?? new Date().toISOString(), message.source ?? ''); if (result.changes > 0) { fts.run(id, content, message.userId, message.deviceId, message.sessionId); accepted++; } } });
    run(messages); return { accepted, skipped: messages.length - accepted };
  }
  search(query: string, options: { userId?: string; limit?: number } = {}): CentralSearchHit[] {
    const clean = query.trim(); if (!clean) return []; const limit = Math.max(1, Math.min(20, options.limit ?? 5)); const args: any[] = [clean]; let sql = 'SELECT m.*, bm25(f) AS score FROM messages_fts f JOIN messages m ON m.id = f.message_id WHERE f.content MATCH ?'; if (options.userId) { sql += ' AND m.user_id = ?'; args.push(options.userId); } sql += ' ORDER BY score LIMIT ?'; args.push(limit);
    try { return this.db.query(sql).all(...args).map((row: any) => this.row(row)); } catch { const likeArgs: any[] = ['%' + clean + '%']; let likeSql = 'SELECT m.*, 0 AS score FROM messages m WHERE m.content LIKE ?'; if (options.userId) { likeSql += ' AND m.user_id = ?'; likeArgs.push(options.userId); } likeSql += ' ORDER BY m.created_at DESC LIMIT ?'; likeArgs.push(limit); return this.db.query(likeSql).all(...likeArgs).map((row: any) => this.row(row)); }
  }
  private row(row: any): CentralSearchHit { return { id: row.id, userId: row.user_id, deviceId: row.device_id, profile: row.profile, sessionId: row.session_id, turnIndex: row.turn_index, role: row.role, content: row.content, cwd: row.cwd, createdAt: row.created_at, source: row.source, score: Number(row.score ?? 0) }; }
}
