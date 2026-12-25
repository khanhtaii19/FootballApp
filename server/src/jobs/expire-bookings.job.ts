import { runExpiryJob } from "../services/booking-expiry.service.js";
import { startPeriodicJob } from "./periodic.js";

const DEFAULT_INTERVAL_SECONDS = 60;

/** Chu kỳ chạy job (ms), đọc từ EXPIRY_JOB_INTERVAL_SECONDS, mặc định 60 giây. */
export function getExpiryIntervalMs(): number {
  const raw = Number(process.env.EXPIRY_JOB_INTERVAL_SECONDS);
  const seconds = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_INTERVAL_SECONDS;
  return seconds * 1000;
}

/** Job nền nhả các booking `pending` đã quá hạn thanh toán. */
export function startExpiryJob(
  intervalMs: number = getExpiryIntervalMs(),
  run: () => Promise<number> = runExpiryJob
): () => void {
  return startPeriodicJob({
    name: "hết hạn booking",
    intervalMs,
    run,
    summarize: (released) =>
      released > 0 ? `⏱️  Đã nhả ${released} booking hết hạn giữ chỗ` : null,
  });
}
