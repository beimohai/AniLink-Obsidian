type Entry = {
  priority: number;
  start: () => void;
  cancel: (reason: Error) => void;
};
// Independent lanes avoid a refresh waiting for work blocked behind itself.
export class Lane {
  private running = 0;
  private closed = false;
  private waiting: Entry[] = [];
  private keys = new Map<string, Promise<unknown>>();
  constructor(
    private limit: number,
    private maxWait = 120000,
  ) {}
  run<T>(
    key: string,
    priority: number,
    work: () => Promise<T>,
    readRetries = 0,
  ): Promise<T> {
    if (this.closed) return Promise.reject(Error("任务调度已停止"));
    const active = this.keys.get(key);
    if (active) return active as Promise<T>;
    const task = new Promise<T>((resolve, reject) => {
      const run = async () => {
        for (let i = 0; ; i++) {
          if (this.closed) throw Error("任务已取消");
          try {
            return await work();
          } catch (e) {
            if (
              i >= readRetries ||
              !/(timed? ?out|ECONNRESET|ETIMEDOUT|ERR_NETWORK_CHANGED|超时|HTTP 50[234])/i.test(
                String(e),
              )
            )
              throw e;
            await new Promise((r) => setTimeout(r, 250 * 2 ** i));
          }
        }
      };
      const item: Entry = {
        priority,
        start: () => {
          clearTimeout(timer);
          this.running++;
          void Promise.resolve()
            .then(run)
            .then(resolve, reject)
            .finally(() => {
              this.running--;
              this.pump();
            });
        },
        cancel: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== item);
        item.cancel(Error("排队超时"));
      }, this.maxWait);
      this.waiting.push(item);
      this.waiting.sort((a, b) => b.priority - a.priority);
      this.pump();
    }).finally(() => {
      this.keys.delete(key);
    });
    this.keys.set(key, task);
    return task;
  }
  private pump() {
    while (!this.closed && this.running < this.limit && this.waiting.length)
      this.waiting.shift()!.start();
  }
  close() {
    this.closed = true;
    for (const job of this.waiting.splice(0)) job.cancel(Error("任务已取消"));
  }
}
