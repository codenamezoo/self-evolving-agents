// In-app queue: named lanes, each with its own concurrency. Replaces the old external queue.

export class Queue {
  constructor(concurrency = {}) {
    this.concurrency = concurrency; // lane -> max running (default 1)
    this.lanes = new Map();
  }

  lane(name) {
    if (!this.lanes.has(name)) this.lanes.set(name, { running: 0, waiting: [] });
    return this.lanes.get(name);
  }

  push(name, fn) {
    const lane = this.lane(name);
    return new Promise((resolve, reject) => {
      lane.waiting.push({ fn, resolve, reject });
      this.pump(name);
    });
  }

  pump(name) {
    const lane = this.lane(name);
    const max = this.concurrency[name] || 1;
    while (lane.running < max && lane.waiting.length) {
      const job = lane.waiting.shift();
      lane.running++;
      Promise.resolve()
        .then(job.fn)
        .then(job.resolve, job.reject)
        .finally(() => {
          lane.running--;
          this.pump(name);
        });
    }
  }

  size(name) {
    const lane = this.lane(name);
    return lane.running + lane.waiting.length;
  }
}
