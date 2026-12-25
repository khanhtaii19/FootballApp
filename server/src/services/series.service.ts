import type { Prisma } from "@prisma/client";
import { getSeriesHorizonWeeks } from "../lib/booking-limits.js";
import { lockBookingCreation } from "../lib/db-locks.js";
import prisma from "../lib/prisma.js";
import {
  addDays,
  describeSchedule,
  planOccurrences,
  type SeriesSchedule,
} from "../lib/recurrence.js";
import type { AppSettings } from "../lib/settings-keys.js";
import {
  isWithinOperatingHours,
  timeToMinutes,
  utcToVietnamDate,
  vietnamToUtc,
} from "../lib/time-utils.js";
import { pickZones } from "../lib/zone-picker.js";
import type { CreateSeriesInput } from "../validators/series.validator.js";
import { expireStaleBookings } from "./booking-expiry.service.js";
import {
  notifySeriesCancelled,
  notifySeriesConflict,
  notifySeriesCreated,
} from "./notifications.service.js";
import { getAppSettings } from "./settings.service.js";

// ─── Lỗi ─────────────────────────────────────────────

export class SeriesError extends Error {
  constructor(
    message: string,
    public statusCode: number = 400
  ) {
    super(message);
    this.name = "SeriesError";
  }
}

const TX_OPTIONS = { maxWait: 15_000, timeout: 20_000 };
const MAX_SERIES_LENGTH_WEEKS = 104; // tối đa khoảng 2 năm cho một chuỗi có ngày kết thúc

const iso = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (dateStr: string) => new Date(`${dateStr}T00:00:00Z`);

type SeriesWithUser = Prisma.RecurringSeriesGetPayload<{
  include: { user: { select: { id: true; name: true; email: true; phone: true } } };
}>;

const USER_SELECT = {
  select: { id: true, name: true, email: true, phone: true },
} as const;

function scheduleOf(
  series: Pick<SeriesWithUser, "startDate" | "endDate" | "startTime" | "duration">
): SeriesSchedule {
  return {
    startDate: iso(series.startDate),
    endDate: series.endDate ? iso(series.endDate) : null,
    startTime: series.startTime,
    duration: series.duration,
  };
}

// ─── Sinh các buổi của chuỗi ─────────────────────────

export interface MaterializeResult {
  created: Date[]; // giờ bắt đầu các buổi mới tạo
  conflictDates: string[]; // ngày mới phát hiện bị trùng
}

/**
 * Bảo đảm chuỗi có đủ các buổi trong cửa sổ "từ hôm nay tới N tuần tới". Gọi BÊN TRONG
 * transaction đang giữ khóa xếp hàng (lockBookingCreation).
 *
 * - Ngày đã có buổi (kể cả buổi đã bị hủy: khách đã "bỏ tuần đó") thì không tạo lại.
 * - Ngày đã ghi nhận trùng thì không thử lại mãi.
 * - Ngày không còn chỗ thì GHI LẠI là trùng (và báo email nếu notifyConflicts), không bỏ qua im lặng.
 */
export async function materializeSeries(
  tx: Prisma.TransactionClient,
  series: SeriesWithUser,
  settings: AppSettings,
  now: Date,
  options: { notifyConflicts: boolean }
): Promise<MaterializeResult> {
  const result: MaterializeResult = { created: [], conflictDates: [] };

  const planned = planOccurrences(
    scheduleOf(series),
    utcToVietnamDate(now),
    getSeriesHorizonWeeks(),
    now
  );
  if (planned.length === 0) return result;

  const dates = planned.map((p) => asDate(p.date));
  const [existing, conflicts, zones] = await Promise.all([
    tx.booking.findMany({
      where: { seriesId: series.id, occurrenceDate: { in: dates } },
      select: { occurrenceDate: true },
    }),
    tx.seriesConflict.findMany({
      where: { seriesId: series.id, occurrenceDate: { in: dates } },
      select: { occurrenceDate: true },
    }),
    tx.zone.findMany({ orderBy: { name: "asc" } }),
  ]);
  const known = new Set([...existing, ...conflicts].map((x) => iso(x.occurrenceDate!)));

  const pricePerHour = series.fieldType === "five" ? settings.price_5 : settings.price_7;
  const totalAmount = Math.round((pricePerHour * series.duration) / 60);

  for (const occ of planned) {
    if (known.has(occ.date)) continue;

    const busy = await tx.bookingZone.findMany({
      where: {
        isActive: true,
        startsAt: { lt: occ.endsAt },
        endsAt: { gt: occ.startsAt },
      },
      select: { zoneId: true },
    });
    const picked = pickZones(
      series.fieldType === "seven" ? "seven" : "five",
      zones,
      new Set(busy.map((b) => b.zoneId))
    );

    if (!picked) {
      await tx.seriesConflict.create({
        data: {
          seriesId: series.id,
          occurrenceDate: asDate(occ.date),
          reason: "no_zone_available",
        },
      });
      result.conflictDates.push(occ.date);
      if (options.notifyConflicts) await notifySeriesConflict(tx, series, occ.date);
      continue;
    }

    const booking = await tx.booking.create({
      data: {
        userId: series.userId,
        fieldType: series.fieldType,
        startsAt: occ.startsAt,
        endsAt: occ.endsAt,
        status: "confirmed", // Lịch cố định do chủ sân tạo: thanh toán tại sân, không cần cọc online
        totalAmount,
        deposit: 0,
        note: series.note,
        seriesId: series.id,
        occurrenceDate: asDate(occ.date),
      },
    });
    await tx.bookingZone.createMany({
      data: picked.map((zoneId) => ({
        bookingId: booking.id,
        zoneId,
        startsAt: occ.startsAt,
        endsAt: occ.endsAt,
      })),
    });
    result.created.push(occ.startsAt);
  }

  return result;
}

// ─── Tạo chuỗi (chủ sân) ─────────────────────────────

function validateSchedule(input: CreateSeriesInput, settings: AppSettings, now: Date) {
  if (!settings.allowed_durations.includes(input.duration)) {
    throw new SeriesError(
      `Thời lượng phải là một trong: ${settings.allowed_durations.join(", ")} phút`
    );
  }

  const startsAt = vietnamToUtc(input.startDate, input.startTime);
  const endsAt = new Date(startsAt.getTime() + input.duration * 60 * 1000);
  if (
    !isWithinOperatingHours(
      startsAt,
      endsAt,
      settings.opening_hour,
      settings.closing_hour
    )
  ) {
    throw new SeriesError(
      `Giờ đá phải nằm trong giờ hoạt động (${settings.opening_hour} - ${settings.closing_hour})`
    );
  }

  const sinceOpening =
    timeToMinutes(input.startTime) - timeToMinutes(settings.opening_hour);
  if (sinceOpening % settings.time_step_minutes !== 0) {
    throw new SeriesError(
      `Giờ bắt đầu phải theo bước ${settings.time_step_minutes} phút kể từ giờ mở cửa`
    );
  }

  if (input.startDate < utcToVietnamDate(now)) {
    throw new SeriesError("Ngày bắt đầu không được ở quá khứ");
  }
  if (
    input.endDate &&
    input.endDate > addDays(input.startDate, MAX_SERIES_LENGTH_WEEKS * 7)
  ) {
    throw new SeriesError(`Một chuỗi dài tối đa ${MAX_SERIES_LENGTH_WEEKS} tuần`);
  }
}

export async function createSeries(
  createdById: string,
  input: CreateSeriesInput,
  now: Date = new Date()
) {
  const settings = await getAppSettings();
  validateSchedule(input, settings, now);

  const customer = await prisma.user.findFirst({
    where: { email: { equals: input.customerEmail, mode: "insensitive" } },
    select: { id: true },
  });
  if (!customer) {
    throw new SeriesError(
      "Không tìm thấy tài khoản khách với email này. Hãy nhờ khách đăng ký trước.",
      404
    );
  }

  return prisma.$transaction(async (tx) => {
    await lockBookingCreation(tx);
    await expireStaleBookings(tx, now);

    const series = await tx.recurringSeries.create({
      data: {
        userId: customer.id,
        createdById,
        fieldType: input.fieldType,
        startDate: asDate(input.startDate),
        endDate: input.endDate ? asDate(input.endDate) : null,
        startTime: input.startTime,
        duration: input.duration,
        note: input.note || null,
      },
      include: { user: USER_SELECT },
    });

    // notifyConflicts: false vì email tổng kết bên dưới đã nêu các buổi bị trùng
    const result = await materializeSeries(tx, series, settings, now, {
      notifyConflicts: false,
    });

    if (result.created.length === 0) {
      // Không giữ được buổi nào: hủy cả chuỗi (rollback) thay vì tạo một chuỗi rỗng
      throw new SeriesError(
        result.conflictDates.length > 0
          ? "Khung giờ này đã có người đặt hoặc bị khóa trong các tuần tới, không thể tạo lịch cố định"
          : "Không có buổi nào trong khoảng thời gian này (ngày kết thúc quá sớm hoặc buổi đầu đã qua)",
        409
      );
    }

    await notifySeriesCreated(tx, series, {
      created: result.created,
      conflictDates: result.conflictDates,
    });

    return {
      series: serializeSeries(series),
      created: result.created.length,
      conflicts: result.conflictDates,
      schedule: describeSchedule(scheduleOf(series)),
    };
  }, TX_OPTIONS);
}

// ─── Job nền: kéo dài các chuỗi đang chạy ────────────

export interface ExtendResult {
  series: number;
  created: number;
  conflicts: number;
}

/** Sinh thêm buổi cho mọi chuỗi đang hoạt động (cửa sổ N tuần trượt theo thời gian). */
export async function extendActiveSeries(now: Date = new Date()): Promise<ExtendResult> {
  const today = asDate(utcToVietnamDate(now));
  const active = await prisma.recurringSeries.findMany({
    where: { status: "active", OR: [{ endDate: null }, { endDate: { gte: today } }] },
    select: { id: true },
  });
  if (active.length === 0) return { series: 0, created: 0, conflicts: 0 };

  const settings = await getAppSettings();
  const total: ExtendResult = { series: active.length, created: 0, conflicts: 0 };

  for (const { id } of active) {
    try {
      const result = await prisma.$transaction(async (tx) => {
        await lockBookingCreation(tx);
        // Đọc lại trong transaction: chuỗi có thể vừa bị hủy
        const series = await tx.recurringSeries.findUnique({
          where: { id },
          include: { user: USER_SELECT },
        });
        if (!series || series.status !== "active") return null;
        await expireStaleBookings(tx, now);
        return materializeSeries(tx, series, settings, now, { notifyConflicts: true });
      }, TX_OPTIONS);

      if (result) {
        total.created += result.created.length;
        total.conflicts += result.conflictDates.length;
      }
    } catch (error) {
      // Một chuỗi lỗi không được chặn các chuỗi khác
      console.error(`❌ Không kéo dài được lịch cố định ${id}:`, error);
    }
  }

  return total;
}

// ─── Hủy cả chuỗi ────────────────────────────────────

export async function cancelSeries(
  seriesId: string,
  actor: { userId: string; role: string },
  now: Date = new Date()
) {
  const series = await prisma.recurringSeries.findUnique({
    where: { id: seriesId },
    include: { user: USER_SELECT },
  });
  if (!series) throw new SeriesError("Không tìm thấy lịch cố định", 404);
  if (actor.role !== "owner" && series.userId !== actor.userId) {
    throw new SeriesError("Bạn không có quyền hủy lịch cố định này", 403);
  }

  return prisma.$transaction(async (tx) => {
    // Chỉ hủy khi vẫn đang hoạt động (tránh hủy hai lần cùng lúc)
    const { count } = await tx.recurringSeries.updateMany({
      where: { id: seriesId, status: "active" },
      data: { status: "cancelled", cancelledAt: now },
    });
    if (count === 0) throw new SeriesError("Lịch cố định này đã được hủy trước đó", 409);

    // Hủy các buổi sắp tới; buổi đã qua giữ nguyên làm lịch sử. Buổi cố định không có cọc nên không hoàn tiền.
    const upcoming = await tx.booking.findMany({
      where: {
        seriesId,
        status: { in: ["pending", "confirmed"] },
        startsAt: { gt: now },
      },
      select: { id: true },
    });
    const ids = upcoming.map((b) => b.id);
    if (ids.length > 0) {
      await tx.booking.updateMany({
        where: { id: { in: ids }, status: { in: ["pending", "confirmed"] } },
        data: { status: "cancelled", cancelledAt: now },
      });
      await tx.bookingZone.updateMany({
        where: { bookingId: { in: ids } },
        data: { isActive: false },
      });
    }

    await notifySeriesCancelled(tx, series, {
      cancelledByOwner: actor.role === "owner",
      cancelledCount: ids.length,
    });

    return { seriesId, cancelledCount: ids.length };
  }, TX_OPTIONS);
}

// ─── Danh sách ───────────────────────────────────────

function serializeSeries(series: SeriesWithUser) {
  return {
    id: series.id,
    userId: series.userId,
    fieldType: series.fieldType,
    startDate: iso(series.startDate),
    endDate: series.endDate ? iso(series.endDate) : null,
    startTime: series.startTime,
    duration: series.duration,
    status: series.status,
    note: series.note,
    createdAt: series.createdAt,
    cancelledAt: series.cancelledAt,
    scheduleLabel: describeSchedule(scheduleOf(series)),
    user: series.user,
  };
}

/** Chủ sân thấy mọi chuỗi; khách chỉ thấy chuỗi của mình. Kèm các buổi sắp tới và ngày bị trùng. */
export async function listSeries(
  actor: { userId: string; role: string },
  now: Date = new Date()
) {
  const today = asDate(utcToVietnamDate(now));

  const rows = await prisma.recurringSeries.findMany({
    where: actor.role === "owner" ? {} : { userId: actor.userId },
    include: {
      user: USER_SELECT,
      bookings: {
        where: { status: { in: ["pending", "confirmed"] }, startsAt: { gt: now } },
        orderBy: { startsAt: "asc" },
        take: 6,
        select: {
          id: true,
          startsAt: true,
          endsAt: true,
          status: true,
          totalAmount: true,
        },
      },
      conflicts: {
        where: { occurrenceDate: { gte: today } },
        orderBy: { occurrenceDate: "asc" },
        select: { id: true, occurrenceDate: true, reason: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  const series = rows.map((row) => ({
    ...serializeSeries(row),
    upcoming: row.bookings,
    conflicts: row.conflicts.map((c) => ({
      id: c.id,
      date: iso(c.occurrenceDate),
      reason: c.reason,
    })),
  }));

  // Chuỗi đang chạy lên trước
  return series.sort(
    (a, b) => Number(b.status === "active") - Number(a.status === "active")
  );
}
