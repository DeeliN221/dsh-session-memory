import { CentralStore, type CentralMessage } from './central-index';

export interface CentralPrincipal {
  userId: string;
  deviceId: string;
}

export interface CentralServerOptions {
  dbPath: string;
  port: number;
  host?: string;
  /** A single scoped token. Prefer tokens for multiple workers. */
  token?: string;
  userId?: string;
  deviceId?: string;
  /** Bearer token to principal mapping. Tokens are held in memory and never logged. */
  tokens?: Record<string, CentralPrincipal>;
}

const MAX_BODY_BYTES = 512 * 1024;
const MAX_MESSAGES = 100;
const MAX_QUERY_CHARS = 1_200;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data) + '\n', {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function loopback(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

function clean(value: unknown, max: number): string {
  return typeof value === 'string'
    ? value
        .replace(/\u0000/g, '')
        .trim()
        .slice(0, max)
    : '';
}

function bearer(request: Request): string | undefined {
  const value = request.headers.get('authorization') ?? '';
  return value.startsWith('Bearer ') ? value.slice(7) : undefined;
}

export function parseCentralTokens(raw: string | undefined): Record<string, CentralPrincipal> {
  if (!raw?.trim()) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('SESSIONS_CENTRAL_TOKENS must be a JSON object');
  const result: Record<string, CentralPrincipal> = {};
  for (const [token, value] of Object.entries(parsed)) {
    if (!token || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    const userId = clean(record.userId, 160);
    const deviceId = clean(record.deviceId, 160);
    if (userId && deviceId) result[token] = { userId, deviceId };
  }
  return result;
}

function principalFor(options: CentralServerOptions, request: Request, host: string): CentralPrincipal | undefined {
  const configured = options.tokens ?? {};
  if (Object.keys(configured).length > 0) {
    const token = bearer(request);
    return token ? configured[token] : undefined;
  }
  if (options.token) {
    if (bearer(request) !== options.token) return undefined;
    const userId = clean(options.userId, 160);
    const deviceId = clean(options.deviceId, 160);
    return userId && deviceId ? { userId, deviceId } : undefined;
  }
  if (!loopback(host)) return undefined;
  // Unauthenticated mode is deliberately restricted to loopback. The process
  // owner is the authorization boundary, so no remote request can select a user.
  return { userId: clean(options.userId, 160) || 'local', deviceId: clean(options.deviceId, 160) || 'local' };
}

async function readJson(request: Request): Promise<Record<string, unknown> | undefined> {
  const length = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) return undefined;
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) return undefined;
  const value: unknown = JSON.parse(text);
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function messageFromBody(value: unknown, principal: CentralPrincipal): CentralMessage | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  const role = item.role === 'assistant' ? 'assistant' : item.role === 'user' ? 'user' : undefined;
  const sessionId = clean(item.sessionId, 256);
  const content = clean(item.content, 32_000);
  const turnIndex = Number(item.turnIndex);
  if (!role || !sessionId || !content || !Number.isSafeInteger(turnIndex) || turnIndex < 0) return undefined;
  return {
    // These two fields are always overwritten by the authenticated principal.
    userId: principal.userId,
    deviceId: principal.deviceId,
    profile: clean(item.profile, 160),
    sessionId,
    turnIndex,
    role,
    content,
    cwd: clean(item.cwd, 2_000),
    createdAt: clean(item.createdAt, 80) || new Date().toISOString(),
    source: clean(item.source, 160),
  };
}

export function createCentralServer(options: CentralServerOptions): {
  server: ReturnType<typeof Bun.serve>;
  store: CentralStore;
} {
  const host = options.host ?? '127.0.0.1';
  const tokens = options.tokens ?? {};
  if (!loopback(host) && Object.keys(tokens).length === 0 && !options.token) {
    throw new Error('central server requires bearer tokens when bound beyond loopback');
  }
  if (options.token && (!options.userId || !options.deviceId)) {
    throw new Error('single central token requires userId and deviceId scope');
  }
  const store = new CentralStore(options.dbPath);
  const server = Bun.serve({
    hostname: host,
    port: options.port,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/healthz') return json({ ok: true });
      const principal = principalFor(options, request, host);
      if (!principal) return json({ error: 'unauthorized' }, 401);
      if (request.method === 'POST' && url.pathname === '/v1/ingest') {
        let body: Record<string, unknown> | undefined;
        try {
          body = await readJson(request);
        } catch {
          return json({ error: 'invalid_json' }, 400);
        }
        if (!body) return json({ error: 'request_too_large_or_invalid' }, 413);
        const raw = Array.isArray(body.messages) ? body.messages.slice(0, MAX_MESSAGES) : [];
        const messages = raw
          .map((item) => messageFromBody(item, principal))
          .filter((item): item is CentralMessage => item !== undefined);
        try {
          return json(store.ingest(messages), 202);
        } catch {
          return json({ error: 'index_unavailable' }, 503);
        }
      }
      if (request.method === 'POST' && url.pathname === '/v1/search') {
        let body: Record<string, unknown> | undefined;
        try {
          body = await readJson(request);
        } catch {
          return json({ error: 'invalid_json' }, 400);
        }
        if (!body) return json({ error: 'request_too_large_or_invalid' }, 413);
        const query = clean(body.query, MAX_QUERY_CHARS);
        const limit = Number(body.limit);
        const cwd = clean(body.cwd, 2_000);
        const excludeSessionId = clean(body.excludeSessionId, 256);
        try {
          return json({
            hits: store.search(query, {
              userId: principal.userId,
              profile: clean(body.profile, 160) || undefined,
              cwd: cwd || undefined,
              excludeSessionId: excludeSessionId || undefined,
              limit: Number.isSafeInteger(limit) ? limit : undefined,
            }),
          });
        } catch {
          return json({ error: 'index_unavailable' }, 503);
        }
      }
      return json({ error: 'not_found' }, 404);
    },
  });
  return { server, store };
}
