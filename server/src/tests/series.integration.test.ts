import request from "supertest";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import app from "../app.js";
import { generateTokens } from "../lib/jwt.js";
import prisma from "../lib/prisma.js";
import { sendDueReminders } from "../services/reminder.service.js";
import { extendActiveSeries } from "../services/series.service.js";
import {
  createUserWithRole,
  getDescribeDb,
  resetBookingData,
  resetUsers,
} from "./helpers/test-db.js";

const describeDb = await getDescribeDb();

// ─── Helpers ─────────────────────────────────────────

function futureDate(daysFromNow: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function futureUtc(daysFromNow: number, vnTime: string): string {
  const [year, month, day] = futureDate(daysFromNow).split("-").map(Number);
  const [hour, minute] = vnTime.split(":").map(Number);
  return new Date(Date.UTC(year, month - 1, day, hour - 7, minute)).toISOString();
}

const tokenOf = (user: { id: string; role: string }) =>
  generateTokens({ userId: user.id, role: user.role as "customer" | "owner" })
    .accessToken;

describeDb("Recurring series (integration)", () => {
  let ownerToken: string;
  let customerToken: string;
  let otherToken: string;
  let customerEmail: string;
  let customerId: string;
  let otherId: string;
  let previousMailMode: string | undefined;

  beforeAll(async () => {
    previousMailMode = process.env.MAIL_MODE;
    process.env.MAIL_MODE = "console"; // bật ghi email vào hàng đợi

    await resetUsers();
    const suffix = `series-${Date.now()}`;
    const { user: owner } = await createUserWithRole("owner", suffix);
    const { user: customer } = await createUserWithRole("customer", suffix);
    const { user: other } = await createUserWithRole("customer", `${suffix}-other`);
    ownerToken = tokenOf(owner);
    customerToken = tokenOf(customer);
    otherToken = tokenOf(other);
    customerEmail = customer.email;
    customerId = customer.id;
    otherId = other.id;
  });

  afterAll(async () => {
    if (previousMailMode === undefined) delete process.env.MAIL_MODE;
    else process.env.MAIL_MODE = previousMailMode;
    await resetBookingData();
    await resetUsers();
  });

  beforeEach(async () => {
    await resetBookingData();
  });

  const createSeries = (body: Record<string, unknown>, token = ownerToken) =>
    request(app).post("/api/series").set("Authorization", `Bearer ${token}`).send(body);

  const baseBody = () => ({
    customerEmail,
    fieldType: "five",
    startDate: futureDate(3),
    startTime: "19:00",
    duration: 90,
  });

  /**
   * Chiếm cả 2 mặt cỏ lúc `time` của ngày `days` bằng hai booking sân 7 ĐÃ XÁC NHẬN
   * (booking pending sẽ hết hạn khi test "tua" thời gian về sau).
   */
  async function fillBothSurfaces(days: number, time: string) {
    for (let i = 0; i < 2; i++) {
      await request(app)
        .post("/api/bookings")
        .set("Authorization", `Bearer ${otherToken}`)
        .send({ fieldType: "seven", startsAt: futureUtc(days, time), duration: 90 })
        .expect(201);
    }
    await prisma.booking.updateMany({
      where: { userId: otherId, status: "pending" },
      data: { status: "confirmed", expiresAt: null },
    });
  }

  // ─── Tạo chuỗi ─────────────────────────────────────

  it("creates one confirmed booking per week for the next four weeks", async () => {
    const res = await createSeries(baseBody()).expect(201);

    expect(res.body.created).toBe(4);
    expect(res.body.conflicts).toEqual([]);
    expect(res.body.series).toMatchObject({
      fieldType: "five",
      startTime: "19:00",
      duration: 90,
      status: "active",
      userId: customerId,
    });
    expect(res.body.schedule).toMatch(/hàng tuần, 19:00 \(90 phút\)/);

    const bookings = await prisma.booking.findMany({
      where: { seriesId: res.body.series.id },
      include: { bookingZones: true },
      orderBy: { startsAt: "asc" },
    });
    expect(bookings).toHaveLength(4);
    expect(bookings.map((b) => b.occurrenceDate?.toISOString().slice(0, 10))).toEqual([
      futureDate(3),
      futureDate(10),
      futureDate(17),
      futureDate(24),
    ]);
    for (const b of bookings) {
      expect(b).toMatchObject({
        status: "confirmed",
        deposit: 0,
        userId: customerId,
        fieldType: "five",
      });
      expect(b.totalAmount).toBeGreaterThan(0);
      expect(b.bookingZones).toHaveLength(1);
      expect(b.bookingZones[0].isActive).toBe(true);
      expect(b.startsAt.toISOString().slice(11, 16)).toBe("12:00"); // 19:00 giờ Việt Nam
    }
    // Đúng 7 ngày giữa các buổi
    expect(bookings[1].startsAt.getTime() - bookings[0].startsAt.getTime()).toBe(
      7 * 24 * 3600 * 1000
    );
  });

  it("occupies a whole surface (three zones) per session for seven-a-side", async () => {
    const res = await createSeries({ ...baseBody(), fieldType: "seven" }).expect(201);

    const zones = await prisma.bookingZone.findMany({
      where: { booking: { seriesId: res.body.series.id } },
      include: { zone: true },
    });
    expect(zones).toHaveLength(12); // 4 buổi x 3 vùng
    const perBooking = new Map<string, Set<string>>();
    for (const z of zones) {
      perBooking.set(
        z.bookingId,
        (perBooking.get(z.bookingId) ?? new Set()).add(z.zone.surface)
      );
    }
    for (const surfaces of perBooking.values()) expect(surfaces.size).toBe(1); // cùng một mặt cỏ
  });

  it("stops at the end date", async () => {
    const res = await createSeries({ ...baseBody(), endDate: futureDate(10) }).expect(
      201
    );
    expect(res.body.created).toBe(2); // ngày +3 và +10
  });

  it("blocks the slot for other customers", async () => {
    await createSeries({ ...baseBody(), fieldType: "seven" }).expect(201);
    // Buổi cố định chiếm 1 mặt cỏ, khách khác đặt được mặt còn lại nhưng không đặt thêm được lần hai
    await request(app)
      .post("/api/bookings")
      .set("Authorization", `Bearer ${otherToken}`)
      .send({ fieldType: "seven", startsAt: futureUtc(3, "19:00"), duration: 90 })
      .expect(201);
    const res = await request(app)
      .post("/api/bookings")
      .set("Authorization", `Bearer ${otherToken}`)
      .send({ fieldType: "seven", startsAt: futureUtc(3, "19:00"), duration: 90 });
    expect(res.status).toBe(409);
  });

  // ─── Kiểm tra dữ liệu ──────────────────────────────

  it("only lets the owner create a series", async () => {
    await createSeries(baseBody(), customerToken).expect(403);
    await request(app).post("/api/series").send(baseBody()).expect(401);
    expect(await prisma.recurringSeries.count()).toBe(0);
  });

  it("rejects an unknown customer with a helpful message", async () => {
    const res = await createSeries({
      ...baseBody(),
      customerEmail: "khong-co@test.local",
    }).expect(404);
    expect(res.body.error).toContain("đăng ký");
  });

  it("accepts the customer email in any letter case", async () => {
    await createSeries({
      ...baseBody(),
      customerEmail: customerEmail.toUpperCase(),
    }).expect(201);
  });

  it.each([
    ["a start date in the past", { startDate: futureDate(-2) }],
    ["a duration that is not allowed", { duration: 45 }],
    ["a time outside opening hours", { startTime: "03:00" }],
    ["a session that ends after closing", { startTime: "22:30", duration: 90 }],
    ["a time not on the booking step", { startTime: "19:10" }],
    ["an end date before the start", { endDate: futureDate(1) }],
    ["an impossible date", { startDate: "2030-02-31" }],
    ["a malformed time", { startTime: "7pm" }],
    ["an unknown pitch type", { fieldType: "eleven" }],
    ["a series longer than two years", { endDate: futureDate(900) }],
  ])("rejects %s with 400", async (_name, override) => {
    await createSeries({ ...baseBody(), ...override }).expect(400);
    expect(await prisma.recurringSeries.count()).toBe(0);
    expect(await prisma.booking.count()).toBe(0);
  });

  // ─── Xung đột ──────────────────────────────────────

  it("records a conflicting week instead of silently skipping it", async () => {
    await fillBothSurfaces(10, "19:00"); // tuần thứ hai không còn mặt cỏ nào
    const res = await createSeries({ ...baseBody(), fieldType: "seven" }).expect(201);

    expect(res.body.created).toBe(3);
    expect(res.body.conflicts).toEqual([futureDate(10)]);

    const conflicts = await prisma.seriesConflict.findMany({
      where: { seriesId: res.body.series.id },
    });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].occurrenceDate.toISOString().slice(0, 10)).toBe(futureDate(10));
    expect(conflicts[0].reason).toBe("no_zone_available");
  });

  it("creates nothing when every week conflicts", async () => {
    for (const days of [3, 10, 17, 24]) await fillBothSurfaces(days, "19:00");

    const res = await createSeries({ ...baseBody(), fieldType: "seven" }).expect(409);

    expect(res.body.error).toContain("không thể tạo");
    expect(await prisma.recurringSeries.count()).toBe(0); // rollback, không để lại chuỗi rỗng
    expect(await prisma.seriesConflict.count()).toBe(0);
  });

  // ─── Liệt kê ───────────────────────────────────────

  it("lists series for the owner (all) and the customer (own only), with upcoming sessions", async () => {
    await createSeries(baseBody()).expect(201);

    const mine = await request(app)
      .get("/api/series")
      .set("Authorization", `Bearer ${customerToken}`)
      .expect(200);
    expect(mine.body.series).toHaveLength(1);
    expect(mine.body.series[0]).toMatchObject({
      status: "active",
      scheduleLabel: expect.stringContaining("hàng tuần"),
    });
    expect(mine.body.series[0].upcoming).toHaveLength(4);
    expect(mine.body.series[0].user).toMatchObject({ email: customerEmail });

    const others = await request(app)
      .get("/api/series")
      .set("Authorization", `Bearer ${otherToken}`)
      .expect(200);
    expect(others.body.series).toHaveLength(0);

    const all = await request(app)
      .get("/api/series")
      .set("Authorization", `Bearer ${ownerToken}`)
      .expect(200);
    expect(all.body.series).toHaveLength(1);

    await request(app).get("/api/series").expect(401);
  });

  it("exposes the series on the customer's bookings so the UI can mark them", async () => {
    const created = await createSeries(baseBody()).expect(201);
    const res = await request(app)
      .get("/api/bookings")
      .set("Authorization", `Bearer ${customerToken}`)
      .expect(200);
    expect(res.body.bookings).toHaveLength(4);
    expect(
      res.body.bookings.every(
        (b: { seriesId: string }) => b.seriesId === created.body.series.id
      )
    ).toBe(true);
  });

  // ─── Bỏ một tuần, hủy cả chuỗi ─────────────────────

  it("lets the customer skip one week, and the job does not bring it back", async () => {
    await createSeries(baseBody()).expect(201);
    const second = await prisma.booking.findFirstOrThrow({
      orderBy: { startsAt: "asc" },
      skip: 1,
    });

    const res = await request(app)
      .patch(`/api/bookings/${second.id}/cancel`)
      .set("Authorization", `Bearer ${customerToken}`)
      .expect(200);
    expect(res.body.refund).toMatchObject({ eligible: false, reason: "no_deposit" }); // lịch cố định không có cọc

    const result = await extendActiveSeries();
    expect(result.created).toBe(0); // tuần đã bỏ không được tạo lại

    const again = await prisma.booking.findUniqueOrThrow({ where: { id: second.id } });
    expect(again.status).toBe("cancelled");
    expect(await prisma.booking.count({ where: { seriesId: second.seriesId } })).toBe(4);
  });

  it("cancels every upcoming session when the whole series is cancelled", async () => {
    const created = await createSeries(baseBody()).expect(201);
    const seriesId = created.body.series.id;

    const res = await request(app)
      .delete(`/api/series/${seriesId}`)
      .set("Authorization", `Bearer ${customerToken}`)
      .expect(200);
    expect(res.body.cancelledCount).toBe(4);

    const bookings = await prisma.booking.findMany({
      where: { seriesId },
      include: { bookingZones: true },
    });
    expect(bookings.every((b) => b.status === "cancelled")).toBe(true);
    expect(bookings.flatMap((b) => b.bookingZones).every((z) => !z.isActive)).toBe(true);
    expect(
      (await prisma.recurringSeries.findUniqueOrThrow({ where: { id: seriesId } })).status
    ).toBe("cancelled");

    // Chỗ đã được nhả: khách khác đặt được ngay
    await request(app)
      .post("/api/bookings")
      .set("Authorization", `Bearer ${otherToken}`)
      .send({ fieldType: "five", startsAt: futureUtc(3, "19:00"), duration: 60 })
      .expect(201);

    // Hủy lần hai bị từ chối; job không sinh lại buổi cho chuỗi đã hủy
    await request(app)
      .delete(`/api/series/${seriesId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .expect(409);
    expect((await extendActiveSeries()).created).toBe(0);
  });

  it("keeps past sessions as history when cancelling", async () => {
    const created = await createSeries(baseBody()).expect(201);
    const seriesId = created.body.series.id;
    // Đẩy buổi đầu về quá khứ để mô phỏng buổi đã diễn ra
    await prisma.booking.updateMany({
      where: { seriesId, occurrenceDate: new Date(`${futureDate(3)}T00:00:00Z`) },
      data: {
        startsAt: new Date(Date.now() - 7200_000),
        endsAt: new Date(Date.now() - 3600_000),
      },
    });

    const res = await request(app)
      .delete(`/api/series/${seriesId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .expect(200);
    expect(res.body.cancelledCount).toBe(3);
    expect(await prisma.booking.count({ where: { seriesId, status: "confirmed" } })).toBe(
      1
    );
  });

  it("only lets the owner or the series customer cancel it", async () => {
    const created = await createSeries(baseBody()).expect(201);
    await request(app)
      .delete(`/api/series/${created.body.series.id}`)
      .set("Authorization", `Bearer ${otherToken}`)
      .expect(403);
    await request(app).delete(`/api/series/${created.body.series.id}`).expect(401);
    await request(app)
      .delete("/api/series/khong-co")
      .set("Authorization", `Bearer ${ownerToken}`)
      .expect(404);
    expect(await prisma.booking.count({ where: { status: "cancelled" } })).toBe(0);
  });

  // ─── Job kéo dài chuỗi ─────────────────────────────

  it("extends the window as time passes, creating the newly reachable weeks", async () => {
    await createSeries(baseBody()).expect(201); // +3, +10, +17, +24

    // Hai tuần sau: cửa sổ tới +42 nên có thêm +31 và +38
    const later = new Date(Date.now() + 14 * 24 * 3600 * 1000);
    const result = await extendActiveSeries(later);

    expect(result).toEqual({ series: 1, created: 2, conflicts: 0 });
    expect(await prisma.booking.count()).toBe(6);

    // Chạy lại ngay: không tạo trùng
    expect((await extendActiveSeries(later)).created).toBe(0);
  });

  it("records and reports a week that became unavailable before the job reached it", async () => {
    await createSeries({ ...baseBody(), fieldType: "seven" }).expect(201);
    await fillBothSurfaces(31, "19:00");

    const later = new Date(Date.now() + 14 * 24 * 3600 * 1000);
    const result = await extendActiveSeries(later);

    expect(result).toEqual({ series: 1, created: 1, conflicts: 1 }); // +38 tạo được, +31 bị trùng
    const conflict = await prisma.seriesConflict.findFirstOrThrow();
    expect(conflict.occurrenceDate.toISOString().slice(0, 10)).toBe(futureDate(31));

    // Email báo trùng cho cả khách và chủ sân
    const emails = await prisma.emailOutbox.findMany({
      where: { dedupeKey: { startsWith: "series-conflict:" } },
    });
    const recipients = emails.map((e) => e.to);
    expect(recipients).toHaveLength(2);
    expect(recipients).toContain(customerEmail);
    expect(recipients.some((to) => to.startsWith("owner-"))).toBe(true);

    // Lần sau không báo lại cùng một ngày
    await extendActiveSeries(later);
    expect(await prisma.seriesConflict.count()).toBe(1);
    expect(
      await prisma.emailOutbox.count({
        where: { dedupeKey: { startsWith: "series-conflict:" } },
      })
    ).toBe(2);
  });

  it("ignores series whose end date has passed", async () => {
    await createSeries({ ...baseBody(), endDate: futureDate(10) }).expect(201);
    const result = await extendActiveSeries(new Date(Date.now() + 30 * 24 * 3600 * 1000));
    expect(result).toEqual({ series: 0, created: 0, conflicts: 0 });
  });

  // ─── Nhắc giờ đá ───────────────────────────────────

  it("reminds once, only for confirmed sessions starting within the lead time", async () => {
    await createSeries({ ...baseBody(), startDate: futureDate(1) }).expect(201);
    const first = await prisma.booking.findFirstOrThrow({ orderBy: { startsAt: "asc" } });

    // Còn 10 giờ: chưa nhắc
    expect(
      await sendDueReminders(new Date(first.startsAt.getTime() - 10 * 3600_000))
    ).toBe(0);

    // Còn 2 giờ (trong 3 giờ nhắc trước): nhắc đúng một buổi
    const now = new Date(first.startsAt.getTime() - 2 * 3600_000);
    expect(await sendDueReminders(now)).toBe(1);
    expect(await sendDueReminders(now)).toBe(0); // không nhắc lần hai

    const reminders = await prisma.emailOutbox.findMany({
      where: { dedupeKey: `reminder:${first.id}` },
    });
    expect(reminders).toHaveLength(1);
    expect(reminders[0].to).toBe(customerEmail);
    expect(reminders[0].text).toContain("Tại sân"); // lịch cố định thanh toán tại sân
    expect(
      (await prisma.booking.findUniqueOrThrow({ where: { id: first.id } })).reminderSentAt
    ).not.toBeNull();
  });

  it("does not remind for cancelled sessions", async () => {
    await createSeries({ ...baseBody(), startDate: futureDate(1) }).expect(201);
    const first = await prisma.booking.findFirstOrThrow({ orderBy: { startsAt: "asc" } });
    await prisma.booking.update({
      where: { id: first.id },
      data: { status: "cancelled" },
    });

    expect(
      await sendDueReminders(new Date(first.startsAt.getTime() - 2 * 3600_000))
    ).toBe(0);
  });
});
