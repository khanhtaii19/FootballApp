import { z } from "zod";
import { isRealDate } from "../lib/recurrence.js";

const realDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày phải có dạng YYYY-MM-DD")
  .refine(isRealDate, "Ngày không hợp lệ");

export const createSeriesSchema = z
  .object({
    customerEmail: z.string().trim().email("Email khách không hợp lệ").max(254),
    fieldType: z.enum(["five", "seven"], {
      errorMap: () => ({ message: "Loại sân phải là 'five' hoặc 'seven'" }),
    }),
    startDate: realDate,
    startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Giờ phải có dạng HH:MM"),
    duration: z
      .number({ invalid_type_error: "Thời lượng phải là số" })
      .int("Thời lượng phải là số nguyên"),
    endDate: realDate.nullish(),
    note: z.string().trim().max(500, "Ghi chú tối đa 500 ký tự").optional(),
  })
  .refine((v) => !v.endDate || v.endDate >= v.startDate, {
    message: "Ngày kết thúc không được trước ngày bắt đầu",
    path: ["endDate"],
  });

export type CreateSeriesInput = z.infer<typeof createSeriesSchema>;
