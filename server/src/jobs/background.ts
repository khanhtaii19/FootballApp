import { getMailConfig } from "../lib/mail-config.js";
import { createMailTransport } from "../lib/mail-transport.js";
import { processEmailQueue } from "../services/email-worker.service.js";
import { sendDueReminders } from "../services/reminder.service.js";
import { extendActiveSeries } from "../services/series.service.js";
import { startExpiryJob } from "./expire-bookings.job.js";
import { startPeriodicJob } from "./periodic.js";

const EMAIL_INTERVAL_MS = 30 * 1000;
const REMINDER_INTERVAL_MS = 10 * 60 * 1000;
const SERIES_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Khởi động mọi việc nền của server; trả về hàm dừng tất cả (khi tắt server).
 *  - nhả booking pending quá hạn (mỗi phút)
 *  - gửi email trong hàng đợi (mỗi 30 giây; chỉ khi email được bật)
 *  - nhắc giờ đá (mỗi 10 phút; chỉ khi email được bật)
 *  - kéo dài lịch cố định (mỗi 6 giờ)
 */
export function startBackgroundJobs(): () => void {
  const stops: (() => void)[] = [startExpiryJob()];

  stops.push(
    startPeriodicJob({
      name: "lịch cố định",
      intervalMs: SERIES_INTERVAL_MS,
      run: extendActiveSeries,
      summarize: (r) =>
        r.created > 0 || r.conflicts > 0
          ? `🔁 Lịch cố định: tạo thêm ${r.created} buổi, ${r.conflicts} buổi bị trùng`
          : null,
    })
  );

  const mail = getMailConfig();
  if (mail.mode === "off") {
    console.log("📭 Email đang tắt (đặt SMTP_HOST để bật gửi email, xem docs/DEPLOY.md)");
  } else {
    const transport = createMailTransport(mail);
    if (transport) {
      console.log(
        `📬 Email bật (${mail.mode === "smtp" ? `SMTP ${mail.smtp?.host}` : "in ra log"})`
      );
      stops.push(
        startPeriodicJob({
          name: "gửi email",
          intervalMs: EMAIL_INTERVAL_MS,
          run: () => processEmailQueue({ transport }),
          summarize: (r) =>
            r.sent + r.retrying + r.failed > 0
              ? `📧 Email: gửi ${r.sent}, thử lại ${r.retrying}, thất bại ${r.failed}`
              : null,
        }),
        () => transport.close()
      );
    }
    stops.push(
      startPeriodicJob({
        name: "nhắc giờ đá",
        intervalMs: REMINDER_INTERVAL_MS,
        run: () => sendDueReminders(),
        summarize: (n) => (n > 0 ? `⏰ Đã tạo ${n} email nhắc giờ đá` : null),
      })
    );
  }

  return () => stops.forEach((stop) => stop());
}
