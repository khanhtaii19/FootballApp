/** Định dạng hiển thị dùng trong email (giờ Việt Nam, tiền VND). */

export const TIME_ZONE = "Asia/Ho_Chi_Minh";

export function formatVnd(amount: number): string {
  return `${new Intl.NumberFormat("vi-VN").format(amount)}đ`;
}

const parts = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function vnParts(date: Date): Record<string, string> {
  const map: Record<string, string> = {};
  for (const p of parts.formatToParts(date)) map[p.type] = p.value;
  return map;
}

/** "18:30" theo giờ Việt Nam. */
export function formatTimeVn(date: Date): string {
  const p = vnParts(date);
  return `${p.hour}:${p.minute}`;
}

/** "01/01/2030" theo giờ Việt Nam. */
export function formatDateVn(date: Date): string {
  const p = vnParts(date);
  return `${p.day}/${p.month}/${p.year}`;
}

/** "Thứ năm, 03/01/2030" theo giờ Việt Nam. */
export function formatDayVn(date: Date): string {
  const weekday = new Intl.DateTimeFormat("vi-VN", {
    weekday: "long",
    timeZone: TIME_ZONE,
  }).format(date);
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}, ${formatDateVn(date)}`;
}

/** "18:00 - 19:30" */
export function formatRangeVn(start: Date, end: Date): string {
  return `${formatTimeVn(start)} - ${formatTimeVn(end)}`;
}

export function fieldTypeLabel(fieldType: string): string {
  switch (fieldType) {
    case "five":
      return "Sân 5";
    case "seven":
      return "Sân 7";
    default:
      return "Khóa sân";
  }
}
