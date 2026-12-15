/**
 * Share one in-progress piece of work between concurrent callers on the same
 * server instance, so a double click or two open tabs do not pay for the same
 * AI call twice. `runExclusive` builds on this to cover other instances too.
 */
const inflight = new Map<string, Promise<unknown>>();

export function shareInflight<T>(key: string, work: () => Promise<T>): Promise<T> {
  const running = inflight.get(key) as Promise<T> | undefined;
  if (running) return running;
  const promise = (async () => work())().finally(() => {
    if (inflight.get(key) === promise) inflight.delete(key);
  });
  inflight.set(key, promise);
  return promise;
}
