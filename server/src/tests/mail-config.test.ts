import { describe, expect, it } from "vitest";
import { isEmailAddress, isValidSender, parseMailConfig } from "../lib/mail-config.js";

const smtp = {
  SMTP_HOST: "smtp.example.com",
  MAIL_FROM: "Sân Bóng <no-reply@example.com>",
  APP_URL: "https://sanbong.example.com",
};

describe("email validators", () => {
  it("accepts plain and named senders", () => {
    expect(isEmailAddress("a@b.vn")).toBe(true);
    expect(isEmailAddress("not-an-email")).toBe(false);
    expect(isEmailAddress("a b@c.vn")).toBe(false);
    expect(isValidSender("Sân Bóng <no-reply@example.com>")).toBe(true);
    expect(isValidSender("no-reply@example.com")).toBe(true);
    expect(isValidSender("Sân Bóng <nope>")).toBe(false);
  });
});

describe("parseMailConfig modes", () => {
  it("is off by default in test and production, console in development", () => {
    expect(parseMailConfig({}, "test").config.mode).toBe("off");
    expect(parseMailConfig({}, "production").config.mode).toBe("off");
    expect(parseMailConfig({}, "development").config.mode).toBe("console");
  });

  it("lets development turn console mode off and tests turn it on", () => {
    expect(parseMailConfig({ MAIL_MODE: "off" }, "development").config.mode).toBe("off");
    expect(parseMailConfig({ MAIL_MODE: "console" }, "test").config.mode).toBe("console");
  });

  it("rejects an unknown MAIL_MODE", () => {
    const { issues, config } = parseMailConfig({ MAIL_MODE: "smtp" }, "development");
    expect(issues.join(" ")).toContain("MAIL_MODE");
    expect(config.mode).toBe("off");
  });

  it("uses smtp whenever SMTP_HOST is set", () => {
    const { config, issues } = parseMailConfig(smtp, "production");
    expect(issues).toEqual([]);
    expect(config.mode).toBe("smtp");
    expect(config.smtp).toEqual({ host: "smtp.example.com", port: 587, secure: false });
    expect(config.from).toBe("Sân Bóng <no-reply@example.com>");
    expect(config.appUrl).toBe("https://sanbong.example.com");
  });
});

describe("parseMailConfig smtp details", () => {
  it("defaults the port from the security mode", () => {
    expect(
      parseMailConfig({ ...smtp, SMTP_SECURE: "true" }, "production").config.smtp
    ).toMatchObject({ port: 465, secure: true });
    expect(
      parseMailConfig({ ...smtp, SMTP_PORT: "465" }, "production").config.smtp
    ).toMatchObject({ secure: true });
    expect(
      parseMailConfig({ ...smtp, SMTP_PORT: "2525" }, "production").config.smtp
    ).toMatchObject({ port: 2525, secure: false });
  });

  it("carries credentials only when both are given", () => {
    const ok = parseMailConfig({ ...smtp, SMTP_USER: "u", SMTP_PASS: "p" }, "production");
    expect(ok.config.smtp).toMatchObject({ user: "u", pass: "p" });
    expect(
      parseMailConfig({ ...smtp, SMTP_USER: "u" }, "production").issues.join(" ")
    ).toContain("SMTP_USER và SMTP_PASS");
    expect(
      parseMailConfig({ ...smtp, SMTP_PASS: "p" }, "production").issues.join(" ")
    ).toContain("SMTP_USER và SMTP_PASS");
  });

  it("requires MAIL_FROM and a valid sender", () => {
    expect(
      parseMailConfig(
        { SMTP_HOST: "h", APP_URL: "https://x.vn" },
        "production"
      ).issues.join(" ")
    ).toContain("MAIL_FROM là bắt buộc");
    expect(
      parseMailConfig({ ...smtp, MAIL_FROM: "bad" }, "production").issues.join(" ")
    ).toContain("MAIL_FROM không hợp lệ");
  });

  it("requires APP_URL over https in production, but not in development", () => {
    const noUrl = { SMTP_HOST: "h", MAIL_FROM: "a@b.vn" };
    expect(parseMailConfig(noUrl, "production").issues.join(" ")).toContain(
      "APP_URL là bắt buộc"
    );
    expect(
      parseMailConfig({ ...noUrl, APP_URL: "http://x.vn" }, "production").issues.join(" ")
    ).toContain("https://");
    expect(
      parseMailConfig({ ...noUrl, APP_URL: "http://localhost:8080" }, "production").issues
    ).toEqual([]);
    expect(parseMailConfig(noUrl, "development").issues).toEqual([]);
  });

  it("validates port and secure flag", () => {
    expect(
      parseMailConfig({ ...smtp, SMTP_PORT: "abc" }, "production").issues.join(" ")
    ).toContain("SMTP_PORT");
    expect(
      parseMailConfig({ ...smtp, SMTP_SECURE: "yes" }, "production").issues.join(" ")
    ).toContain("SMTP_SECURE");
  });

  it("turns email off when the configuration is broken", () => {
    expect(parseMailConfig({ SMTP_HOST: "h" }, "production").config.mode).toBe("off");
  });
});

describe("parseMailConfig shared settings", () => {
  it("strips trailing slashes from APP_URL and defaults it in development", () => {
    expect(
      parseMailConfig({ ...smtp, APP_URL: "https://x.vn///" }, "production").config.appUrl
    ).toBe("https://x.vn");
    expect(parseMailConfig({}, "development").config.appUrl).toBe(
      "http://localhost:5173"
    );
    expect(parseMailConfig({}, "production").config.appUrl).toBe("");
  });

  it("parses owner notification addresses", () => {
    expect(
      parseMailConfig({ OWNER_NOTIFY_EMAIL: "a@b.vn, c@d.vn" }, "test").config
        .ownerNotifyEmails
    ).toEqual(["a@b.vn", "c@d.vn"]);
    expect(
      parseMailConfig({ OWNER_NOTIFY_EMAIL: "a@b.vn,oops" }, "test").issues.join(" ")
    ).toContain("OWNER_NOTIFY_EMAIL");
    expect(parseMailConfig({}, "test").config.ownerNotifyEmails).toEqual([]);
  });

  it("parses the reminder lead time within 1..48 hours", () => {
    expect(parseMailConfig({}, "test").config.reminderHoursBefore).toBe(3);
    expect(
      parseMailConfig({ REMINDER_HOURS_BEFORE: "24" }, "test").config.reminderHoursBefore
    ).toBe(24);
    for (const bad of ["0", "49", "1.5", "abc"]) {
      expect(
        parseMailConfig({ REMINDER_HOURS_BEFORE: bad }, "test").issues.join(" ")
      ).toContain("REMINDER_HOURS_BEFORE");
    }
  });
});
