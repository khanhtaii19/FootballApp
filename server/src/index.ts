import "dotenv/config";
import app from "./app.js";
import prisma from "./lib/prisma.js";
import { startBackgroundJobs } from "./jobs/background.js";
import { env } from "./lib/env.js";

const PORT = process.env.PORT || 3000;

const server = app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
  console.log(`📋 Health check: http://localhost:${PORT}/api/health`);
});

// Việc nền: nhả booking quá hạn, gửi email, nhắc giờ đá, kéo dài lịch cố định
const stopBackgroundJobs = startBackgroundJobs();

// Tắt server gọn gàng: dừng job, đóng kết nối, ngắt Prisma
function shutdown(signal: string) {
  console.log(`\n${signal} nhận được, đang tắt server...`);
  stopBackgroundJobs();
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  // Nếu còn kết nối treo, ép thoát sau 10 giây
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
