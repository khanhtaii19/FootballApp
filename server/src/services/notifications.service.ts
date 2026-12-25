import type { Prisma } from "@prisma/client";
import * as templates from "../lib/email-templates.js";
import { getMailConfig, type MailConfig } from "../lib/mail-config.js";
import { getPaymentCode } from "../lib/payment.js";
import type { SeriesSchedule } from "../lib/recurrence.js";
import prisma from "../lib/prisma.js";
import { enqueueEmails, type OutboxEmail } from "./email-outbox.service.js";

/**
 * Tạo email thông báo cho từng sự kiện và ghi vào hàng đợi (outbox) trong CÙNG transaction với
 * thay đổi gây ra sự kiện. Gửi thật là việc của worker nền.
 *
 * - Email tắt (mode "off") thì không làm gì cả: không tốn truy vấn, không thay đổi hành vi.
 * - Lỗi khi DỰNG nội dung email chỉ được ghi log, không bao giờ làm hỏng việc đặt sân.
 * - Mỗi email có dedupeKey nên gọi lặp một sự kiện không gửi trùng.
 */

type Client = Prisma.TransactionClient | typeof prisma;

/** Phần của booking cần để dựng email; đưa vào `include` khi truy vấn. */
export const BOOKING_MAIL_INCLUDE = {
  user: { select: { name: true, email: true, phone: true } },
  bookingZones: { include: { zone: { select: { name: true } } } },
} satisfies Prisma.BookingInclude;

export interface BookingForMail {
  id: string;
  fieldType: string;
  startsAt: Date;
  endsAt: Date;
  totalAmount: number;
  deposit: number;
  expiresAt: Date | null;
  seriesId: string | null;
  user: { name: string; email: string; phone: string | null };
  bookingZones: { zone: { name: string } }[];
}

export interface SeriesForMail {
  id: string;
  fieldType: string;
  startDate: Date;
  endDate: Date | null;
  startTime: string;
  duration: number;
  note: string | null;
  user: { name: string; email: string };
}

export interface RefundForMail {
  eligible: boolean;
  amount: number;
  message: string;
}

function toBookingData(b: BookingForMail): templates.BookingMailData {
  return {
    id: b.id,
    fieldType: b.fieldType,
    startsAt: b.startsAt,
    endsAt: b.endsAt,
    zones: b.bookingZones.map((z) => z.zone.name),
    totalAmount: b.totalAmount,
    deposit: b.deposit,
    customerName: b.user.name,
    customerPhone: b.user.phone,
    paymentCode: getPaymentCode(b.id),
    expiresAt: b.expiresAt,
    isSeries: b.seriesId !== null,
  };
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

function toSeriesData(s: SeriesForMail): templates.SeriesMailData {
  return {
    id: s.id,
    customerName: s.user.name,
    fieldType: s.fieldType,
    note: s.note,
    schedule: {
      startDate: isoDate(s.startDate),
      endDate: s.endDate ? isoDate(s.endDate) : null,
      startTime: s.startTime,
      duration: s.duration,
    } satisfies SeriesSchedule,
  };
}

/** Chủ sân nhận thông báo: danh sách cấu hình sẵn, hoặc mọi tài khoản chủ sân. */
async function ownerRecipients(client: Client, config: MailConfig): Promise<string[]> {
  if (config.ownerNotifyEmails.length > 0) return config.ownerNotifyEmails;
  const owners = await client.user.findMany({
    where: { role: "owner" },
    select: { email: true },
  });
  return owners.map((o) => o.email);
}

function toOutbox(
  to: string,
  content: templates.EmailContent,
  dedupeKey: string
): OutboxEmail {
  return {
    to,
    subject: content.subject,
    text: content.text,
    html: content.html,
    dedupeKey,
  };
}

async function enqueueSafely(
  client: Client,
  build: (config: MailConfig) => Promise<OutboxEmail[]> | OutboxEmail[]
): Promise<void> {
  const config = getMailConfig();
  if (config.mode === "off") return;

  let emails: OutboxEmail[];
  try {
    emails = await build(config);
  } catch (error) {
    console.error("⚠️  Không tạo được email thông báo:", error);
    return;
  }
  await enqueueEmails(client, emails);
}

// ─── Booking ─────────────────────────────────────────

/** Khách vừa đặt sân: báo khách (kèm hạn chuyển cọc) và báo chủ sân. */
export async function notifyBookingCreated(client: Client, booking: BookingForMail) {
  await enqueueSafely(client, async (config) => {
    const ctx = { appUrl: config.appUrl };
    const data = toBookingData(booking);
    const emails = [
      toOutbox(
        booking.user.email,
        templates.bookingCreatedForCustomer(data, ctx),
        `booking-created:${booking.id}:customer`
      ),
    ];
    for (const owner of await ownerRecipients(client, config)) {
      emails.push(
        toOutbox(
          owner,
          templates.bookingCreatedForOwner(data, ctx),
          `booking-created:${booking.id}:owner:${owner}`
        )
      );
    }
    return emails;
  });
}

export async function notifyBookingConfirmed(client: Client, booking: BookingForMail) {
  await enqueueSafely(client, (config) => [
    toOutbox(
      booking.user.email,
      templates.bookingConfirmedForCustomer(toBookingData(booking), {
        appUrl: config.appUrl,
      }),
      `booking-confirmed:${booking.id}`
    ),
  ]);
}

/**
 * Hủy booking: khách luôn nhận email (kèm kết quả hoàn cọc).
 * Chủ sân chỉ được báo khi KHÁCH hủy một booking đã xác nhận (cần hoàn cọc/nhả lịch).
 */
export async function notifyBookingCancelled(
  client: Client,
  booking: BookingForMail,
  info: { cancelledByOwner: boolean; wasConfirmed: boolean; refund: RefundForMail }
) {
  await enqueueSafely(client, async (config) => {
    const ctx = { appUrl: config.appUrl };
    const data = toBookingData(booking);
    const emails = [
      toOutbox(
        booking.user.email,
        templates.bookingCancelledForCustomer(
          data,
          { cancelledByOwner: info.cancelledByOwner, refund: info.refund },
          ctx
        ),
        `booking-cancelled:${booking.id}:customer`
      ),
    ];
    if (info.wasConfirmed && !info.cancelledByOwner) {
      for (const owner of await ownerRecipients(client, config)) {
        emails.push(
          toOutbox(
            owner,
            templates.bookingCancelledForOwner(data, { refund: info.refund }, ctx),
            `booking-cancelled:${booking.id}:owner:${owner}`
          )
        );
      }
    }
    return emails;
  });
}

export async function notifyBookingsExpired(client: Client, bookings: BookingForMail[]) {
  if (bookings.length === 0) return;
  await enqueueSafely(client, (config) =>
    bookings.map((b) =>
      toOutbox(
        b.user.email,
        templates.bookingExpiredForCustomer(toBookingData(b), { appUrl: config.appUrl }),
        `booking-expired:${b.id}`
      )
    )
  );
}

export async function notifyRefundPaid(
  client: Client,
  booking: BookingForMail,
  amount: number
) {
  await enqueueSafely(client, () => [
    toOutbox(
      booking.user.email,
      templates.refundPaidForCustomer(toBookingData(booking), amount),
      `refund-paid:${booking.id}`
    ),
  ]);
}

export async function notifyReminder(client: Client, booking: BookingForMail) {
  await enqueueSafely(client, (config) => [
    toOutbox(
      booking.user.email,
      templates.bookingReminderForCustomer(toBookingData(booking), {
        appUrl: config.appUrl,
      }),
      `reminder:${booking.id}`
    ),
  ]);
}

// ─── Lịch cố định ────────────────────────────────────

export async function notifySeriesCreated(
  client: Client,
  series: SeriesForMail,
  info: { created: Date[]; conflictDates: string[] }
) {
  await enqueueSafely(client, (config) => [
    toOutbox(
      series.user.email,
      templates.seriesCreatedForCustomer(toSeriesData(series), info, {
        appUrl: config.appUrl,
      }),
      `series-created:${series.id}`
    ),
  ]);
}

/** Một ngày của chuỗi không giữ được chỗ: báo cả chủ sân và khách, không bỏ qua im lặng. */
export async function notifySeriesConflict(
  client: Client,
  series: SeriesForMail,
  date: string
) {
  await enqueueSafely(client, async (config) => {
    const ctx = { appUrl: config.appUrl };
    const data = toSeriesData(series);
    const emails = [
      toOutbox(
        series.user.email,
        templates.seriesConflictNotice(data, date, "customer", ctx),
        `series-conflict:${series.id}:${date}:customer`
      ),
    ];
    for (const owner of await ownerRecipients(client, config)) {
      emails.push(
        toOutbox(
          owner,
          templates.seriesConflictNotice(data, date, "owner", ctx),
          `series-conflict:${series.id}:${date}:owner:${owner}`
        )
      );
    }
    return emails;
  });
}

export async function notifySeriesCancelled(
  client: Client,
  series: SeriesForMail,
  info: { cancelledByOwner: boolean; cancelledCount: number }
) {
  await enqueueSafely(client, async (config) => {
    const ctx = { appUrl: config.appUrl };
    const data = toSeriesData(series);
    const emails = [
      toOutbox(
        series.user.email,
        templates.seriesCancelledNotice(data, info, "customer", ctx),
        `series-cancelled:${series.id}:customer`
      ),
    ];
    if (!info.cancelledByOwner) {
      for (const owner of await ownerRecipients(client, config)) {
        emails.push(
          toOutbox(
            owner,
            templates.seriesCancelledNotice(data, info, "owner", ctx),
            `series-cancelled:${series.id}:owner:${owner}`
          )
        );
      }
    }
    return emails;
  });
}
