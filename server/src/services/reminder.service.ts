import { getMailConfig } from "../lib/mail-config.js";
import prisma from "../lib/prisma.js";
import { BOOKING_MAIL_INCLUDE, notifyReminder } from "./notifications.service.js";

/**
 * Nhắc giờ đá: với booking đã xác nhận sắp bắt đầu trong vòng REMINDER_HOURS_BEFORE giờ,
 * ghi một email nhắc và đánh dấu đã nhắc. Mỗi booking chỉ nhắc một lần (đánh dấu bằng một câu lệnh
 * có điều kiện, cộng khóa chống trùng của email).
 * Trả về số booking đã nhắc. Email tắt thì không làm gì và không đánh dấu.
 */
export async function sendDueReminders(now: Date = new Date()): Promise<number> {
  const config = getMailConfig();
  if (config.mode === "off") return 0;

  const until = new Date(now.getTime() + config.reminderHoursBefore * 60 * 60 * 1000);

  return prisma.$transaction(async (tx) => {
    const due = await tx.booking.findMany({
      where: {
        status: "confirmed",
        fieldType: { not: "block" },
        reminderSentAt: null,
        startsAt: { gt: now, lte: until },
      },
      include: BOOKING_MAIL_INCLUDE,
      take: 200,
    });

    let reminded = 0;
    for (const booking of due) {
      const { count } = await tx.booking.updateMany({
        where: { id: booking.id, reminderSentAt: null, status: "confirmed" },
        data: { reminderSentAt: now },
      });
      if (count === 1) {
        await notifyReminder(tx, booking);
        reminded++;
      }
    }
    return reminded;
  });
}
