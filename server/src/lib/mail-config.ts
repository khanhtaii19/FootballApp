/**
 * Cấu hình gửi email, đọc từ biến môi trường.
 *
 *   SMTP_HOST ...           -> gửi thật qua SMTP (Gmail, Brevo, Resend, Mailgun, máy chủ riêng...)
 *   MAIL_MODE=console       -> chỉ in email ra log (mặc định ở dev)
 *   không đặt gì            -> tắt email (mặc định ở test và production chưa cấu hình)
 *
 * Production + SMTP: bắt buộc MAIL_FROM và APP_URL (để đặt đường dẫn trong email).
 */

export type MailMode = "off" | "console" | "smtp";

export interface SmtpSettings {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
}

export interface MailConfig {
  mode: MailMode;
  /** Người gửi, ví dụ `Sân Bóng <no-reply@example.com>`. */
  from: string;
  /** Địa chỉ gốc của website (không có dấu / cuối) để tạo đường dẫn trong email; rỗng nếu chưa biết. */
  appUrl: string;
  smtp: SmtpSettings | null;
  /** Email nhận thông báo của chủ sân. Rỗng = gửi cho tất cả tài khoản chủ sân. */
  ownerNotifyEmails: string[];
  /** Nhắc giờ đá trước bấy nhiêu giờ. */
  reminderHoursBefore: number;
}

export interface ParsedMailConfig {
  config: MailConfig;
  issues: string[];
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export function isEmailAddress(value: string): boolean {
  return EMAIL.test(value.trim());
}

/** Chấp nhận `a@b.vn` hoặc `Tên <a@b.vn>`. */
export function isValidSender(value: string): boolean {
  const match = value.match(/^[^<>]*<([^<>]+)>$/);
  return isEmailAddress(match ? match[1] : value);
}

function isLocalhost(url: string): boolean {
  return /^http:\/\/localhost(:\d+)?(\/|$)/.test(url);
}

const OFF: MailConfig = {
  mode: "off",
  from: "",
  appUrl: "",
  smtp: null,
  ownerNotifyEmails: [],
  reminderHoursBefore: 3,
};

export function parseMailConfig(
  source: NodeJS.ProcessEnv,
  nodeEnv: "development" | "test" | "production"
): ParsedMailConfig {
  const issues: string[] = [];
  const isProduction = nodeEnv === "production";
  const get = (key: string) => source[key]?.trim() || "";

  // ─── Chung ───
  const ownerNotifyEmails = get("OWNER_NOTIFY_EMAIL")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  for (const email of ownerNotifyEmails) {
    if (!isEmailAddress(email))
      issues.push(`OWNER_NOTIFY_EMAIL chứa email không hợp lệ: "${email}"`);
  }

  const rawHours = get("REMINDER_HOURS_BEFORE");
  let reminderHoursBefore = 3;
  if (rawHours) {
    const hours = Number(rawHours);
    if (Number.isInteger(hours) && hours >= 1 && hours <= 48) reminderHoursBefore = hours;
    else issues.push("REMINDER_HOURS_BEFORE phải là số nguyên từ 1 đến 48");
  }

  const rawAppUrl = get("APP_URL").replace(/\/+$/, "");
  if (rawAppUrl) {
    try {
      new URL(rawAppUrl);
    } catch {
      issues.push(`APP_URL không hợp lệ: "${rawAppUrl}"`);
    }
  }

  const base = { ownerNotifyEmails, reminderHoursBefore };
  const defaultAppUrl = isProduction ? "" : "http://localhost:5173";
  const appUrl = rawAppUrl || defaultAppUrl;

  // ─── SMTP ───
  const host = get("SMTP_HOST");
  if (host) {
    const secureRaw = get("SMTP_SECURE");
    if (secureRaw && secureRaw !== "true" && secureRaw !== "false") {
      issues.push('SMTP_SECURE phải là "true" hoặc "false"');
    }
    const portRaw = get("SMTP_PORT");
    const secure = secureRaw ? secureRaw === "true" : portRaw === "465";
    const port = portRaw ? Number(portRaw) : secure ? 465 : 587;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      issues.push("SMTP_PORT phải là số nguyên từ 1 đến 65535");
    }

    const user = get("SMTP_USER");
    const pass = source.SMTP_PASS ?? "";
    if ((user && !pass) || (!user && pass)) {
      issues.push("SMTP_USER và SMTP_PASS phải đặt cùng nhau (hoặc cùng bỏ trống)");
    }

    const from = get("MAIL_FROM");
    if (!from)
      issues.push(
        "MAIL_FROM là bắt buộc khi dùng SMTP (ví dụ: Sân Bóng <no-reply@example.com>)"
      );
    else if (!isValidSender(from)) issues.push(`MAIL_FROM không hợp lệ: "${from}"`);

    if (isProduction) {
      if (!rawAppUrl)
        issues.push(
          "APP_URL là bắt buộc khi gửi email ở production (ví dụ: https://sanbong.example.com)"
        );
      else if (!rawAppUrl.startsWith("https://") && !isLocalhost(rawAppUrl)) {
        issues.push(`APP_URL phải dùng https:// ở production (đang là "${rawAppUrl}")`);
      }
    }

    const config: MailConfig = {
      ...base,
      mode: issues.length > 0 ? "off" : "smtp",
      from,
      appUrl,
      smtp: { host, port, secure, ...(user && { user, pass }) },
    };
    return { config, issues };
  }

  // ─── Console / tắt ───
  const modeRaw = get("MAIL_MODE");
  if (modeRaw && modeRaw !== "console" && modeRaw !== "off") {
    issues.push(
      'MAIL_MODE phải là "console" hoặc "off" (muốn gửi thật thì đặt SMTP_HOST)'
    );
  }
  const console_ =
    modeRaw === "console" || (nodeEnv === "development" && modeRaw !== "off");

  return {
    config: {
      ...OFF,
      ...base,
      mode: console_ && issues.length === 0 ? "console" : "off",
      from: get("MAIL_FROM") || "Sân Bóng <no-reply@localhost>",
      appUrl,
    },
    issues,
  };
}

/**
 * Cấu hình hiện tại (đọc process.env mỗi lần gọi để test đổi được).
 * Production sai cấu hình đã bị chặn lúc khởi động (lib/env.ts); ở đây lỗi nghĩa là tắt email.
 */
export function getMailConfig(): MailConfig {
  const raw = process.env.NODE_ENV;
  const nodeEnv = raw === "production" || raw === "test" ? raw : "development";
  return parseMailConfig(process.env, nodeEnv).config;
}
