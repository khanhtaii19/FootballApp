export interface PeriodicJobOptions<T> {
  /** Tên hiển thị trong log, ví dụ "hết hạn booking". */
  name: string;
  intervalMs: number;
  run: () => Promise<T>;
  /** Dòng log sau mỗi lượt; trả null để im lặng (không có gì đáng báo). */
  summarize?: (result: T) => string | null;
  /** Chạy ngay khi khởi động (mặc định có). */
  runOnStart?: boolean;
}

/**
 * Chạy một việc nền theo chu kỳ.
 * - Không chạy chồng: lượt mới bị bỏ qua nếu lượt trước chưa xong.
 * - Lỗi chỉ được ghi log, không làm sập server và không dừng các lượt sau.
 * - Trả về hàm dừng job (dùng khi tắt server).
 */
export function startPeriodicJob<T>({
  name,
  intervalMs,
  run,
  summarize,
  runOnStart = true,
}: PeriodicJobOptions<T>): () => void {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      // Gọi run() TRƯỚC: viết gộp `summarize?.(await run())` sẽ không chạy run() khi không có summarize
      const result = await run();
      const line = summarize?.(result);
      if (line) console.log(line);
    } catch (error) {
      console.error(`❌ Lỗi job ${name}:`, error);
    } finally {
      running = false;
    }
  };

  if (runOnStart) void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref(); // không giữ tiến trình sống chỉ vì job

  return () => clearInterval(timer);
}
