import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

export class AsyncCentralStore {
  constructor(path) {
    this.pending = new Map();
    this.nextId = 0;
    this.closed = false;
    this.worker = new Worker(new URL('./central-worker.mjs', import.meta.url), { workerData: { path } });
    const fail = (error) => {
      this.failure = error;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(error);
      }
      this.pending.clear();
    };
    this.worker.on('error', fail);
    this.worker.on('exit', (code) => {
      if (!this.closed) fail(new Error('central worker exited: ' + code));
    });
    this.worker.on('message', ({ id, result, error }) => {
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      clearTimeout(p.timer);
      if (error) p.reject(new Error(error));
      else p.resolve(result);
    });
  }
  call(method, args) {
    if (this.failure) return Promise.reject(this.failure);
    if (this.closed) return Promise.reject(new Error('central worker closed'));
    if (this.pending.size >= 64) return Promise.reject(new Error('central worker queue full'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('central operation timed out')), 3000);
      this.pending.set(id, { resolve, reject, timer });
      this.worker.postMessage({ id, method, args, deadline: Date.now() + 2500 });
    });
  }
  ingest(messages) {
    return this.call('ingest', [messages]);
  }
  search(query, options) {
    return this.call('search', [query, options]);
  }
  async close() {
    if (this.closed) return;
    try {
      await this.call('close', []);
    } finally {
      this.closed = true;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('central closed'));
      }
      this.pending.clear();
      await this.worker.terminate();
    }
  }
}

if (!isMainThread) {
  import('./central-node.mjs')
    .then(({ NodeCentralStore }) => {
      const store = new NodeCentralStore(workerData.path);
      parentPort.on('message', ({ id, method, args, deadline }) => {
        try {
          if (method !== 'close' && Date.now() > deadline) throw new Error('central request expired');
          if (!['ingest', 'search', 'close'].includes(method)) throw new Error('unsupported central operation');
          parentPort.postMessage({ id, result: store[method](...args) });
        } catch (error) {
          parentPort.postMessage({ id, error: error.message });
        }
      });
    })
    .catch((error) => {
      throw error;
    });
}
