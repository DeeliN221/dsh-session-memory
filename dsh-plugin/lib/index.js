import { NativeCapture } from './capture.js';
import {
  MemoryClient,
  extractText,
  isDirectUserMessage,
  isVisibleAssistantMessage,
  recallQuery,
  recallReason,
  recallReferences,
  renderContext,
  MAX_TEXT_CHARS,
} from './memory.js';

export const name = 'dsh-session-memory';
export const inject = [];

function sessionIdOf(session) {
  return typeof session?.id === 'string' ? session.id : '';
}

function turnFor(state, turn) {
  let value = state.turns.get(turn);
  if (!value) {
    value = { user: [], assistant: '', userTime: 0, assistantTime: 0 };
    state.turns.set(turn, value);
    while (state.turns.size > 64) state.turns.delete(state.turns.keys().next().value);
  }
  return value;
}

function acceptedTurn(reason) {
  return reason?.kind === 'completed' || reason?.kind === 'max-tokens';
}

const centralRuntimeKey = Symbol.for('dsh-session-memory.central-runtime');
const centralRuntime =
  globalThis[centralRuntimeKey] || (globalThis[centralRuntimeKey] = { startPromise: undefined, running: undefined });

function centralNumber(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function startConfiguredCentralServer(options, logger) {
  const config = options?.centralServer;
  const enabled =
    config?.enabled === true ||
    config?.enabled === 1 ||
    config?.enabled === '1' ||
    config?.enabled === 'true' ||
    (config?.enabled === "!!js process.env.DSH_MEMORY_CENTRAL_SERVER === '1'" &&
      process.env.DSH_MEMORY_CENTRAL_SERVER === '1');
  if (!config || !enabled || centralRuntime.startPromise) return;
  centralRuntime.startPromise = (async () => {
    try {
      const module = await import('./central-node.mjs');
      const serverOptions = {};
      if (typeof config.host === 'string' && config.host) serverOptions.host = config.host;
      if (config.port !== undefined && config.port !== '') serverOptions.port = centralNumber(config.port, 8787);
      if (typeof config.dbPath === 'string' && config.dbPath) serverOptions.dbPath = config.dbPath;
      const running = module.startCentralServer(serverOptions);
      centralRuntime.running = running;
      running.server.once('listening', () =>
        logger.info?.(
          'dsh-session-memory: central index listening on ' + running.config.host + ':' + running.config.port,
        ),
      );
      return running;
    } catch (error) {
      centralRuntime.startPromise = undefined;
      logger.error?.('dsh-session-memory: central index failed to start: ' + (error?.message || 'startup_error'));
      return undefined;
    }
  })();
}

async function createRecallMessage(text, hits, factory) {
  const input = {
    content: [{ type: 'text', text }],
    source: {
      kind: 'session-reference',
      form: 'recall',
      version: 1,
      references: recallReferences(hits),
    },
  };
  if (factory) return factory(input);
  try {
    const llm = await import('@deepseek-ai/dsh-llm');
    return llm.createUserMessage(input);
  } catch {
    return undefined;
  }
}

export function apply(ctx, options = {}) {
  const logger = options.logger || ctx.logger || { info() {}, warn() {}, error() {} };
  startConfiguredCentralServer(options, logger);
  // An empty option means "not configured here": let the environment win instead
  // of overriding it with ''. The bundle patch passes '' for unset values.
  const configuredMemory =
    options.memory && typeof options.memory === 'object'
      ? Object.fromEntries(
          Object.entries(options.memory).filter(([, value]) => value !== '' && value !== undefined && value !== null),
        )
      : {};
  const client = options.client || new MemoryClient({ ...configuredMemory, ...(options.clientOptions || {}), logger });
  const sessions = new Map();
  let missingFactoryWarned = false;
  if (client.retrievalMode === 'shared' || (client.centralUrl && client.token))
    ctx.inject(['sessionRetrieval'], (scope) => {
      const service = scope.sessionRetrieval;
      if (client.retrievalMode !== 'shared') {
        if (service.crossDevice !== true) return;
        if (service.version !== 1 || ['userId', 'deviceId', 'profile'].some((key) => service.identity?.[key] !== client[key])) {
          logger.warn?.('Cross-device search requires matching session search and memory identities.');
          return;
        }
      }
      scope.effect(() => client.attachRetrieval(service), 'session-memory: retrieval adapter');
    });
  const capture = client.retrievalMode === 'shared' ? new NativeCapture(ctx, client, logger) : null;
  if (capture) {
    ctx.inject(['sessionQuery'], (scope) => {
      scope.effect(() => {
        void capture
          .replay(scope.sessionQuery)
          .catch((error) => logger.warn?.('session-memory replay: ' + error.message));
        return () => capture.settle();
      }, 'session-memory: startup replay');
    });
    ctx.effect?.(() => {
      const timer = setInterval(() => {
        capture.retry();
        void client.flushOutbox().catch((error) => logger.warn?.('session-memory outbox: ' + error.message));
      }, 30000);
      timer.unref();
      return async () => {
        clearInterval(timer);
        await capture.close();
      };
    }, 'session-memory: bounded outbox retry');
  }

  ctx.on('session/event', (session, event) => {
    const id = sessionIdOf(session);
    if (!id || !event || typeof event.type !== 'string') return;
    if (capture) {
      capture.touch(session, event);
      return;
    }
    let state = sessions.get(id);
    if (!state) {
      state = { activeTurn: undefined, turns: new Map() };
      sessions.set(id, state);
      while (sessions.size > 128) sessions.delete(sessions.keys().next().value);
    }
    if (event.type === 'turn/start') {
      state.activeTurn = Number(event.data?.turn);
      if (Number.isSafeInteger(state.activeTurn)) turnFor(state, state.activeTurn);
      return;
    }
    if (event.type === 'user/message') {
      if (!isDirectUserMessage(event.data)) return;
      if (!Number.isSafeInteger(state.activeTurn)) return;
      const value = turnFor(state, state.activeTurn);
      const text = extractText(event.data);
      if (text && value.user.length < 8) value.user.push(text.slice(0, MAX_TEXT_CHARS));
      value.userTime = Number(event.time) || Date.now();
      return;
    }
    if (event.type === 'assistant/message') {
      const turn = Number(event.data?.turn);
      if (!Number.isSafeInteger(turn)) return;
      const value = turnFor(state, turn);
      if (isVisibleAssistantMessage(event.data?.message) && !event.data?.interrupted) {
        const text = extractText(event.data.message);
        if (text) value.assistant = text.slice(0, MAX_TEXT_CHARS);
        value.assistantTime = Number(event.time) || Date.now();
      }
      return;
    }
    if (event.type !== 'turn/end') return;
    const turn = Number(event.data?.turn);
    const value = state.turns.get(turn);
    state.turns.delete(turn);
    if (state.activeTurn === turn) state.activeTurn = undefined;
    if (!value || !acceptedTurn(event.data?.reason)) return;
    const cwd = typeof session.header?.cwd === 'string' ? session.header.cwd : '';
    const messages = [];
    const user = value.user.join('\n').trim();
    if (user)
      messages.push({
        userId: client.userId,
        deviceId: client.deviceId,
        profile: client.profile,
        sessionId: id,
        turnIndex: turn,
        role: 'user',
        content: user,
        cwd,
        createdAt: new Date(value.userTime || event.time || Date.now()).toISOString(),
        source: 'dsh-native-hook',
      });
    if (value.assistant)
      messages.push({
        userId: client.userId,
        deviceId: client.deviceId,
        profile: client.profile,
        sessionId: id,
        turnIndex: turn,
        role: 'assistant',
        content: value.assistant,
        cwd,
        createdAt: new Date(value.assistantTime || event.time || Date.now()).toISOString(),
        source: 'dsh-native-hook',
      });
    if (messages.length > 0)
      void client
        .ingest(messages)
        .catch((error) => logger.warn?.('dsh-session-memory ingest failed: ' + (error?.code || 'transport_error')));
  });

  ctx.on('session/disposed', (session) => {
    const id = sessionIdOf(session);
    if (id) sessions.delete(id);
  });

  ctx.on(
    'agent/pre-step',
    async (payload, next) => {
      if (Number(payload?.step) > 1) return next();
      const direct = Array.isArray(payload?.messages) ? payload.messages.filter(isDirectUserMessage) : [];
      const text = direct.map(extractText).filter(Boolean).join('\n').trim();
      const force = client.force;
      const reason = recallReason(text, force);
      if (reason === 'empty-message' || reason === 'no-signal') return next();
      const query = recallQuery(text, force);
      const session = payload?.agent?.session;
      const sessionId = sessionIdOf(session);
      if (!sessionId) return next();
      let hits;
      let rendered;
      try {
        if (client.retrievalMode !== 'shared') await client.flushOutbox();
        const turn = Number.isSafeInteger(Number(payload.turn)) ? Number(payload.turn) : 0;
        if (!(await client.shouldRecall(sessionId, turn, query.force))) return next();
        hits = await client.search({
          query: query.query,
          sessionId,
          cwd: session.header?.cwd,
          limit: 3,
        });
        rendered = renderContext(hits);
      } catch (error) {
        logger.warn?.('dsh-session-memory recall failed: ' + (error?.code || 'transport_error'));
        return next();
      }
      const decision = await next();
      if (decision.kind === 'reject' || !rendered) return decision;
      let message;
      try {
        message = await createRecallMessage(rendered, hits, options.messageFactory);
      } catch {
        message = undefined;
      }
      if (!message) {
        if (!missingFactoryWarned) {
          missingFactoryWarned = true;
          logger.warn?.('dsh-session-memory: @deepseek-ai/dsh-llm unavailable; recall skipped');
        }
        return decision;
      }
      return { ...decision, messages: [...(decision.messages || []), message] };
    },
    { prepend: true },
  );

  logger.info?.('dsh-session-memory: native capture and pre-step recall active');
  return { client, capture, settle: () => capture?.settle() ?? Promise.resolve() };
}
