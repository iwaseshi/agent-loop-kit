// Exit: caps how many expensive steps (agent runs) of a loop happen at once.
//
// Put it around the step that costs money, not around a whole cycle: checking
// whether there is work is cheap and should never wait behind another target's
// slow work. The limit is read each time a slot is requested, so a config
// change applies without a restart.

export interface Limiter {
  /** Runs fn once a slot is free. `onWait` is called if it has to wait. */
  run<T>(fn: () => Promise<T>, onWait?: () => void): Promise<T>;
  readonly active: number;
}

export function createLimiter(limit: () => number): Limiter {
  let active = 0;
  const queue: (() => void)[] = [];

  // A freed slot is handed straight to the next waiter (active stays the same),
  // so a caller arriving in between cannot take it as well.
  const release = () => {
    const next = active <= limit() ? queue.shift() : undefined;
    if (next) next();
    else active -= 1;
  };

  return {
    get active() {
      return active;
    },
    async run(fn, onWait) {
      if (active >= limit()) {
        onWait?.();
        await new Promise<void>((resolve) => queue.push(resolve));
      } else {
        active += 1;
      }
      try {
        return await fn();
      } finally {
        release();
      }
    },
  };
}
