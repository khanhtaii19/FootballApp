import { Router, type Request, type Response } from "express";
import { authenticate, authorize } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import * as seriesService from "../services/series.service.js";
import { createSeriesSchema } from "../validators/series.validator.js";

export const router = Router();

function handleSeriesError(error: unknown, res: Response) {
  if (error instanceof seriesService.SeriesError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  console.error("❌ Series error:", error);
  res.status(500).json({ error: "Lỗi hệ thống" });
}

// ─── POST /api/series ───────────────────────────────
// Chủ sân tạo lịch cố định hàng tuần cho một khách quen (đã có tài khoản)

router.post(
  "/series",
  authenticate,
  authorize("owner"),
  validate(createSeriesSchema),
  async (req: Request, res: Response) => {
    try {
      const result = await seriesService.createSeries(req.user!.userId, req.body);
      res.status(201).json({ message: "Đã tạo lịch cố định", ...result });
    } catch (error) {
      handleSeriesError(error, res);
    }
  }
);

// ─── GET /api/series ────────────────────────────────

router.get("/series", authenticate, async (req: Request, res: Response) => {
  try {
    const series = await seriesService.listSeries({
      userId: req.user!.userId,
      role: req.user!.role,
    });
    res.json({ series });
  } catch (error) {
    handleSeriesError(error, res);
  }
});

// ─── DELETE /api/series/:id ─────────────────────────
// Hủy cả chuỗi: các buổi sắp tới được nhả chỗ (chủ sân hoặc chính khách)

router.delete("/series/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const result = await seriesService.cancelSeries(String(req.params.id), {
      userId: req.user!.userId,
      role: req.user!.role,
    });
    res.json({ message: "Đã hủy lịch cố định", ...result });
  } catch (error) {
    handleSeriesError(error, res);
  }
});
