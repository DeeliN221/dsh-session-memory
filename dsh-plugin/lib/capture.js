import { extractText, isDirectUserMessage, isVisibleAssistantMessage } from './memory.js';

/** Coalesced native archive reader; only one producer advances durable checkpoints. */
export class NativeCapture {
  constructor(ctx, client, logger) {
    this.ctx = ctx;
    this.client = client;
    this.logger = logger;
    this.pending = new Map();
    this.failed = new Map();
    this.tail = null;
    this.closed = false;
    this.limit = 1024;
    this.replayNeeded = false;
    this.replayTask = null;
  }
  touch(session, event) {
    if (this.closed) return;
    if (this.pending.size >= this.limit && !this.pending.has(session.id)) {
      this.replayNeeded = true;
      this.logger.warn?.('session-memory: capture capacity reached; archive replay scheduled');
      return;
    }
    this.pending.set(session.id, { session, event });
    if (!this.tail)
      this.tail = Promise.resolve()
        .then(() => this.drain())
        .finally(() => {
          this.tail = null;
        });
  }
  replay(query) {
    if (!this.replayTask)
      this.replayTask = this.replayArchives(query).finally(() => {
        this.replayTask = null;
      });
    return this.replayTask;
  }
  async replayArchives(query) {
    for (const record of await query.listSessions()) {
      if (this.closed) return;
      this.touch({ id: record.header.id, header: record.header });
      await this.settle();
    }
  }
  async drain() {
    while (this.pending.size && !this.closed) {
      const [id, value] = this.pending.entries().next().value;
      this.pending.delete(id);
      try {
        await this.sync(id, value);
        this.failed.delete(id);
      } catch (error) {
        if (this.failed.size < this.limit || this.failed.has(id)) this.failed.set(id, value);
        else this.replayNeeded = true;
        this.logger.warn?.('session-memory capture: ' + (error.code ?? error.message));
      }
    }
  }
  async sync(id, { session, event }) {
    const cursor = await this.client.captureCursor(id);
    const live = this.ctx.get?.('sessions')?.get(id) ?? (session.snapshotEvents ? session : undefined);
    let events,
      header,
      inherited = 0;
    if (live) {
      header = live.header;
      inherited = Number(live.inheritedEventCount) || 0;
      events = live.snapshotEvents(Math.max(cursor + 1, inherited));
    } else if (this.ctx.get?.('sessionQuery')) {
      const log = await this.ctx.get('sessionQuery').readSession(id);
      header = log.session;
      inherited = Number(log.inheritedEventCount) || 0;
      events = log.events.filter((e) => e.seq > cursor && e.seq >= inherited);
    } else {
      header = session.header;
      events = event ? [event] : [];
    }
    let batch = [];
    for (const event of events) {
      const message =
        event.type === 'user/message' && isDirectUserMessage(event.data)
          ? event.data
          : event.type === 'assistant/message' && isVisibleAssistantMessage(event.data?.message)
            ? event.data.message
            : null;
      if (!message || !Number.isSafeInteger(event.seq) || event.seq <= cursor) continue;
      const content = extractText(message);
      if (!content || content.includes('<cross_session_recall>')) continue;
      batch.push({
        userId: this.client.userId,
        deviceId: this.client.deviceId,
        profile: this.client.profile,
        sessionId: id,
        seq: event.seq,
        turnIndex: Number.isSafeInteger(event.data?.turn) ? event.data.turn : 0,
        role: message.role,
        content,
        cwd: header?.cwd ?? '',
        createdAt: new Date(event.time).toISOString(),
        source: 'dsh-native-event',
      });
      if (batch.length === 50) {
        await this.client.captureBatch(batch);
        batch = [];
        await new Promise((r) => setImmediate(r));
      }
    }
    await this.client.captureBatch(batch);
  }
  retry() {
    for (const value of this.failed.values()) this.touch(value.session, value.event);
    const query = this.ctx.get?.('sessionQuery');
    if (this.replayNeeded && query && !this.replayTask) {
      this.replayNeeded = false;
      void this.replay(query).catch((error) => {
        this.replayNeeded = true;
        this.logger.warn?.('session-memory replay: ' + error.message);
      });
    }
  }
  async settle() {
    while (this.tail) await this.tail;
    await this.client.lock;
  }
  async close() {
    this.closed = true;
    await this.replayTask?.catch(() => {});
    await this.settle();
    this.pending.clear();
    this.failed.clear();
  }
}
