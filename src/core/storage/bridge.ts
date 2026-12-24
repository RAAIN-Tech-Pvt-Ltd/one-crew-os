/**
 * Lets a synchronous `Storage` use an asynchronous database driver. The driver runs in a worker thread; each call
 * posts a request and blocks this thread on a shared flag until the worker answers. Nothing else runs on this thread
 * in between, which is what a synchronous port means.
 */
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';

export type Kind = 'postgres' | 'mongodb';
type Reply = { ok: true; value: unknown } | { ok: false; error: string };

const WAIT_MS = 60_000;

export class SyncBridge {
  private readonly worker: Worker;
  private readonly port: MessagePort;
  private readonly flag = new Int32Array(new SharedArrayBuffer(4));
  private open = true;

  constructor(kind: Kind, url: string) {
    const { port1, port2 } = new MessageChannel();
    this.port = port1 as unknown as MessagePort;
    this.worker = new Worker(new URL('./bridge-worker.ts', import.meta.url), { workerData: { kind, url, port: port2, flag: this.flag }, transferList: [port2] });
    this.worker.unref();
    this.worker.on('error', () => { this.open = false; });
  }

  call<T>(op: string, ...args: unknown[]): T {
    if (!this.open) throw new Error('the database connection is closed');
    Atomics.store(this.flag, 0, 0);
    this.worker.postMessage({ op, args });
    if (Atomics.wait(this.flag, 0, 0, WAIT_MS) === 'timed-out') throw new Error(`the database did not answer within ${WAIT_MS / 1000}s`);
    const got = receiveMessageOnPort(this.port as never) as { message: Reply } | undefined;
    if (!got) throw new Error('the database worker stopped without an answer');
    if (!got.message.ok) throw new Error(got.message.error);
    return got.message.value as T;
  }

  close(): void {
    if (!this.open) return;
    try { this.call('close'); } finally { this.open = false; void this.worker.terminate(); }
  }
}
