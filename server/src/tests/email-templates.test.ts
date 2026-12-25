import { describe, expect, it } from "vitest";
import * as t from "../lib/email-templates.js";

const ctx = { appUrl: "https://sanbong.example.com" };
const booking: t.BookingMailData = {
  id: "clx1abcd2efgh3ij4k5l",
  fieldType: "five",
  startsAt: new Date("2030-01-03T11:00:00Z"), // 18:00 VN, thứ Năm
  endsAt: new Date("2030-01-03T12:30:00Z"), // 19:30 VN
  zones: ["A2"],
  totalAmount: 300000,
  deposit: 90000,
  customerName: "Nguyễn Văn A",
  customerPhone: "0901234567",
  paymentCode: "SBH3IJ4K5L",
  expiresAt: new Date("2030-01-03T01:15:00Z"), // 08:15 VN
};

describe("escapeHtml", () => {
  it("escapes the five dangerous characters", () => {
    expect(t.escapeHtml(`<a href="x">&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;"
    );
  });
});

describe("customer emails", () => {
  it("booking created: shows the deadline, deposit, transfer code and a payment link", () => {
    const mail = t.bookingCreatedForCustomer(booking, ctx);
    expect(mail.subject).toContain("trước 08:15");
    for (const part of [
      "Sân 5 (A2)",
      "Thứ",
      "03/01/2030",
      "18:00 - 19:30",
      "300.000đ",
      "90.000đ",
      "SBH3IJ4K5L",
    ]) {
      expect(mail.text).toContain(part);
      expect(mail.html).toContain(part);
    }
    expect(mail.text).toContain(
      "https://sanbong.example.com/bookings/clx1abcd2efgh3ij4k5l/pay"
    );
    expect(mail.html).toContain(
      'href="https://sanbong.example.com/bookings/clx1abcd2efgh3ij4k5l/pay"'
    );
  });

  it("booking created without an app url has no link, only text", () => {
    const mail = t.bookingCreatedForCustomer(booking, { appUrl: "" });
    expect(mail.text).not.toContain("http");
    expect(mail.html).not.toContain("<a ");
  });

  it("confirmed: states what remains to pay at the venue", () => {
    const mail = t.bookingConfirmedForCustomer(booking, ctx);
    expect(mail.text).toContain("210.000đ");
    expect(mail.subject).toContain("xác nhận");
  });

  it("cancelled by the customer, in time: promises the refund", () => {
    const mail = t.bookingCancelledForCustomer(
      booking,
      {
        cancelledByOwner: false,
        refund: {
          eligible: true,
          amount: 90000,
          message: "Hủy đúng hạn nên được hoàn đủ tiền cọc",
        },
      },
      ctx
    );
    expect(mail.subject).toContain("Bạn đã hủy");
    expect(mail.text).toContain("90.000đ sẽ được chủ sân hoàn lại");
  });

  it("cancelled by the owner: says so and explains the refund", () => {
    const mail = t.bookingCancelledForCustomer(
      booking,
      { cancelledByOwner: true, refund: { eligible: true, amount: 90000, message: "x" } },
      ctx
    );
    expect(mail.subject).toContain("Chủ sân đã hủy");
  });

  it("cancelled late: states the deposit is not refunded", () => {
    const mail = t.bookingCancelledForCustomer(
      booking,
      {
        cancelledByOwner: false,
        refund: {
          eligible: false,
          amount: 0,
          message: "Hủy quá sát giờ đá nên không được hoàn tiền cọc",
        },
      },
      ctx
    );
    expect(mail.text).toContain("không được hoàn tiền cọc");
    expect(mail.text).not.toContain("sẽ được chủ sân hoàn lại");
  });

  it("expired, reminder and refund-paid have sensible subjects", () => {
    expect(t.bookingExpiredForCustomer(booking, ctx).subject).toContain("hết hạn");
    expect(t.bookingReminderForCustomer(booking, ctx).subject).toContain("18:00 - 19:30");
    expect(t.refundPaidForCustomer(booking, 90000).text).toContain("90.000đ");
  });

  it("reminder for a series booking mentions paying at the venue", () => {
    expect(
      t.bookingReminderForCustomer({ ...booking, isSeries: true }, ctx).text
    ).toContain("Tại sân");
    expect(t.bookingReminderForCustomer(booking, ctx).text).not.toContain("Tại sân");
  });
});

describe("owner emails", () => {
  it("new booking: customer contact, deposit and the matching code", () => {
    const mail = t.bookingCreatedForOwner(booking, ctx);
    expect(mail.subject).toContain("Nguyễn Văn A");
    expect(mail.text).toContain("0901234567");
    expect(mail.text).toContain("SBH3IJ4K5L");
    expect(mail.text).toContain("/owner/bookings");
  });

  it("customer cancelled: tells the owner to refund and mark it", () => {
    const mail = t.bookingCancelledForOwner(
      booking,
      { refund: { eligible: true, amount: 90000, message: "x" } },
      ctx
    );
    expect(mail.text).toContain("hoàn lại tiền cọc 90.000đ");
    expect(mail.text).toContain("Đã hoàn cọc");
  });
});

describe("series emails", () => {
  const series: t.SeriesMailData = {
    id: "s1",
    customerName: "Đội Bóng Phố",
    fieldType: "seven",
    schedule: { startDate: "2030-01-03", startTime: "19:00", duration: 90 },
  };

  it("created: shows the schedule, upcoming dates and conflicts", () => {
    const mail = t.seriesCreatedForCustomer(
      series,
      {
        created: [new Date("2030-01-03T12:00:00Z"), new Date("2030-01-10T12:00:00Z")],
        conflictDates: ["2030-01-17"],
      },
      ctx
    );
    expect(mail.text).toContain("Thứ năm hàng tuần, 19:00 (90 phút)");
    expect(mail.text).toContain("03/01/2030");
    expect(mail.text).toContain("2030-01-17");
    expect(mail.text).toContain("Thanh toán tại sân");
  });

  it("conflict: owner and customer get different wording and links", () => {
    const owner = t.seriesConflictNotice(series, "2030-01-17", "owner", ctx);
    const customer = t.seriesConflictNotice(series, "2030-01-17", "customer", ctx);
    expect(owner.text).toContain("/owner/series");
    expect(customer.text).toContain("/my-bookings");
    expect(owner.subject).toContain("Đội Bóng Phố");
    expect(customer.subject).toContain("Lịch cố định của bạn");
  });

  it("cancelled: reports how many sessions were released", () => {
    const mail = t.seriesCancelledNotice(
      series,
      { cancelledByOwner: false, cancelledCount: 4 },
      "owner",
      ctx
    );
    expect(mail.text).toContain("Số buổi đã hủy: 4");
  });
});

describe("HTML safety", () => {
  it("never lets a customer name inject markup", () => {
    const evil = { ...booking, customerName: `<script>alert(1)</script> "x"` };
    for (const mail of [
      t.bookingCreatedForCustomer(evil, ctx),
      t.bookingCreatedForOwner(evil, ctx),
      t.bookingConfirmedForCustomer(evil, ctx),
    ]) {
      expect(mail.html).not.toContain("<script>");
      expect(mail.html).toContain("&lt;script&gt;");
    }
  });

  it("escapes series notes and names too", () => {
    const mail = t.seriesCreatedForCustomer(
      {
        id: "s",
        customerName: "<b>x</b>",
        fieldType: "five",
        schedule: { startDate: "2030-01-03", startTime: "19:00", duration: 60 },
      },
      { created: [], conflictDates: [] },
      ctx
    );
    expect(mail.html).not.toContain("<b>x</b>");
  });
});
