import { getMailConfig } from "../lib/mail-config.js";
import { createMailTransport } from "../lib/mail-transport.js";

/**
 * Gửi một email thử để kiểm tra cấu hình SMTP (đăng nhập, người gửi, hộp thư nhận được không).
 *
 *   docker compose -f docker-compose.prod.yml exec server node dist/scripts/send-test-email.js ban@example.com
 */
export async function sendTestEmail(to: string): Promise<string> {
  const config = getMailConfig();
  if (config.mode !== "smtp") {
    throw new Error(
      config.mode === "console"
        ? "Đang ở chế độ in ra log (MAIL_MODE=console), chưa cấu hình SMTP_HOST nên không gửi thật."
        : "Email đang tắt. Hãy đặt SMTP_HOST, SMTP_USER, SMTP_PASS, MAIL_FROM, APP_URL (xem docs/DEPLOY.md)."
    );
  }

  const transport = createMailTransport(config);
  if (!transport) throw new Error("Không tạo được kết nối email");

  try {
    await transport.send({
      to,
      subject: "Email thử từ Sân Bóng",
      text: `Nếu bạn đọc được thư này thì cấu hình email đã đúng.\n\nMáy chủ SMTP: ${config.smtp?.host}\nNgười gửi: ${config.from}`,
      html: `<p>Nếu bạn đọc được thư này thì <b>cấu hình email đã đúng</b>.</p>`,
    });
  } finally {
    transport.close();
  }
  return `Đã gửi email thử tới ${to} qua ${config.smtp?.host}`;
}

if (require.main === module) {
  const to = process.argv[2];
  if (!to) {
    console.error("Cách dùng: node dist/scripts/send-test-email.js <email nhận>");
    process.exit(1);
  }
  sendTestEmail(to)
    .then((message) => console.log(`✅ ${message}`))
    .catch((error) => {
      console.error("❌ Gửi thất bại:", error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
