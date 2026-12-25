import type { Prisma } from "@prisma/client";
import prisma from "../lib/prisma.js";

/**
 * Hàng đợi email (transactional outbox).
 *
 * Email được GHI cùng transaction với thay đổi booking: hoặc cả hai cùng thành công, hoặc cả hai
 * cùng hủy. Việc GỬI diễn ra sau, ở worker nền, nên SMTP chậm hay lỗi không làm chậm hay làm hỏng
 * việc đặt sân, và email lỗi được thử lại. Giao hàng "ít nhất một lần": hiếm khi (ví dụ máy
 * chủ sập đúng lúc vừa gửi xong) một email có thể đến hai lần.
 */

export interface OutboxEmail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Khóa chống trùng: cùng khóa chỉ ghi một lần (ví dụ "booking-confirmed:abc123"). */
  dedupeKey: string;
}

export interface ClaimedEmail {
  id: string;
  to: string;
  subject: string;
  text: string;
  html: string | null;
  /** Số lần đã thử, tính cả lần đang xử lý. */
  attempts: number;
}

type Client = Prisma.TransactionClient | typeof prisma;

/** Ghi email vào hàng đợi; bỏ qua những email đã có cùng dedupeKey. Trả về số email mới thật sự. */
export async function enqueueEmails(
  client: Client,
  emails: OutboxEmail[]
): Promise<number> {
  if (emails.length === 0) return 0;
  const { count } = await client.emailOutbox.createMany({
    data: emails.map((e) => ({
      to: e.to,
      subject: e.subject,
      text: e.text,
      html: e.html,
      dedupeKey: e.dedupeKey,
    })),
    skipDuplicates: true, // ON CONFLICT DO NOTHING: không làm hỏng transaction đang chạy
  });
  return count;
}

/**
 * Lấy các email đến hạn gửi và đánh dấu "đang gửi". `FOR UPDATE SKIP LOCKED` giúp nhiều worker
 * (nhiều instance) không bao giờ lấy trùng cùng một email. Email kẹt ở trạng thái "đang gửi" quá
 * 5 phút (worker sập giữa chừng) được lấy lại.
 */
export async function claimDueEmails(limit: number): Promise<ClaimedEmail[]> {
  return prisma.$queryRaw<ClaimedEmail[]>`
    UPDATE email_outbox
    SET status = 'sending', attempts = attempts + 1, locked_at = now()
    WHERE id IN (
      SELECT id FROM email_outbox
      WHERE (status = 'pending' AND next_attempt_at <= now())
         OR (status = 'sending' AND locked_at < now() - interval '5 minutes')
      ORDER BY next_attempt_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, "to", subject, text, html, attempts`;
}

export async function markEmailSent(id: string): Promise<void> {
  await prisma.emailOutbox.update({
    where: { id },
    data: { status: "sent", sentAt: new Date(), lockedAt: null, lastError: null },
  });
}

/** retryAt = null nghĩa là bỏ cuộc (đã thử đủ số lần). */
export async function markEmailFailed(
  id: string,
  error: string,
  retryAt: Date | null
): Promise<void> {
  await prisma.emailOutbox.update({
    where: { id },
    data: {
      status: retryAt ? "pending" : "failed",
      nextAttemptAt: retryAt ?? undefined,
      lockedAt: null,
      lastError: error.slice(0, 500),
    },
  });
}
