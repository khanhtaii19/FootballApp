import {
  formatDayVn,
  formatRangeVn,
  formatTimeVn,
  formatVnd,
  fieldTypeLabel,
} from "./format.js";
import { describeSchedule, type SeriesSchedule } from "./recurrence.js";

/**
 * Nội dung các email thông báo (tiếng Việt). Hàm thuần: nhận dữ liệu thường, trả về
 * { subject, text, html }. Mọi chuỗi đưa vào HTML đều được escape để tên khách
 * hay ghi chú không thể chèn mã vào email.
 */

export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ─── Dữ liệu đầu vào ─────────────────────────────────

export interface BookingMailData {
  id: string;
  fieldType: string;
  startsAt: Date;
  endsAt: Date;
  zones: string[]; // ["A1"] hoặc ["A1","A2","A3"]
  totalAmount: number;
  deposit: number;
  customerName: string;
  customerPhone?: string | null;
  paymentCode: string;
  expiresAt?: Date | null;
  /** Buổi thuộc lịch cố định */
  isSeries?: boolean;
}

export interface MailContext {
  /** Địa chỉ gốc website; rỗng thì bỏ đường dẫn. */
  appUrl: string;
}

// ─── Khung email ─────────────────────────────────────

interface Block {
  heading: string;
  intro: string;
  /** Các dòng "nhãn: giá trị" */
  rows: [string, string][];
  /** Đoạn kết (văn bản thường) */
  outro?: string;
  link?: { label: string; url: string };
}

function render(subject: string, block: Block): EmailContent {
  const textLines = [
    block.intro,
    "",
    ...block.rows.map(([label, value]) => `${label}: ${value}`),
    ...(block.outro ? ["", block.outro] : []),
    ...(block.link ? ["", `${block.link.label}: ${block.link.url}`] : []),
    "",
    "— Sân Bóng",
  ];

  const rows = block.rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 12px 4px 0;color:#6b7280">${escapeHtml(label)}</td>` +
        `<td style="padding:4px 0;font-weight:600">${escapeHtml(value)}</td></tr>`
    )
    .join("");

  const html =
    `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;color:#111827">` +
    `<h2 style="margin:0 0 12px;color:#15803d">${escapeHtml(block.heading)}</h2>` +
    `<p style="margin:0 0 12px">${escapeHtml(block.intro)}</p>` +
    `<table style="border-collapse:collapse;margin:0 0 12px">${rows}</table>` +
    (block.outro ? `<p style="margin:0 0 12px">${escapeHtml(block.outro)}</p>` : "") +
    (block.link
      ? `<p style="margin:0 0 12px"><a href="${escapeHtml(block.link.url)}" style="display:inline-block;background:#15803d;color:#fff;` +
        `padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">${escapeHtml(block.link.label)}</a></p>`
      : "") +
    `<p style="margin:16px 0 0;color:#6b7280;font-size:13px">Sân Bóng</p>` +
    `</div>`;

  return { subject, text: textLines.join("\n"), html };
}

function bookingRows(b: BookingMailData): [string, string][] {
  return [
    ["Sân", `${fieldTypeLabel(b.fieldType)} (${b.zones.join(", ")})`],
    ["Ngày", formatDayVn(b.startsAt)],
    ["Giờ", formatRangeVn(b.startsAt, b.endsAt)],
    ["Tổng tiền", formatVnd(b.totalAmount)],
  ];
}

function bookingLink(ctx: MailContext, id: string, path: string): string {
  return ctx.appUrl ? `${ctx.appUrl}${path.replace(":id", id)}` : "";
}

function optionalLink(label: string, url: string): Pick<Block, "link"> {
  return url ? { link: { label, url } } : {};
}

// ─── Email gửi cho khách ─────────────────────────────

export function bookingCreatedForCustomer(
  b: BookingMailData,
  ctx: MailContext
): EmailContent {
  const deadline = b.expiresAt ? `trước ${formatTimeVn(b.expiresAt)}` : "sớm";
  return render(`Đặt sân thành công: vui lòng chuyển khoản cọc ${deadline}`, {
    heading: "Đã giữ chỗ cho bạn",
    intro: `Chào ${b.customerName}, bạn đã đặt sân thành công. Hãy chuyển khoản tiền cọc ${deadline} để giữ chỗ.`,
    rows: [
      ...bookingRows(b),
      ["Tiền cọc", formatVnd(b.deposit)],
      ["Nội dung chuyển khoản", b.paymentCode],
    ],
    outro: "Quá hạn mà chưa chuyển khoản, chỗ sẽ được nhả cho người khác.",
    ...optionalLink(
      "Xem mã QR và thanh toán",
      bookingLink(ctx, b.id, "/bookings/:id/pay")
    ),
  });
}

export function bookingConfirmedForCustomer(
  b: BookingMailData,
  ctx: MailContext
): EmailContent {
  return render("Đã xác nhận đặt sân của bạn", {
    heading: "Đặt sân đã được xác nhận",
    intro: `Chào ${b.customerName}, chủ sân đã nhận tiền cọc. Hẹn gặp bạn ở sân!`,
    rows: [
      ...bookingRows(b),
      ["Còn lại thanh toán tại sân", formatVnd(Math.max(b.totalAmount - b.deposit, 0))],
    ],
    ...optionalLink("Xem lịch của tôi", ctx.appUrl ? `${ctx.appUrl}/my-bookings` : ""),
  });
}

export interface RefundInfo {
  eligible: boolean;
  amount: number;
  message: string;
}

export function bookingCancelledForCustomer(
  b: BookingMailData,
  info: { cancelledByOwner: boolean; refund: RefundInfo },
  ctx: MailContext
): EmailContent {
  const who = info.cancelledByOwner ? "Chủ sân đã hủy" : "Bạn đã hủy";
  const refundLine = info.refund.eligible
    ? `Tiền cọc ${formatVnd(info.refund.amount)} sẽ được chủ sân hoàn lại cho bạn.`
    : info.refund.amount === 0 && info.refund.message
      ? `${info.refund.message}.`
      : "";
  return render(`${who} đặt sân ${formatDayVn(b.startsAt)}`, {
    heading: `${who} đặt sân`,
    intro: `Chào ${b.customerName}, ${who.toLowerCase()} đặt sân dưới đây.`,
    rows: bookingRows(b),
    outro: refundLine || undefined,
    ...optionalLink("Đặt sân mới", ctx.appUrl ? `${ctx.appUrl}/book` : ""),
  });
}

export function bookingExpiredForCustomer(
  b: BookingMailData,
  ctx: MailContext
): EmailContent {
  return render("Đặt sân đã hết hạn giữ chỗ", {
    heading: "Hết hạn giữ chỗ",
    intro: `Chào ${b.customerName}, bạn chưa chuyển khoản tiền cọc kịp nên chỗ đã được nhả. Bạn có thể đặt lại nếu sân còn trống.`,
    rows: bookingRows(b),
    ...optionalLink("Đặt sân lại", ctx.appUrl ? `${ctx.appUrl}/book` : ""),
  });
}

export function bookingReminderForCustomer(
  b: BookingMailData,
  ctx: MailContext
): EmailContent {
  return render(`Nhắc lịch: ${formatRangeVn(b.startsAt, b.endsAt)} hôm nay`, {
    heading: "Sắp đến giờ đá",
    intro: `Chào ${b.customerName}, bạn có lịch đá sắp tới. Chúc bạn một trận vui vẻ!`,
    rows: [
      ...bookingRows(b),
      ...(b.isSeries ? ([["Thanh toán", "Tại sân"]] as [string, string][]) : []),
    ],
    ...optionalLink("Xem lịch của tôi", ctx.appUrl ? `${ctx.appUrl}/my-bookings` : ""),
  });
}

export function refundPaidForCustomer(b: BookingMailData, amount: number): EmailContent {
  return render("Chủ sân đã hoàn tiền cọc", {
    heading: "Đã hoàn tiền cọc",
    intro: `Chào ${b.customerName}, chủ sân đã hoàn lại tiền cọc cho booking đã hủy của bạn.`,
    rows: [...bookingRows(b), ["Số tiền hoàn", formatVnd(amount)]],
    outro: "Nếu chưa nhận được tiền, hãy liên hệ trực tiếp với sân.",
  });
}

// ─── Email gửi cho chủ sân ───────────────────────────

export function bookingCreatedForOwner(
  b: BookingMailData,
  ctx: MailContext
): EmailContent {
  return render(
    `Booking mới chờ cọc: ${b.customerName}, ${formatRangeVn(b.startsAt, b.endsAt)}`,
    {
      heading: "Có booking mới chờ thanh toán cọc",
      intro: "Khách vừa đặt sân và đang chờ chuyển khoản tiền cọc.",
      rows: [
        [
          "Khách",
          b.customerPhone ? `${b.customerName} (${b.customerPhone})` : b.customerName,
        ],
        ...bookingRows(b),
        ["Tiền cọc", formatVnd(b.deposit)],
        ["Mã đối chiếu", b.paymentCode],
      ],
      ...optionalLink("Mở trang xử lý", ctx.appUrl ? `${ctx.appUrl}/owner/bookings` : ""),
    }
  );
}

export function bookingCancelledForOwner(
  b: BookingMailData,
  info: { refund: RefundInfo },
  ctx: MailContext
): EmailContent {
  return render(`Khách hủy đặt sân: ${b.customerName}, ${formatDayVn(b.startsAt)}`, {
    heading: "Khách đã hủy đặt sân",
    intro: `${b.customerName} đã hủy một booking đã xác nhận.`,
    rows: [
      [
        "Khách",
        b.customerPhone ? `${b.customerName} (${b.customerPhone})` : b.customerName,
      ],
      ...bookingRows(b),
    ],
    outro: info.refund.eligible
      ? `Cần hoàn lại tiền cọc ${formatVnd(info.refund.amount)} cho khách, sau đó bấm "Đã hoàn cọc" trong trang xử lý.`
      : info.refund.message
        ? `${info.refund.message}.`
        : undefined,
    ...optionalLink("Mở trang xử lý", ctx.appUrl ? `${ctx.appUrl}/owner/bookings` : ""),
  });
}

// ─── Lịch cố định ────────────────────────────────────

export interface SeriesMailData {
  id: string;
  customerName: string;
  fieldType: string;
  schedule: SeriesSchedule;
  note?: string | null;
}

export function seriesCreatedForCustomer(
  s: SeriesMailData,
  info: { created: Date[]; conflictDates: string[] },
  ctx: MailContext
): EmailContent {
  const sample = info.created.slice(0, 4).map((d) => formatDayVn(d));
  return render("Lịch đá cố định của bạn đã được tạo", {
    heading: "Đã tạo lịch cố định",
    intro: `Chào ${s.customerName}, chủ sân đã tạo lịch đá cố định cho bạn. Thanh toán tại sân.`,
    rows: [
      ["Sân", fieldTypeLabel(s.fieldType)],
      ["Lịch", describeSchedule(s.schedule)],
      ["Các buổi sắp tới", sample.join("; ") || "—"],
      ...(info.conflictDates.length > 0
        ? ([["Buổi bị trùng, chưa giữ được", info.conflictDates.join(", ")]] as [
            string,
            string,
          ][])
        : []),
    ],
    outro:
      "Muốn nghỉ một tuần, bạn chỉ cần hủy buổi đó trong mục Lịch của tôi; hủy cả chuỗi cũng làm ở đó.",
    ...optionalLink("Xem lịch của tôi", ctx.appUrl ? `${ctx.appUrl}/my-bookings` : ""),
  });
}

export function seriesConflictNotice(
  s: SeriesMailData,
  date: string,
  audience: "owner" | "customer",
  ctx: MailContext
): EmailContent {
  const who =
    audience === "owner" ? `Lịch cố định của ${s.customerName}` : "Lịch cố định của bạn";
  return render(`${who}: buổi ${date} bị trùng, chưa giữ được chỗ`, {
    heading: "Một buổi lịch cố định bị trùng",
    intro:
      audience === "owner"
        ? `Buổi ngày ${date} của lịch cố định ${s.customerName} không giữ được chỗ vì sân đã có người đặt hoặc bị khóa. Hãy liên hệ khách để sắp xếp lại.`
        : `Buổi ngày ${date} trong lịch cố định của bạn chưa giữ được chỗ vì sân đã có người đặt. Chủ sân sẽ liên hệ để sắp xếp lại.`,
    rows: [
      ["Khách", s.customerName],
      ["Sân", fieldTypeLabel(s.fieldType)],
      ["Lịch", describeSchedule(s.schedule)],
      ["Buổi bị trùng", date],
    ],
    ...optionalLink(
      audience === "owner" ? "Mở lịch cố định" : "Xem lịch của tôi",
      ctx.appUrl
        ? `${ctx.appUrl}${audience === "owner" ? "/owner/series" : "/my-bookings"}`
        : ""
    ),
  });
}

export function seriesCancelledNotice(
  s: SeriesMailData,
  info: { cancelledByOwner: boolean; cancelledCount: number },
  audience: "owner" | "customer",
  ctx: MailContext
): EmailContent {
  const who = info.cancelledByOwner ? "Chủ sân" : s.customerName;
  return render(
    audience === "owner"
      ? `${s.customerName} đã hủy lịch cố định`
      : "Lịch cố định của bạn đã bị hủy",
    {
      heading: "Đã hủy lịch cố định",
      intro: `${who} đã hủy lịch cố định, các buổi sắp tới đã được nhả chỗ.`,
      rows: [
        ["Khách", s.customerName],
        ["Sân", fieldTypeLabel(s.fieldType)],
        ["Lịch", describeSchedule(s.schedule)],
        ["Số buổi đã hủy", String(info.cancelledCount)],
      ],
      ...optionalLink(
        audience === "owner" ? "Mở lịch cố định" : "Xem lịch của tôi",
        ctx.appUrl
          ? `${ctx.appUrl}${audience === "owner" ? "/owner/series" : "/my-bookings"}`
          : ""
      ),
    }
  );
}
