export interface PickableZone {
  id: string;
  surface: string; // "A" hoặc "B"
}

/**
 * Chọn vùng cho một booking, dựa trên các vùng đang bận.
 * - Sân 5: bất kỳ vùng rảnh nào (theo thứ tự đã sắp xếp).
 * - Sân 7: một mặt cỏ mà CẢ BA vùng đều rảnh.
 * Trả về danh sách id vùng, hoặc null nếu không còn chỗ.
 *
 * Hàm thuần: dùng chung cho đặt sân của khách và sinh buổi của lịch cố định.
 */
export function pickZones(
  fieldType: "five" | "seven",
  zones: PickableZone[],
  busyZoneIds: ReadonlySet<string>
): string[] | null {
  if (fieldType === "five") {
    const free = zones.find((z) => !busyZoneIds.has(z.id));
    return free ? [free.id] : null;
  }

  for (const surface of [...new Set(zones.map((z) => z.surface))].sort()) {
    const surfaceZones = zones.filter((z) => z.surface === surface);
    if (surfaceZones.length > 0 && surfaceZones.every((z) => !busyZoneIds.has(z.id))) {
      return surfaceZones.map((z) => z.id);
    }
  }
  return null;
}
