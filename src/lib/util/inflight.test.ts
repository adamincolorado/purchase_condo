import { describe, expect, it, vi } from "vitest";
import { shareInflight } from "./inflight";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("shareInflight", () => {
  it("runs the work once for concurrent callers with the same key", async () => {
    const gate = deferred<string>();
    const work = vi.fn(() => gate.promise);
    const a = shareInflight("k1", work);
    const b = shareInflight("k1", work);
    gate.resolve("done");
    expect(await a).toBe("done");
    expect(await b).toBe("done");
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("runs different keys independently", async () => {
    const work = vi.fn(async () => "x");
    await Promise.all([shareInflight("a", work), shareInflight("b", work)]);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("starts new work once the first has finished", async () => {
    const work = vi.fn(async () => "x");
    await shareInflight("seq", work);
    await shareInflight("seq", work);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("shares a rejection with every waiter, then allows a retry", async () => {
    const gate = deferred<string>();
    const a = shareInflight("fail", () => gate.promise);
    const b = shareInflight("fail", async () => "unused");
    gate.reject(new Error("boom"));
    await expect(a).rejects.toThrow("boom");
    await expect(b).rejects.toThrow("boom");
    await expect(shareInflight("fail", async () => "second try")).resolves.toBe("second try");
  });

  it("turns a synchronous throw into a rejected promise and frees the key", async () => {
    const promise = shareInflight("sync", () => {
      throw new Error("sync boom");
    });
    await expect(promise).rejects.toThrow("sync boom");
    await expect(shareInflight("sync", async () => "ok")).resolves.toBe("ok");
  });
});
