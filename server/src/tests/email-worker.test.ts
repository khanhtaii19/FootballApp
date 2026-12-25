import { describe, expect, it, vi } from "vitest";
import type { MailMessage, MailTransport } from "../lib/mail-transport.js";
import type { ClaimedEmail } from "../services/email-outbox.service.js";
import {
  MAX_ATTEMPTS,
  nextRetryDelayMs,
  processEmailQueue,
  type OutboxStore,
} from "../services/email-worker.service.js";

const mail = (id: string, attempts = 1): ClaimedEmail => ({
  id,
  to: `${id}@example.com`,
  subject: `Chủ đề ${id}`,
  text: "nội dung",
  html: "<p>nội dung</p>",
  attempts,
});

function makeStore(batches: ClaimedEmail[][]) {
  const queue = [...batches];
  const store = {
    claim: vi.fn(async () => queue.shift() ?? []),
    markSent: vi.fn(async () => {}),
    markFailed: vi.fn(async () => {}),
  };
  return store satisfies OutboxStore;
}

const transportOf = (send: (m: MailMessage) => Promise<void>): MailTransport => ({
  send: vi.fn(send),
  close: vi.fn(),
});

describe("nextRetryDelayMs", () => {
  it("backs off 1 min, 5 min, 30 min, 2 h and then gives up", () => {
    expect(nextRetryDelayMs(1)).toBe(60_000);
    expect(nextRetryDelayMs(2)).toBe(5 * 60_000);
    expect(nextRetryDelayMs(3)).toBe(30 * 60_000);
    expect(nextRetryDelayMs(4)).toBe(2 * 60 * 60_000);
    expect(nextRetryDelayMs(MAX_ATTEMPTS)).toBeNull();
    expect(nextRetryDelayMs(MAX_ATTEMPTS + 3)).toBeNull();
  });

  it("treats a missing attempt count as the first attempt", () => {
    expect(nextRetryDelayMs(0)).toBe(60_000);
  });

  it("honours a custom limit", () => {
    expect(nextRetryDelayMs(2, 2)).toBeNull();
    expect(nextRetryDelayMs(1, 2)).toBe(60_000);
  });
});

describe("processEmailQueue", () => {
  it("sends every claimed email and marks it sent", async () => {
    const store = makeStore([[mail("a"), mail("b")]]);
    const transport = transportOf(async () => {});

    const result = await processEmailQueue({ transport, store });

    expect(result).toEqual({ sent: 2, retrying: 0, failed: 0 });
    expect(transport.send).toHaveBeenCalledTimes(2);
    expect(transport.send).toHaveBeenCalledWith({
      to: "a@example.com",
      subject: "Chủ đề a",
      text: "nội dung",
      html: "<p>nội dung</p>",
    });
    expect(store.markSent).toHaveBeenCalledWith("a");
    expect(store.markSent).toHaveBeenCalledWith("b");
    expect(store.markFailed).not.toHaveBeenCalled();
  });

  it("does nothing when the queue is empty", async () => {
    const store = makeStore([]);
    const transport = transportOf(async () => {});
    expect(await processEmailQueue({ transport, store })).toEqual({
      sent: 0,
      retrying: 0,
      failed: 0,
    });
    expect(transport.send).not.toHaveBeenCalled();
  });

  it("schedules a retry with backoff when sending fails", async () => {
    const store = makeStore([[mail("a", 1)]]);
    const now = new Date("2030-01-01T00:00:00Z");
    const transport = transportOf(async () => {
      throw new Error("SMTP down");
    });

    const result = await processEmailQueue({ transport, store, now: () => now });

    expect(result).toEqual({ sent: 0, retrying: 1, failed: 0 });
    expect(store.markSent).not.toHaveBeenCalled();
    expect(store.markFailed).toHaveBeenCalledWith(
      "a",
      "SMTP down",
      new Date("2030-01-01T00:01:00Z")
    );
  });

  it("gives up after the last allowed attempt", async () => {
    const store = makeStore([[mail("a", MAX_ATTEMPTS)]]);
    const transport = transportOf(async () => {
      throw new Error("still down");
    });

    const result = await processEmailQueue({ transport, store });

    expect(result).toEqual({ sent: 0, retrying: 0, failed: 1 });
    expect(store.markFailed).toHaveBeenCalledWith("a", "still down", null);
  });

  it("keeps going after one email fails", async () => {
    const store = makeStore([[mail("bad"), mail("good")]]);
    const transport = transportOf(async (m) => {
      if (m.to.startsWith("bad")) throw new Error("rejected");
    });

    const result = await processEmailQueue({ transport, store });

    expect(result).toEqual({ sent: 1, retrying: 1, failed: 0 });
    expect(store.markSent).toHaveBeenCalledWith("good");
  });

  it("handles non-Error failures", async () => {
    const store = makeStore([[mail("a")]]);
    const transport = transportOf(async () => {
      throw "chuỗi lỗi";
    });
    await processEmailQueue({ transport, store });
    expect(store.markFailed).toHaveBeenCalledWith("a", "chuỗi lỗi", expect.any(Date));
  });

  it("drains several batches but stops at maxBatches", async () => {
    const full = (prefix: string) =>
      Array.from({ length: 2 }, (_, i) => mail(`${prefix}${i}`));
    const store = makeStore([full("a"), full("b"), full("c"), full("d")]);
    const transport = transportOf(async () => {});

    const result = await processEmailQueue({
      transport,
      store,
      batchSize: 2,
      maxBatches: 3,
    });

    expect(result.sent).toBe(6);
    expect(store.claim).toHaveBeenCalledTimes(3);
  });

  it("stops early when a batch comes back short", async () => {
    const store = makeStore([[mail("a")], [mail("b")]]);
    const transport = transportOf(async () => {});

    const result = await processEmailQueue({ transport, store, batchSize: 10 });

    expect(result.sent).toBe(1);
    expect(store.claim).toHaveBeenCalledTimes(1);
  });
});
