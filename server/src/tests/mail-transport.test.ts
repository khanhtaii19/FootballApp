import type { AddressInfo } from "node:net";
import { simpleParser, type ParsedMail } from "mailparser";
import { SMTPServer } from "smtp-server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingCreatedForCustomer } from "../lib/email-templates.js";
import type { MailConfig } from "../lib/mail-config.js";
import { createMailTransport } from "../lib/mail-transport.js";
import type { ClaimedEmail } from "../services/email-outbox.service.js";
import { processEmailQueue, type OutboxStore } from "../services/email-worker.service.js";

/** Máy chủ SMTP thật chạy trong test: nhận thư và giữ lại để kiểm tra. */
async function startSmtpServer(credentials = { user: "mailer", pass: "s3cret" }) {
  const received: ParsedMail[] = [];
  const server = new SMTPServer({
    authOptional: false,
    allowInsecureAuth: true, // test chạy không TLS
    disabledCommands: ["STARTTLS"],
    onAuth(auth, _session, callback) {
      if (auth.username === credentials.user && auth.password === credentials.pass) {
        callback(null, { user: auth.username });
      } else {
        callback(new Error("Sai tên đăng nhập hoặc mật khẩu"));
      }
    },
    async onData(stream, _session, callback) {
      try {
        received.push(await simpleParser(stream));
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.server.address() as AddressInfo).port;
  return {
    port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const configFor = (port: number, pass = "s3cret"): MailConfig => ({
  mode: "smtp",
  from: "Sân Bóng <no-reply@sanbong.example.com>",
  appUrl: "https://sanbong.example.com",
  smtp: { host: "127.0.0.1", port, secure: false, user: "mailer", pass },
  ownerNotifyEmails: [],
  reminderHoursBefore: 3,
});

describe("SMTP transport (máy chủ SMTP thật)", () => {
  let smtp: Awaited<ReturnType<typeof startSmtpServer>>;

  beforeEach(async () => {
    smtp = await startSmtpServer();
  });
  afterEach(async () => {
    await smtp.close();
  });

  it("delivers a message with sender, recipient, Vietnamese subject, text and html", async () => {
    const transport = createMailTransport(configFor(smtp.port))!;

    await transport.send({
      to: "khach@example.com",
      subject: "Đặt sân thành công: vui lòng chuyển khoản cọc",
      text: "Chào Nguyễn Văn Ạ, hẹn gặp bạn ở sân!",
      html: "<p>Chào <b>Nguyễn Văn Ạ</b></p>",
    });
    transport.close();

    expect(smtp.received).toHaveLength(1);
    const mail = smtp.received[0];
    expect(mail.subject).toBe("Đặt sân thành công: vui lòng chuyển khoản cọc");
    expect(mail.from?.value[0]).toMatchObject({
      name: "Sân Bóng",
      address: "no-reply@sanbong.example.com",
    });
    expect(mail.to).toMatchObject({ value: [{ address: "khach@example.com" }] });
    expect(mail.text).toContain("Nguyễn Văn Ạ");
    expect(mail.html).toContain("<b>Nguyễn Văn Ạ</b>");
  });

  it("rejects when the SMTP credentials are wrong, so the worker can retry later", async () => {
    const transport = createMailTransport(configFor(smtp.port, "sai-mat-khau"))!;
    await expect(
      transport.send({ to: "a@example.com", subject: "x", text: "y" })
    ).rejects.toThrow(/Invalid login|authentication|Sai/i);
    transport.close();
    expect(smtp.received).toHaveLength(0);
  });

  it("rejects when the server is unreachable", async () => {
    const port = smtp.port;
    await smtp.close();
    const transport = createMailTransport(configFor(port))!;
    await expect(
      transport.send({ to: "a@example.com", subject: "x", text: "y" })
    ).rejects.toThrow();
    transport.close();
    smtp = await startSmtpServer(); // để afterEach đóng được
  });

  it("works end to end: a real template goes through the worker and arrives intact", async () => {
    const content = bookingCreatedForCustomer(
      {
        id: "clx1abcd2efgh3ij4k5l",
        fieldType: "seven",
        startsAt: new Date("2030-01-03T11:00:00Z"),
        endsAt: new Date("2030-01-03T12:00:00Z"),
        zones: ["A1", "A2", "A3"],
        totalAmount: 500000,
        deposit: 150000,
        customerName: "Trần Thị B",
        paymentCode: "SBH3IJ4K5L",
        expiresAt: new Date("2030-01-03T01:15:00Z"),
      },
      { appUrl: "https://sanbong.example.com" }
    );
    const email: ClaimedEmail = {
      id: "e1",
      to: "khach@example.com",
      ...content,
      attempts: 1,
    };
    const store: OutboxStore = {
      claim: vi.fn().mockResolvedValueOnce([email]).mockResolvedValue([]),
      markSent: vi.fn(async () => {}),
      markFailed: vi.fn(async () => {}),
    };

    const transport = createMailTransport(configFor(smtp.port))!;
    const result = await processEmailQueue({ transport, store });
    transport.close();

    expect(result).toEqual({ sent: 1, retrying: 0, failed: 0 });
    expect(store.markSent).toHaveBeenCalledWith("e1");
    const mail = smtp.received[0];
    expect(mail.subject).toBe(content.subject);
    expect(mail.text).toContain("SBH3IJ4K5L");
    expect(mail.text).toContain("Sân 7 (A1, A2, A3)");
    expect(mail.text).toContain("150.000đ");
    expect(mail.html).toContain(
      'href="https://sanbong.example.com/bookings/clx1abcd2efgh3ij4k5l/pay"'
    );
  });
});

describe("createMailTransport other modes", () => {
  it("returns null when email is off", () => {
    expect(createMailTransport({ ...configFor(1), mode: "off", smtp: null })).toBeNull();
  });

  it("console mode prints the subject (and the body outside production)", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const transport = createMailTransport({
      ...configFor(1),
      mode: "console",
      smtp: null,
    })!;

    await transport.send({
      to: "a@example.com",
      subject: "Tiêu đề",
      text: "Nội dung thư",
    });

    expect(log).toHaveBeenCalledWith(expect.stringContaining("a@example.com: Tiêu đề"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Nội dung thư"));
    log.mockRestore();
  });

  it("console mode keeps the body out of production logs", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const transport = createMailTransport({
        ...configFor(1),
        mode: "console",
        smtp: null,
      })!;
      await transport.send({
        to: "a@example.com",
        subject: "Tiêu đề",
        text: "Thông tin riêng tư",
      });
      const printed = log.mock.calls.map((c) => String(c[0])).join("\n");
      expect(printed).toContain("Tiêu đề");
      expect(printed).not.toContain("Thông tin riêng tư");
    } finally {
      process.env.NODE_ENV = previous;
      log.mockRestore();
    }
  });
});
