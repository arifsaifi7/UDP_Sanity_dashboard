const MAX = 8;
let active = 0;
const waiting: Array<() => void> = [];

function pump() {
  while (active < MAX && waiting.length) {
    const next = waiting.shift();
    if (next) next();
  }
}

/** Run dashboard Oracle calls a few at a time so the page stays responsive. */
export function scheduleQuery<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    let queued: (() => void) | null = null;
    const start = () => {
      queued = null;
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      active += 1;
      work()
        .then(resolve, reject)
        .finally(() => {
          active -= 1;
          pump();
        });
    };
    const onAbort = () => {
      if (!queued) return;
      const index = waiting.indexOf(queued);
      if (index >= 0) waiting.splice(index, 1);
      queued = null;
      reject(new DOMException('Aborted', 'AbortError'));
    };
    if (active < MAX) start();
    else {
      queued = start;
      waiting.push(start);
      signal?.addEventListener('abort', onAbort, { once: true });
    }
  });
}
