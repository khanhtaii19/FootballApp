import { describe, expect, it } from "vitest";
import {
  addDays,
  describeSchedule,
  isRealDate,
  occurrenceDates,
  planOccurrences,
  weekdayName,
  weekdayOf,
} from "../lib/recurrence.js";

describe("date helpers", () => {
  it("adds days across month, year and leap-day boundaries", () => {
    expect(addDays("2030-01-31", 1)).toBe("2030-02-01");
    expect(addDays("2030-01-01", -1)).toBe("2029-12-31");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2029-02-28", 1)).toBe("2029-03-01");
    expect(addDays("2030-01-01", 7)).toBe("2030-01-08");
  });

  it("finds the weekday of a date (0 = Sunday)", () => {
    expect(weekdayOf("2030-01-03")).toBe(4); // thứ Năm
    expect(weekdayOf("2030-01-06")).toBe(0); // Chủ nhật
    expect(weekdayName("2030-01-03")).toBe("Thứ năm");
    expect(weekdayName("2030-01-06")).toBe("Chủ nhật");
  });

  it("accepts only real calendar dates", () => {
    expect(isRealDate("2030-01-31")).toBe(true);
    expect(isRealDate("2028-02-29")).toBe(true);
    expect(isRealDate("2029-02-29")).toBe(false);
    expect(isRealDate("2030-02-31")).toBe(false);
    expect(isRealDate("2030-13-01")).toBe(false);
    expect(isRealDate("30-01-2030")).toBe(false);
    expect(isRealDate("")).toBe(false);
  });
});

describe("occurrenceDates", () => {
  const schedule = { startDate: "2030-01-03", endDate: null }; // thứ Năm

  it("lists the same weekday every 7 days inside the window, inclusive", () => {
    expect(occurrenceDates(schedule, "2030-01-03", "2030-01-24")).toEqual([
      "2030-01-03",
      "2030-01-10",
      "2030-01-17",
      "2030-01-24",
    ]);
  });

  it("starts from the first occurrence not earlier than the window start", () => {
    expect(occurrenceDates(schedule, "2030-01-11", "2030-01-31")).toEqual([
      "2030-01-17",
      "2030-01-24",
      "2030-01-31",
    ]);
    // Cửa sổ bắt đầu đúng ngày của một buổi thì giữ buổi đó
    expect(occurrenceDates(schedule, "2030-01-17", "2030-01-17")).toEqual(["2030-01-17"]);
  });

  it("never returns dates before the series start", () => {
    expect(occurrenceDates(schedule, "2029-12-01", "2030-01-09")).toEqual(["2030-01-03"]);
  });

  it("stops at the end date", () => {
    const limited = { startDate: "2030-01-03", endDate: "2030-01-17" };
    expect(occurrenceDates(limited, "2030-01-01", "2030-12-31")).toEqual([
      "2030-01-03",
      "2030-01-10",
      "2030-01-17",
    ]);
  });

  it("is empty when the window lies after the end date or before any occurrence", () => {
    expect(
      occurrenceDates(
        { startDate: "2030-01-03", endDate: "2030-01-10" },
        "2030-02-01",
        "2030-03-01"
      )
    ).toEqual([]);
    expect(occurrenceDates(schedule, "2030-01-04", "2030-01-09")).toEqual([]);
  });

  it("keeps the weekday across a year boundary", () => {
    const dates = occurrenceDates(
      { startDate: "2029-12-27", endDate: null },
      "2029-12-27",
      "2030-01-17"
    );
    expect(dates).toEqual(["2029-12-27", "2030-01-03", "2030-01-10", "2030-01-17"]);
    expect(new Set(dates.map(weekdayOf)).size).toBe(1);
  });
});

describe("planOccurrences", () => {
  const schedule = {
    startDate: "2030-01-03",
    endDate: null,
    startTime: "19:00",
    duration: 90,
  };

  it("plans the next N weeks with Vietnam start/end instants", () => {
    // Hôm nay (VN) 2030-01-01, nhìn trước 2 tuần => tới 2030-01-15: có 03/01 và 10/01
    const plan = planOccurrences(
      schedule,
      "2030-01-01",
      2,
      new Date("2029-12-31T17:00:00Z")
    );
    expect(plan.map((p) => p.date)).toEqual(["2030-01-03", "2030-01-10"]);
    expect(plan[0].startsAt.toISOString()).toBe("2030-01-03T12:00:00.000Z"); // 19:00 VN
    expect(plan[0].endsAt.toISOString()).toBe("2030-01-03T13:30:00.000Z"); // +90 phút
  });

  it("includes the window's last day", () => {
    // 2030-01-01 + 14 ngày = 2030-01-15; buổi 2030-01-17 chưa tới
    const plan = planOccurrences(
      schedule,
      "2030-01-01",
      2,
      new Date("2029-12-31T17:00:00Z")
    );
    expect(plan).toHaveLength(2);
    const plan3 = planOccurrences(
      schedule,
      "2030-01-01",
      3,
      new Date("2029-12-31T17:00:00Z")
    );
    expect(plan3.map((p) => p.date)).toContain("2030-01-17");
  });

  it("skips occurrences that already started", () => {
    // Đã 20:00 VN ngày 03/01: buổi 19:00 hôm nay đã qua
    const now = new Date("2030-01-03T13:00:00Z");
    const plan = planOccurrences(schedule, "2030-01-03", 2, now);
    expect(plan.map((p) => p.date)).toEqual(["2030-01-10", "2030-01-17"]);
  });

  it("keeps an occurrence later today", () => {
    const now = new Date("2030-01-03T08:00:00Z"); // 15:00 VN
    const plan = planOccurrences(schedule, "2030-01-03", 1, now);
    expect(plan[0].date).toBe("2030-01-03");
  });

  it("respects the end date", () => {
    const plan = planOccurrences(
      { ...schedule, endDate: "2030-01-10" },
      "2030-01-01",
      8,
      new Date("2029-12-31T17:00:00Z")
    );
    expect(plan.map((p) => p.date)).toEqual(["2030-01-03", "2030-01-10"]);
  });
});

describe("describeSchedule", () => {
  it("describes the weekday, time and length", () => {
    expect(
      describeSchedule({ startDate: "2030-01-03", startTime: "19:00", duration: 90 })
    ).toBe("Thứ năm hàng tuần, 19:00 (90 phút)");
  });
});
