import { AsyncCentralStore } from './central-worker.mjs';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const MAX_CONTENT_CHARS = 32_000;
const MAX_QUERY_CHARS = 1_200;
const MAX_DEVICE_FILTERS = 32;
const MAX_BODY_BYTES = 512 * 1024;
const MAX_MESSAGES = 100;
const SCRIPT = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u30FC]/u;
const LETTER = /[\p{L}\p{N}\p{M}]/u;

function cleanText(value, max) {
  return typeof value === 'string'
    ? value
        .replace(/\u0000/g, '')
        .trim()
        .slice(0, max)
    : '';
}

function hasCjk(text) {
  return SCRIPT.test(text);
}

function segment(text) {
  const out = [];
  let separated = true;
  for (const ch of text.normalize('NFKC')) {
    const isLetter = LETTER.test(ch);
    if (!isLetter) {
      separated = true;
      continue;
    }
    const cjk = SCRIPT.test(ch);
    const last = out[out.length - 1];
    if (last && !separated && last.cjk === cjk) last.text += ch;
    else out.push({ cjk, text: ch, glued: !separated && Boolean(last) });
    separated = false;
  }
  return out;
}

function touchesCjk(segments, i) {
  const prev = segments[i - 1];
  const next = segments[i + 1];
  return (prev && prev.cjk && segments[i].glued) || (next && next.cjk && next.glued);
}

function cjkIndexText(text) {
  if (!hasCjk(text)) return '';
  const tokens = [];
  const tails = new Set();
  const segments = segment(text);
  for (const [i, seg] of segments.entries()) {
    if (!seg.cjk) {
      if (touchesCjk(segments, i)) tokens.push(seg.text);
      continue;
    }
    const chars = [...seg.text];
    if (chars.length === 1) tokens.push(seg.text);
    else {
      for (let j = 0; j + 1 < chars.length; j++) tokens.push(chars[j] + chars[j + 1]);
      tails.add(chars[chars.length - 1]);
    }
  }
  return [...tokens, ...tails].join(' ');
}

function cjkTerm(term) {
  const clean = term.replace(/["']/g, '').trim();
  if (!clean) return '';
  if (!hasCjk(clean)) return '"' + clean + '"';
  const parts = [];
  for (const seg of segment(clean)) {
    if (!seg.cjk) {
      if (seg.glued) parts.push('"' + seg.text + '"');
      continue;
    }
    const chars = [...seg.text];
    if (chars.length === 1) parts.push('"' + seg.text + '"*');
    else
      parts.push(
        '"' +
          chars
            .slice(0, -1)
            .map((ch, i) => ch + chars[i + 1])
            .join(' ') +
          '"',
      );
  }
  return parts.length === 1 ? parts[0] : parts.length ? '(' + parts.join(' AND ') + ')' : '';
}

function cjkQuery(terms) {
  return terms.map(cjkTerm).filter(Boolean).join(' OR ');
}

function searchSnippet(text, terms) {
  const hay = text.toLowerCase();
  let at = -1;
  for (const term of terms) {
    const index = term ? hay.indexOf(term.toLowerCase()) : -1;
    if (index >= 0 && (at < 0 || index < at)) at = index;
  }
  let start = Math.max(0, at - 25);
  let end = Math.min(text.length, start + 100);
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(start))) start--;
  if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end++;
  return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
}

function searchTerms(query) {
  return [...query.normalize('NFKC').matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
    .map((match) => match[0].slice(0, 120))
    .filter(Boolean)
    .slice(0, 32);
}

function normalizedRoot(cwd) {
  const value = cwd.trim().replace(/[\\]+/g, '/').replace(/\/+$/, '');
  return value || '/';
}

function sourceKey(message) {
  const identity = [message.userId, message.deviceId, message.profile || '', message.sessionId];
  return createHash('sha256')
    .update(
      JSON.stringify(
        Number.isSafeInteger(message.seq)
          ? [...identity, message.seq]
          : [...identity, message.turnIndex, message.role, message.content],
      ),
    )
    .digest('hex');
}

function rowToHit(row) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    deviceId: String(row.device_id),
    profile: String(row.profile || ''),
    sessionId: String(row.session_id),
    seq: row.seq == null ? null : Number(row.seq),
    time: Date.parse(String(row.created_at)),
    turnIndex: Number(row.turn_index),
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: String(row.content),
    cwd: String(row.cwd || ''),
    createdAt: String(row.created_at || ''),
    source: String(row.source || ''),
    score: Number(row.score || 0),
  };
}

export class NodeCentralStore {
  constructor(path) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, source_key TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL, device_id TEXT NOT NULL, profile TEXT NOT NULL DEFAULT '', session_id TEXT NOT NULL, turn_index INTEGER NOT NULL, role TEXT NOT NULL CHECK (role IN ('user', 'assistant')), content TEXT NOT NULL, cwd TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, source TEXT NOT NULL DEFAULT ''); CREATE INDEX IF NOT EXISTS messages_user_session_idx ON messages(user_id, session_id, turn_index); CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(message_id UNINDEXED, content, user_id UNINDEXED, device_id UNINDEXED, session_id UNINDEXED); CREATE VIRTUAL TABLE IF NOT EXISTS messages_cjk_fts USING fts5(message_id UNINDEXED, cjk); CREATE TABLE IF NOT EXISTS messages_cjk_indexed (message_id TEXT PRIMARY KEY);",
    );
    if (
      !this.db
        .prepare('PRAGMA table_info(messages)')
        .all()
        .some((c) => c.name === 'seq')
    )
      this.db.exec('ALTER TABLE messages ADD COLUMN seq INTEGER');
    this.backfillCjkIndex();
  }

  close() {
    this.db.close();
  }

  ingest(messages) {
    let accepted = 0;
    let skipped = 0;
    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO messages (id, source_key, user_id, device_id, profile, session_id, turn_index, role, content, cwd, created_at, source, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const fts = this.db.prepare(
      'INSERT INTO messages_fts (message_id, content, user_id, device_id, session_id) VALUES (?, ?, ?, ?, ?)',
    );
    const cjk = this.db.prepare('INSERT INTO messages_cjk_fts (message_id, cjk) VALUES (?, ?)');
    const markCjk = this.db.prepare('INSERT OR IGNORE INTO messages_cjk_indexed (message_id) VALUES (?)');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const message of Array.isArray(messages) ? messages : []) {
        const userId = cleanText(message?.userId, 160);
        const deviceId = cleanText(message?.deviceId, 160);
        const sessionId = cleanText(message?.sessionId, 256);
        const content = cleanText(message?.content, MAX_CONTENT_CHARS);
        const profile = cleanText(message?.profile, 160);
        const cwd = cleanText(message?.cwd, 2_000);
        const source = cleanText(message?.source, 160);
        const turnIndex = Number(message?.turnIndex);
        if (
          !userId ||
          !deviceId ||
          !sessionId ||
          !content ||
          !Number.isSafeInteger(turnIndex) ||
          turnIndex < 0 ||
          (message.role !== 'user' && message.role !== 'assistant')
        ) {
          skipped++;
          continue;
        }
        const normalized = { ...message, userId, deviceId, sessionId, content, profile, cwd, source, turnIndex };
        const key = sourceKey(normalized);
        const id = Number.isSafeInteger(message.seq) ? key : key.slice(0, 24);
        const result = insert.run(
          id,
          key,
          userId,
          deviceId,
          profile,
          sessionId,
          turnIndex,
          message.role,
          content,
          cwd,
          cleanText(message.createdAt, 80) || new Date().toISOString(),
          source,
          Number.isSafeInteger(message.seq) && message.seq >= 0 ? message.seq : null,
        );
        if (Number(result.changes) === 0) {
          skipped++;
          continue;
        }
        fts.run(id, content, userId, deviceId, sessionId);
        const indexed = cjkIndexText(content);
        if (indexed) cjk.run(id, indexed);
        markCjk.run(id);
        accepted++;
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { accepted, skipped };
  }

  search(query, options = {}) {
    const clean = cleanText(query, MAX_QUERY_CHARS);
    if (!clean) return [];
    const terms = searchTerms(clean);
    if (!terms.length) return [];
    const limit = Math.max(1, Math.min(20, Number.isSafeInteger(options.limit) ? options.limit : 5));
    const conditions = [];
    const args = [];
    if (options.userId) {
      conditions.push('m.user_id = ?');
      args.push(options.userId);
    }
    const devices = (options.deviceIds || []).filter(Boolean).slice(0, MAX_DEVICE_FILTERS);
    if (devices.length) {
      conditions.push('m.device_id IN (' + devices.map(() => '?').join(', ') + ')');
      args.push(...devices);
    }
    if (options.profile !== undefined) {
      conditions.push('m.profile = ?');
      args.push(options.profile);
    }
    if (options.excludeSessionId) {
      if (options.excludeDeviceId) {
        conditions.push('NOT (m.session_id = ? AND m.device_id = ?)');
        args.push(options.excludeSessionId, options.excludeDeviceId);
      } else {
        conditions.push('m.session_id <> ?');
        args.push(options.excludeSessionId);
      }
    }
    if (options.workspaceScopes) {
      if (!options.workspaceScopes.length) return [];
      conditions.push('(' + options.workspaceScopes.map(() => '(m.device_id = ? AND m.cwd = ?)').join(' OR ') + ')');
      for (const scope of options.workspaceScopes) args.push(scope.deviceId, scope.cwd);
    }
    if (options.from !== undefined) {
      conditions.push('m.created_at >= ?');
      args.push(new Date(options.from).toISOString());
    }
    if (options.to !== undefined) {
      conditions.push('m.created_at <= ?');
      args.push(new Date(options.to).toISOString());
    }
    if (options.cwd) {
      const root = normalizedRoot(options.cwd);
      conditions.push(root === '/' ? "(m.cwd = '/' OR m.cwd LIKE '/%')" : '(m.cwd = ? OR m.cwd LIKE ?)');
      if (root !== '/') args.push(root, root + '/%');
    }
    const where = conditions.length ? ' AND ' + conditions.join(' AND ') : '';
    const hits = new Map();
    const primary = terms
      .map((term) => '"' + term.replace(/"/g, '') + '"')
      .filter(Boolean)
      .join(' OR ');
    if (primary) {
      const rows = this.db
        .prepare(
          'SELECT m.*, bm25(messages_fts) AS score FROM messages_fts JOIN messages m ON m.id = messages_fts.message_id WHERE messages_fts MATCH ?' +
            where +
            ' ORDER BY score LIMIT ?',
        )
        .all(primary, ...args, limit);
      for (const row of rows) hits.set(String(row.id), rowToHit(row));
    }
    const cjk = cjkQuery(terms);
    if (cjk) {
      const rows = this.db
        .prepare(
          'SELECT m.*, bm25(messages_cjk_fts) AS score FROM messages_cjk_fts JOIN messages m ON m.id = messages_cjk_fts.message_id WHERE messages_cjk_fts MATCH ?' +
            where +
            ' ORDER BY score LIMIT ?',
        )
        .all(cjk, ...args, limit);
      for (const row of rows) {
        const hit = rowToHit(row);
        const previous = hits.get(hit.id);
        if (!previous || hit.score < previous.score) hits.set(hit.id, hit);
      }
    }
    return [...hits.values()]
      .sort((a, b) => a.score - b.score || b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((hit) => (options.deviceIds || hasCjk(hit.content) ? { ...hit, content: searchSnippet(hit.content, terms) } : hit));
  }

  backfillCjkIndex() {
    const rows = this.db
      .prepare(
        'SELECT m.id, m.content FROM messages m LEFT JOIN messages_cjk_indexed i ON i.message_id = m.id WHERE i.message_id IS NULL',
      )
      .all();
    if (!rows.length) return;
    const insert = this.db.prepare('INSERT INTO messages_cjk_fts (message_id, cjk) VALUES (?, ?)');
    const mark = this.db.prepare('INSERT OR IGNORE INTO messages_cjk_indexed (message_id) VALUES (?)');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        const indexed = cjkIndexText(String(row.content));
        if (indexed) insert.run(row.id, indexed);
        mark.run(row.id);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}

function isLoopback(host) {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

function parseTokenObject(value) {
  if (!value) return {};
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('central token configuration must be an object');
  const result = {};
  for (const [token, principal] of Object.entries(parsed)) {
    const userId = cleanText(principal?.userId, 160);
    const deviceId = cleanText(principal?.deviceId, 160);
    if (token && userId && deviceId) result[token] = { userId, deviceId };
  }
  return result;
}

export function loadCentralConfig(env = process.env, overrides = {}) {
  const host = overrides.host || env.SESSIONS_CENTRAL_HOST || '127.0.0.1';
  // Port 0 is a valid ephemeral request; only an unset or empty override falls back.
  const portSource =
    overrides.port === undefined || overrides.port === null || overrides.port === ''
      ? (env.SESSIONS_CENTRAL_PORT ?? 8787)
      : overrides.port;
  const port = Number(portSource);
  const dbPath =
    overrides.dbPath ||
    env.SESSIONS_CENTRAL_DB ||
    join(homedir(), '.local', 'state', 'dsh-session-memory', 'central.sqlite');
  let tokens = {};
  const tokenFile =
    env.SESSIONS_CENTRAL_TOKENS_FILE ||
    [
      '/run/secrets/dsh-session-memory.tokens.json',
      join(homedir(), '.config', 'dsh-session-memory', 'tokens.json'),
    ].find(existsSync);
  if (tokenFile) {
    const mode = statSync(tokenFile).mode & 0o777;
    if (mode & 0o077) throw new Error('central tokens file must be mode 0600 or stricter');
    tokens = parseTokenObject(readFileSync(tokenFile, 'utf8'));
  } else if (env.SESSIONS_CENTRAL_TOKENS_JSON) {
    tokens = parseTokenObject(env.SESSIONS_CENTRAL_TOKENS_JSON);
  }
  if (env.SESSIONS_CENTRAL_TOKEN) {
    const userId = cleanText(env.SESSIONS_CENTRAL_USER_ID, 160);
    const deviceId = cleanText(env.SESSIONS_CENTRAL_DEVICE_ID, 160);
    if (!userId || !deviceId) throw new Error('single central token requires user and device scope');
    tokens = { [env.SESSIONS_CENTRAL_TOKEN]: { userId, deviceId } };
  }
  if (overrides.tokens) tokens = overrides.tokens;
  if (!isLoopback(host) && !Object.keys(tokens).length)
    throw new Error('central server requires bearer tokens when bound beyond loopback');
  return { host, port, dbPath, tokens };
}

function bearer(req) {
  const value = String(req.headers.authorization || '');
  return value.startsWith('Bearer ') ? value.slice(7) : '';
}

function principalFor(req, config) {
  const token = bearer(req);
  if (Object.keys(config.tokens).length) return config.tokens[token];
  if (!isLoopback(config.host)) return undefined;
  return { userId: 'local', deviceId: 'local' };
}

function messageFromBody(value, principal) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const role = value.role === 'assistant' || value.role === 'user' ? value.role : undefined;
  const sessionId = cleanText(value.sessionId, 256);
  const content = cleanText(value.content, MAX_CONTENT_CHARS);
  const turnIndex = Number(value.turnIndex);
  if (!role || !sessionId || !content || !Number.isSafeInteger(turnIndex) || turnIndex < 0) return undefined;
  return {
    userId: principal.userId,
    deviceId: principal.deviceId,
    profile: cleanText(value.profile, 160),
    sessionId,
    seq: Number.isSafeInteger(value.seq) && value.seq >= 0 ? value.seq : undefined,
    turnIndex,
    role,
    content,
    cwd: cleanText(value.cwd, 2_000),
    createdAt: cleanText(value.createdAt, 80) || new Date().toISOString(),
    source: cleanText(value.source, 160),
  };
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value) + '\n';
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJson(req) {
  const declared = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES)
    throw Object.assign(new Error('too_large'), { statusCode: 413 });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('too_large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw Object.assign(new Error('invalid'), { statusCode: 413 });
  return parsed;
}

export function startCentralServer(options = {}) {
  const config = loadCentralConfig(process.env, options);
  if (!isLoopback(config.host) && !Object.keys(config.tokens).length)
    throw new Error('central server requires bearer tokens when bound beyond loopback');
  const store = new AsyncCentralStore(config.dbPath);
  const server = createServer(async (req, res) => {
    const path = new URL(req.url || '/', 'http://' + config.host).pathname;
    if (req.method === 'GET' && path === '/healthz') return sendJson(res, 200, { ok: true });
    const principal = principalFor(req, config);
    if (!principal) return sendJson(res, 401, { error: 'unauthorized' });
    if (req.method !== 'POST' || (path !== '/v1/ingest' && path !== '/v1/search'))
      return sendJson(res, 404, { error: 'not_found' });
    let body;
    try {
      body = await readJson(req);
    } catch (error) {
      return sendJson(res, error.statusCode === 413 ? 413 : 400, {
        error: error.statusCode === 413 ? 'request_too_large_or_invalid' : 'invalid_json',
      });
    }
    if (path === '/v1/ingest') {
      const raw = Array.isArray(body.messages) ? body.messages.slice(0, MAX_MESSAGES) : [];
      const messages = raw.map((item) => messageFromBody(item, principal)).filter(Boolean);
      try {
        return sendJson(res, 202, await store.ingest(messages));
      } catch {
        return sendJson(res, 503, { error: 'index_unavailable' });
      }
    }
    const query = cleanText(body.query, MAX_QUERY_CHARS);
    const limit = Number(body.limit);
    try {
      const options = {
        userId: principal.userId,
        profile: cleanText(body.profile, 160) || undefined,
        cwd: cleanText(body.cwd, 2_000) || undefined,
        excludeSessionId: cleanText(body.excludeSessionId, 256) || undefined,
        limit: Number.isSafeInteger(limit) ? limit : undefined,
      };
      if (body.contractVersion === 1) {
        if (!['workspace', 'all'].includes(body.scope) || typeof body.profile !== 'string')
          return sendJson(res, 400, { error: 'invalid_scope' });
        options.profile = body.profile;
        options.cwd = undefined;
        options.excludeDeviceId = principal.deviceId;
        if (body.deviceIds !== undefined) {
          const ids = body.deviceIds;
          if (!Array.isArray(ids) || !ids.length || ids.length > MAX_DEVICE_FILTERS ||
              ids.some((id) => typeof id !== 'string' || !id.trim() || id.trim() !== id || id.length > 160))
            return sendJson(res, 400, { error: 'invalid_device_ids' });
          options.deviceIds = ids;
        }
        if (body.scope === 'workspace') {
          if (
            !Array.isArray(body.workspaceScopes) ||
            !body.workspaceScopes.length ||
            body.workspaceScopes.length > MAX_DEVICE_FILTERS ||
            body.workspaceScopes.some(
              (s) => !s || typeof s.deviceId !== 'string' || !s.deviceId || typeof s.cwd !== 'string' || !s.cwd,
            )
          )
            return sendJson(res, 400, { error: 'invalid_workspace_scopes' });
          options.workspaceScopes = body.workspaceScopes;
        }
        for (const key of ['from', 'to'])
          if (body[key] !== undefined) {
            const time = typeof body[key] === 'number' ? body[key] : Date.parse(body[key]);
            if (!Number.isFinite(time)) return sendJson(res, 400, { error: 'invalid_time' });
            options[key] = time;
          }
        if (options.from > options.to) return sendJson(res, 400, { error: 'invalid_time_range' });
      }
      return sendJson(res, 200, { version: 1, hits: await store.search(query, options) });
    } catch {
      return sendJson(res, 503, { error: 'index_unavailable' });
    }
  });
  server.listen(config.port, config.host);
  return { server, store, config };
}

if (process.argv[1] && new URL('file:' + process.argv[1]).href === import.meta.url) {
  const running = startCentralServer();
  process.once('SIGTERM', () => {
    running.server.close(() => running.store.close());
  });
  process.once('SIGINT', () => {
    running.server.close(() => running.store.close());
  });
  console.log(
    JSON.stringify({ ok: true, host: running.config.host, port: running.config.port, dbPath: running.config.dbPath }),
  );
}
