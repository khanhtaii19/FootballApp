import { vietnamToUtc } from "./time-utils.js";

/**
 * Tính các buổi của một chuỗi đặt sân lặp lại mỗi tuần.
 * Mọi ngày đều là chuỗi "YYYY-MM-DD" theo GIỜ VIỆT NAM; phép tính ngày làm trên chuỗi
 * (qua UTC) nên không phụ thuộc múi giờ của máy chủ.
 */

export const WEEKDAY_NAMES = [
  "Chủ nhật",
  "Thứ hai",
  "Thứ ba",
  "Thứ tư",
  "Thứ năm",
  "Thứ sáu",
  "Thứ bảy",
];

const DAY_MS = 24 * 60 * 60 * 1000;

function toUtcDate(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00Z`);
}

/** Cộng/trừ ngày trên chuỗi "YYYY-MM-DD". */
export function addDays(dateStr: string, days: number): string {
  return new Date(toUtcDate(dateStr).getTime() + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Thứ trong tuần: 0 = Chủ nhật ... 6 = Thứ bảy. */
export function weekdayOf(dateStr: string): number {
  return toUtcDate(dateStr).getUTCDay();
}

export function weekdayName(dateStr: string): string {
  return WEEKDAY_NAMES[weekdayOf(dateStr)];
}

/** "YYYY-MM-DD" có phải ngày có thật không (không nhận 2030-02-31). */
export function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = toUtcDate(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export interface SeriesSchedule {
  startDate: string; // ngày của buổi đầu tiên; các buổi sau cách nhau đúng 7 ngày
  endDate?: string | null; // null/undefined = lặp tới khi hủy
  startTime: string; // "19:00"
  duration: number; // phút
}

export interface PlannedOccurrence {
  date: string; // "YYYY-MM-DD"
  startsAt: Date;
  endsAt: Date;
}

/** Các ngày lặp của chuỗi nằm trong [from, to] (gồm cả hai đầu), theo thứ tự tăng dần. */
export function occurrenceDates(
  schedule: Pick<SeriesSchedule, "startDate" | "endDate">,
  from: string,
  to: string
): string[] {
  const { startDate, endDate } = schedule;
  const dates: string[] = [];

  // Bắt đầu từ buổi đầu tiên không sớm hơn `from`
  let first = startDate;
  if (from > startDate) {
    const diffDays = Math.round(
      (toUtcDate(from).getTime() - toUtcDate(startDate).getTime()) / DAY_MS
    );
    first = addDays(startDate, Math.ceil(diffDays / 7) * 7);
  }

  const limit = endDate && endDate < to ? endDate : to;
  for (let d = first; d <= limit; d = addDays(d, 7)) dates.push(d);
  return dates;
}

/**
 * Các buổi cần có trong khoảng "từ hôm nay đến hết `weeks` tuần tới".
 * Bỏ các buổi đã bắt đầu (startsAt <= now). Hôm nay tính theo giờ Việt Nam.
 */
export function planOccurrences(
  schedule: SeriesSchedule,
  todayVn: string,
  weeks: number,
  now: Date
): PlannedOccurrence[] {
  const to = addDays(todayVn, weeks * 7);
  return occurrenceDates(schedule, todayVn, to)
    .map((date) => {
      const startsAt = vietnamToUtc(date, schedule.startTime);
      return {
        date,
        startsAt,
        endsAt: new Date(startsAt.getTime() + schedule.duration * 60 * 1000),
      };
    })
    .filter((o) => o.startsAt.getTime() > now.getTime());
}

/** Nhãn ngắn của chuỗi, ví dụ "Thứ năm hàng tuần, 19:00 (90 phút)". */
export function describeSchedule(schedule: SeriesSchedule): string {
  return `${weekdayName(schedule.startDate)} hàng tuần, ${schedule.startTime} (${schedule.duration} phút)`;
}
