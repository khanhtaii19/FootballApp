import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import app from "../app.js";
import { generateTokens } from "../lib/jwt.js";
import type { MailTransport } from "../lib/mail-transport.js";
import prisma from "../lib/prisma.js";
import { runExpiryJob } from "../services/booking-expiry.service.js";
import {
  claimDueEmails,
  enqueueEmails,
  markEmailFailed,
  markEmailSent,
} from "../services/email-outbox.service.js";
import {
  prismaOutboxStore,
  processEmailQueue,
} from "../services/email-worker.service.js";
import {
  createUserWithRole,
  getDescribeDb,
  resetBookingData,
  resetUsers,
} from "./helpers/test-db.js";

const describeDb = await getDescribeDb();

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

describeDb("Email notifications and outbox (integration)", () => {
  let ownerToken: string;
  let customerToken: string;
  let customerId: string;
  let customerEmail: string;
  let ownerEmail: string;
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const key of ["MAIL_MODE", "OWNER_NOTIFY_EMAIL"]) saved[key] = process.env[key];

    await resetUsers();
    const suffix = `mail-${Date.now()}`;
    const { user: owner } = await createUserWithRole("owner", suffix);
    const { user: customer } = await createUserWithRole("customer", suffix);
    ownerToken = tokenOf(owner);
    customerToken = tokenOf(customer);
    customerId = customer.id;
    customerEmail = customer.email;
    ownerEmail = owner.email;
  });

  afterAll(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await resetBookingData();
    await resetUsers();
  });

  beforeEach(async () => {
    process.env.MAIL_MODE = "console"; // bật ghi email vào hàng đợi
    delete process.env.OWNER_NOTIFY_EMAIL;
    await resetBookingData();
  });

  afterEach(() => vi.restoreAllMocks());

  const book = (startsAt = futureUtc(5, "18:00"), token = customerToken) =>
    request(app)
      .post("/api/bookings")
      .set("Authorization", `Bearer ${token}`)
      .send({ fieldType: "five", startsAt, duration: 60 });

  const confirm = (id: string) =>
    request(app)
      .patch(`/api/bookings/${id}/confirm`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({});

  const cancel = (id: string, token: string) =>
    request(app)
      .patch(`/api/bookings/${id}/cancel`)
      .set("Authorization", `Bearer ${token}`);

  const outbox = (where: object = {}) =>
    prisma.emailOutbox.findMany({ where, orderBy: { createdAt: "asc" } });

  // ─── Sự kiện booking ───────────────────────────────

  it("queues an email for the customer and one for the owner when a booking is created", async () => {
    const res = await book().expect(201);
    const id = res.body.booking.id as string;

    const mails = await outbox();
    expect(mails).toHaveLength(2);

    const toCustomer = mails.find((m) => m.to === customerEmail)!;
    expect(toCustomer.dedupeKey).toBe(`booking-created:${id}:customer`);
    expect(toCustomer.status).toBe("pending");
    expect(toCustomer.subject).toContain("Đặt sân thành công");
    expect(toCustomer.text).toContain(`SB${id.slice(-8).toUpperCase()}`); // mã chuyển khoản
    expect(toCustomer.html).toContain("<table");

    const toOwner = mails.find((m) => m.to === ownerEmail)!;
    expect(toOwner.dedupeKey).toBe(`booking-created:${id}:owner:${ownerEmail}`);
    expect(toOwner.subject).toContain("Booking mới");
  });

  it("sends owner notifications only to OWNER_NOTIFY_EMAIL when it is set", async () => {
    process.env.OWNER_NOTIFY_EMAIL = "quan.ly@example.com, ke.toan@example.com";
    await book().expect(201);

    const recipients = (await outbox()).map((m) => m.to).sort();
    expect(recipients).toEqual(
      [customerEmail, "ke.toan@example.com", "quan.ly@example.com"].sort()
    );
  });

  it("queues a confirmation for the customer when the owner confirms the deposit", async () => {
    const created = await book().expect(201);
    await confirm(created.body.booking.id).expect(200);

    const mail = await prisma.emailOutbox.findUniqueOrThrow({
      where: { dedupeKey: `booking-confirmed:${created.body.booking.id}` },
    });
    expect(mail.to).toBe(customerEmail);
    expect(mail.subject).toContain("xác nhận");
  });

  it("tells both sides when the customer cancels a confirmed booking, with the refund", async () => {
    const created = await book(futureUtc(20, "18:00")).expect(201);
    const id = created.body.booking.id as string;
    await confirm(id).expect(200);

    await cancel(id, customerToken).expect(200);

    const customerMail = await prisma.emailOutbox.findUniqueOrThrow({
      where: { dedupeKey: `booking-cancelled:${id}:customer` },
    });
    expect(customerMail.to).toBe(customerEmail);
    expect(customerMail.text).toContain("sẽ được chủ sân hoàn lại");

    const ownerMail = await prisma.emailOutbox.findUniqueOrThrow({
      where: { dedupeKey: `booking-cancelled:${id}:owner:${ownerEmail}` },
    });
    expect(ownerMail.text).toContain("Đã hoàn cọc");
  });

  it("does not bother the owner when the owner cancels or the booking was never paid", async () => {
    const paid = await book(futureUtc(20, "18:00")).expect(201);
    await confirm(paid.body.booking.id).expect(200);
    await cancel(paid.body.booking.id, ownerToken).expect(200); // chủ sân hủy

    const unpaid = await book(futureUtc(21, "18:00")).expect(201);
    await cancel(unpaid.body.booking.id, customerToken).expect(200); // khách hủy booking chưa cọc

    const cancelMails = await outbox({ dedupeKey: { startsWith: "booking-cancelled:" } });
    expect(cancelMails).toHaveLength(2);
    expect(cancelMails.every((m) => m.to === customerEmail)).toBe(true);
    expect(
      cancelMails.find(
        (m) => m.dedupeKey === `booking-cancelled:${paid.body.booking.id}:customer`
      )!.subject
    ).toContain("Chủ sân đã hủy");
  });

  it("queues an expiry email when an unpaid booking times out, whichever path releases it", async () => {
    // Đường 1: job nền
    const first = await book(futureUtc(5, "18:00")).expect(201);
    await prisma.booking.update({
      where: { id: first.body.booking.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    expect(await runExpiryJob()).toBe(1);
    expect(
      await prisma.emailOutbox.count({
        where: { dedupeKey: `booking-expired:${first.body.booking.id}` },
      })
    ).toBe(1);

    // Đường 2: dọn ngay khi người khác đặt
    const second = await book(futureUtc(6, "18:00")).expect(201);
    await prisma.booking.update({
      where: { id: second.body.booking.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await book(futureUtc(7, "18:00")).expect(201);
    expect(
      await prisma.emailOutbox.count({
        where: { dedupeKey: `booking-expired:${second.body.booking.id}` },
      })
    ).toBe(1);
  });

  it("emails the customer when the owner records the refund", async () => {
    const created = await book(futureUtc(20, "18:00")).expect(201);
    const id = created.body.booking.id as string;
    await confirm(id).expect(200);
    await cancel(id, customerToken).expect(200);

    await request(app)
      .patch(`/api/bookings/${id}/refund`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .expect(200);

    const mail = await prisma.emailOutbox.findUniqueOrThrow({
      where: { dedupeKey: `refund-paid:${id}` },
    });
    expect(mail.to).toBe(customerEmail);
    expect(mail.subject).toContain("hoàn tiền cọc");
  });

  // ─── Tính nguyên tử và an toàn ─────────────────────

  it("writes no email when the booking itself fails", async () => {
    // Chiếm hết 6 vùng bằng hai booking sân 7 đã xác nhận, rồi thử đặt thêm
    for (let i = 0; i < 2; i++) {
      const seven = await request(app)
        .post("/api/bookings")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({ fieldType: "seven", startsAt: futureUtc(5, "18:00"), duration: 60 })
        .expect(201);
      await confirm(seven.body.booking.id).expect(200);
    }
    await prisma.emailOutbox.deleteMany();

    await book(futureUtc(5, "18:00")).expect(409);

    expect(await prisma.emailOutbox.count()).toBe(0);
  });

  it("does nothing at all while email is off", async () => {
    delete process.env.MAIL_MODE;
    const created = await book().expect(201);
    await confirm(created.body.booking.id).expect(200);

    expect(await prisma.emailOutbox.count()).toBe(0);
  });

  it("never lets a customer name inject markup into the HTML email", async () => {
    await prisma.user.update({
      where: { id: customerId },
      data: { name: `<script>alert(1)</script>` },
    });
    await book().expect(201);

    const toOwner = (await outbox({ to: ownerEmail }))[0];
    expect(toOwner.html).not.toContain("<script>");
    expect(toOwner.html).toContain("&lt;script&gt;");
    await prisma.user.update({ where: { id: customerId }, data: { name: "Khách test" } });
  });

  it("queues each event once even if it is recorded twice", async () => {
    const email = {
      to: "a@example.com",
      subject: "s",
      text: "t",
      dedupeKey: "same-event",
    };
    expect(await enqueueEmails(prisma, [email])).toBe(1);
    expect(
      await enqueueEmails(prisma, [email, { ...email, dedupeKey: "other-event" }])
    ).toBe(1);
    expect(await prisma.emailOutbox.count()).toBe(2);
  });
});

describeDb("Email outbox queue (integration)", () => {
  beforeEach(async () => {
    await prisma.emailOutbox.deleteMany();
  });
  afterAll(async () => {
    await prisma.emailOutbox.deleteMany();
  });

  const seed = (count: number, overrides: object = {}) =>
    prisma.emailOutbox.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        to: `u${i}@example.com`,
        subject: `Tiêu đề ${i}`,
        text: "nội dung",
        dedupeKey: `seed-${i}-${Math.random()}`,
        ...overrides,
      })),
    });

  it("claims due emails, marks them as sending and counts the attempt", async () => {
    await seed(3);

    const first = await claimDueEmails(2);
    expect(first).toHaveLength(2);
    expect(first.every((e) => e.attempts === 1)).toBe(true);
    expect(first[0]).toMatchObject({
      subject: expect.stringContaining("Tiêu đề"),
      text: "nội dung",
    });

    const rows = await prisma.emailOutbox.findMany({
      where: { id: { in: first.map((e) => e.id) } },
    });
    expect(rows.every((r) => r.status === "sending" && r.lockedAt !== null)).toBe(true);

    expect(await claimDueEmails(10)).toHaveLength(1); // chỉ còn email thứ ba
    expect(await claimDueEmails(10)).toHaveLength(0);
  });

  it("does not claim emails scheduled for later", async () => {
    await seed(1, { nextAttemptAt: new Date(Date.now() + 3600_000) });
    expect(await claimDueEmails(10)).toHaveLength(0);

    await prisma.emailOutbox.updateMany({
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });
    expect(await claimDueEmails(10)).toHaveLength(1);
  });

  it("never hands the same email to two workers running at the same time", async () => {
    await seed(20);

    const [a, b] = await Promise.all([claimDueEmails(10), claimDueEmails(10)]);

    const ids = [...a, ...b].map((e) => e.id);
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20); // không email nào bị lấy hai lần
  });

  it("takes back an email stuck in 'sending' (a crashed worker) but not a fresh one", async () => {
    await seed(2, { status: "sending", attempts: 1 });
    const [stuck, fresh] = await prisma.emailOutbox.findMany();
    await prisma.emailOutbox.update({
      where: { id: stuck.id },
      data: { lockedAt: new Date(Date.now() - 10 * 60_000) },
    });
    await prisma.emailOutbox.update({
      where: { id: fresh.id },
      data: { lockedAt: new Date() },
    });

    const claimed = await claimDueEmails(10);

    expect(claimed.map((e) => e.id)).toEqual([stuck.id]);
    expect(claimed[0].attempts).toBe(2);
  });

  it("records success, scheduled retries and giving up", async () => {
    await seed(1);
    const [email] = await claimDueEmails(1);

    await markEmailFailed(email.id, "SMTP down", new Date(Date.now() + 60_000));
    let row = await prisma.emailOutbox.findUniqueOrThrow({ where: { id: email.id } });
    expect(row).toMatchObject({
      status: "pending",
      lastError: "SMTP down",
      lockedAt: null,
    });
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(await claimDueEmails(10)).toHaveLength(0); // chưa tới giờ thử lại

    await markEmailFailed(email.id, "x".repeat(1000), null);
    row = await prisma.emailOutbox.findUniqueOrThrow({ where: { id: email.id } });
    expect(row.status).toBe("failed");
    expect(row.lastError).toHaveLength(500); // lỗi dài được cắt bớt

    await markEmailSent(email.id);
    row = await prisma.emailOutbox.findUniqueOrThrow({ where: { id: email.id } });
    expect(row).toMatchObject({ status: "sent", lastError: null });
    expect(row.sentAt).not.toBeNull();
  });

  it("the worker delivers queued emails and marks them sent", async () => {
    await seed(3);
    const sent: string[] = [];
    const transport: MailTransport = {
      send: async (m) => {
        sent.push(m.to);
      },
      close() {},
    };

    const result = await processEmailQueue({ transport, store: prismaOutboxStore });

    expect(result).toEqual({ sent: 3, retrying: 0, failed: 0 });
    expect(sent.sort()).toEqual(["u0@example.com", "u1@example.com", "u2@example.com"]);
    expect(await prisma.emailOutbox.count({ where: { status: "sent" } })).toBe(3);
  });

  it("the worker retries a failing email later and keeps the error", async () => {
    await seed(1);
    const transport: MailTransport = {
      send: async () => {
        throw new Error("connect ECONNREFUSED");
      },
      close() {},
    };

    const result = await processEmailQueue({ transport, store: prismaOutboxStore });

    expect(result).toEqual({ sent: 0, retrying: 1, failed: 0 });
    const row = await prisma.emailOutbox.findFirstOrThrow();
    expect(row).toMatchObject({
      status: "pending",
      attempts: 1,
      lastError: "connect ECONNREFUSED",
    });
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30_000); // khoảng 1 phút sau
    expect(await claimDueEmails(10)).toHaveLength(0);
  });

  it("the worker gives up on an email after the last attempt", async () => {
    await seed(1, { attempts: 4 }); // lần claim này là lần thứ 5
    const transport: MailTransport = {
      send: async () => {
        throw new Error("rejected");
      },
      close() {},
    };

    const result = await processEmailQueue({ transport, store: prismaOutboxStore });

    expect(result).toEqual({ sent: 0, retrying: 0, failed: 1 });
    expect((await prisma.emailOutbox.findFirstOrThrow()).status).toBe("failed");
  });
});
