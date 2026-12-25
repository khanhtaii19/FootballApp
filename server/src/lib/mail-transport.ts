import nodemailer from "nodemailer";
import type { MailConfig } from "./mail-config.js";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string | null;
}

export interface MailTransport {
  send(message: MailMessage): Promise<void>;
  close(): void;
}

/** Gửi thật qua SMTP (Gmail, Brevo, Resend, Mailgun, máy chủ riêng...). */
function createSmtpTransport(config: MailConfig): MailTransport {
  const smtp = config.smtp;
  if (!smtp) throw new Error("Thiếu cấu hình SMTP");

  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure, // true: TLS ngay từ đầu (cổng 465); false: STARTTLS khi có (cổng 587)
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass ?? "" } : undefined,
    // Không để một máy chủ mail treo làm kẹt worker
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

  return {
    async send(message) {
      await transporter.sendMail({
        from: config.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html ?? undefined,
      });
    },
    close() {
      transporter.close();
    },
  };
}

/** Chỉ in ra log (dev). Ở production không in nội dung để tránh lộ thông tin khách. */
function createConsoleTransport(): MailTransport {
  const showBody = process.env.NODE_ENV !== "production";
  return {
    async send(message) {
      console.log(`📧 [email] tới ${message.to}: ${message.subject}`);
      if (showBody) console.log(`${message.text}\n---`);
    },
    close() {},
  };
}

/** null khi email đang tắt. */
export function createMailTransport(config: MailConfig): MailTransport | null {
  switch (config.mode) {
    case "smtp":
      return createSmtpTransport(config);
    case "console":
      return createConsoleTransport();
    default:
      return null;
  }
}
