import type { MailTransport } from "../lib/mail-transport.js";
import {
  claimDueEmails,
  markEmailFailed,
  markEmailSent,
  type ClaimedEmail,
} from "./email-outbox.service.js";

export const MAX_ATTEMPTS = 5;

// Chờ giữa các lần thử lại, theo số lần ĐÃ thử: 1 phút, 5 phút, 30 phút, 2 giờ
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

/** Thời gian chờ trước lần thử tiếp theo, hoặc null nếu đã thử đủ và nên bỏ cuộc. */
export function nextRetryDelayMs(
  attempts: number,
  maxAttempts: number = MAX_ATTEMPTS
): number | null {
  if (attempts >= maxAttempts) return null;
  return RETRY_DELAYS_MS[Math.min(Math.max(attempts, 1), RETRY_DELAYS_MS.length) - 1];
}

/** Nơi worker lấy và cập nhật email; tách ra để test mà không cần database. */
export interface OutboxStore {
  claim(limit: number): Promise<ClaimedEmail[]>;
  markSent(id: string): Promise<void>;
  markFailed(id: string, error: string, retryAt: Date | null): Promise<void>;
}

export const prismaOutboxStore: OutboxStore = {
  claim: claimDueEmails,
  markSent: markEmailSent,
  markFailed: markEmailFailed,
};

export interface EmailRunResult {
  sent: number;
  retrying: number;
  failed: number;
}

interface Options {
  transport: MailTransport;
  store?: OutboxStore;
  now?: () => Date;
  batchSize?: number;
  /** Tối đa bao nhiêu lô trong một lượt, để một lượt không kéo dài mãi. */
  maxBatches?: number;
  maxAttempts?: number;
}

/**
 * Gửi các email đến hạn. Mỗi email độc lập: một email lỗi không chặn các email khác.
 * Lỗi được ghi lại và thử lại với thời gian chờ tăng dần; hết số lần thì đánh dấu thất bại.
 */
export async function processEmailQueue({
  transport,
  store = prismaOutboxStore,
  now = () => new Date(),
  batchSize = 10,
  maxBatches = 5,
  maxAttempts = MAX_ATTEMPTS,
}: Options): Promise<EmailRunResult> {
  const result: EmailRunResult = { sent: 0, retrying: 0, failed: 0 };

  for (let batch = 0; batch < maxBatches; batch++) {
    const emails = await store.claim(batchSize);
    if (emails.length === 0) break;

    for (const email of emails) {
      try {
        await transport.send({
          to: email.to,
          subject: email.subject,
          text: email.text,
          html: email.html,
        });
        await store.markSent(email.id);
        result.sent++;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const delay = nextRetryDelayMs(email.attempts, maxAttempts);
        await store.markFailed(
          email.id,
          message,
          delay === null ? null : new Date(now().getTime() + delay)
        );
        if (delay === null) result.failed++;
        else result.retrying++;
      }
    }

    if (emails.length < batchSize) break;
  }

  return result;
}
