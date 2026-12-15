import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chunk, errorMessage, fetchJson, fetchWithTimeout, HttpError, mapLimit, sleep } from "./async";

describe("mapLimit", () => {
  it("returns results in input order even when workers finish out of order", async () => {
    const delays = [30, 5, 20, 1];
    const result = await mapLimit(delays, 4, async (ms, i) => {
      await sleep(ms);
      return `${i}:${ms}`;
    });
    expect(result).toEqual(["0:30", "1:5", "2:20", "3:1"]);
  });

  it("never runs more than `limit` workers at once, and does use the full limit", async () => {
    let active = 0;
    let peak = 0;
    await mapLimit(Array.from({ length: 12 }, (_, i) => i), 3, async () => {
      active++;
      peak = Math.max(peak, active);
      await sleep(5);
      active--;
    });
    expect(peak).toBe(3);
  });

  it("passes the index", async () => {
    expect(await mapLimit(["a", "b"], 1, async (item, i) => `${item}${i}`)).toEqual(["a0", "b1"]);
  });

  it("handles an empty list without calling the worker", async () => {
    const worker = vi.fn();
    expect(await mapLimit([], 5, worker)).toEqual([]);
    expect(worker).not.toHaveBeenCalled();
  });

  it("treats a limit below 1 as 1", async () => {
    let active = 0;
    let peak = 0;
    await mapLimit([1, 2, 3], 0, async () => {
      active++;
      peak = Math.max(peak, active);
      await sleep(1);
      active--;
    });
    expect(peak).toBe(1);
  });

  it("rejects when a worker rejects", async () => {
    await expect(
      mapLimit([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error("boom");
        return n;
      }),
    ).rejects.toThrow("boom");
  });

  it("stops handing out new items after a rejection in a single lane", async () => {
    const seen: number[] = [];
    await expect(
      mapLimit([1, 2, 3, 4], 1, async (n) => {
        seen.push(n);
        if (n === 2) throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(seen).toEqual([1, 2]);
  });
});

describe("sleep", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves after the given time when there is no signal", async () => {
    const done = vi.fn();
    void sleep(1_000).then(done);
    await vi.advanceTimersByTimeAsync(999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("resolves after the given time when a signal is given but never aborts", async () => {
    const controller = new AbortController();
    const done = vi.fn();
    void sleep(500, controller.signal).then(done);
    await vi.advanceTimersByTimeAsync(499);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("resolves as soon as the signal aborts, without rejecting", async () => {
    const controller = new AbortController();
    const done = vi.fn();
    const failed = vi.fn();
    void sleep(60_000, controller.signal).then(done, failed);
    await vi.advanceTimersByTimeAsync(100);
    expect(done).not.toHaveBeenCalled();
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(1);
    expect(failed).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resolves immediately when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const done = vi.fn();
    void sleep(60_000, controller.signal).then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("chunk", () => {
  it("splits into slices with a shorter last one", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
  it("returns an empty list for empty input", () => {
    expect(chunk([], 3)).toEqual([]);
  });
  it("returns one slice when the size exceeds the length", () => {
    expect(chunk([1, 2], 10)).toEqual([[1, 2]]);
  });
  it("does not mutate the input", () => {
    const input = [1, 2, 3];
    chunk(input, 2);
    expect(input).toEqual([1, 2, 3]);
  });
  // A non-positive size makes `i += size` never advance: an infinite loop that
  // exhausts memory. Documented rather than run.
  it("rejects a non-positive size instead of looping forever", () => {
    expect(() => chunk([1, 2], 0)).toThrow();
  });
});

describe("errorMessage", () => {
  it("reads Error messages, strings and falls back", () => {
    expect(errorMessage(new Error("bad"))).toBe("bad");
    expect(errorMessage("plain")).toBe("plain");
    expect(errorMessage(42)).toBe("Unknown error");
    expect(errorMessage(null)).toBe("Unknown error");
  });
});

describe("HttpError", () => {
  it("carries status, url and snippet", () => {
    const error = new HttpError("msg", 503, "https://x.test/a", "body");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("HttpError");
    expect([error.status, error.url, error.bodySnippet]).toEqual([503, "https://x.test/a", "body"]);
  });
});

describe("fetchJson / fetchWithTimeout", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("parses a JSON body", async () => {
    fetchMock.mockResolvedValue(new Response('{"a":1}', { status: 200 }));
    expect(await fetchJson("https://api.test/x")).toEqual({ a: 1 });
  });

  it("never caches and forwards init options", async () => {
    fetchMock.mockResolvedValue(new Response("{}"));
    await fetchJson("https://api.test/x", { method: "POST", body: "{}", headers: { "X-A": "1" } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.test/x");
    expect(init).toMatchObject({ cache: "no-store", method: "POST", body: "{}", headers: { "X-A": "1" } });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("maps a non-2xx response to HttpError with status and a body snippet", async () => {
    fetchMock.mockResolvedValue(new Response("x".repeat(2000), { status: 429 }));
    const error = await fetchJson("https://api.test/limited").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    const http = error as HttpError;
    expect(http.status).toBe(429);
    expect(http.url).toBe("https://api.test/limited");
    expect(http.message).toBe("HTTP 429 from api.test");
    expect(http.bodySnippet).toHaveLength(500);
  });

  it("maps a 2xx non-JSON body to HttpError carrying the status", async () => {
    fetchMock.mockResolvedValue(new Response("<html>oops</html>", { status: 200 }));
    const error = (await fetchJson("https://api.test/html").catch((e: unknown) => e)) as HttpError;
    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(200);
    expect(error.message).toBe("Non-JSON response from api.test");
    expect(error.bodySnippet).toBe("<html>oops</html>");
  });

  it("treats an empty 2xx body as non-JSON", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 200 }));
    await expect(fetchJson("https://api.test/empty")).rejects.toBeInstanceOf(HttpError);
  });

  it("propagates network errors unchanged", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(fetchJson("https://api.test/x")).rejects.toThrow("fetch failed");
  });

  it("aborts with a TimeoutError once timeoutMs elapses", async () => {
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const error = (await fetchWithTimeout("https://api.test/slow", { timeoutMs: 20 }).catch((e: unknown) => e)) as Error;
    expect(error.name).toBe("TimeoutError");
  });

  it("also honours a caller-provided abort signal", async () => {
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const controller = new AbortController();
    const pending = fetchWithTimeout("https://api.test/slow", { signal: controller.signal, timeoutMs: 60_000 }).catch(
      (e: unknown) => e,
    );
    controller.abort();
    expect(((await pending) as Error).name).toBe("AbortError");
  });

  it("defaults to a 20 second timeout", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockResolvedValue(new Response("{}"));
    await fetchJson("https://api.test/x");
    expect(spy).toHaveBeenCalledWith(20_000);
    spy.mockRestore();
  });
});
