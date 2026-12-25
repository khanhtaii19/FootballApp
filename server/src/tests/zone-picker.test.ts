import { describe, expect, it } from "vitest";
import { pickZones } from "../lib/zone-picker.js";

const zones = [
  { id: "A1", surface: "A" },
  { id: "A2", surface: "A" },
  { id: "A3", surface: "A" },
  { id: "B1", surface: "B" },
  { id: "B2", surface: "B" },
  { id: "B3", surface: "B" },
];
const busy = (...ids: string[]) => new Set(ids);

describe("pickZones (five-a-side)", () => {
  it("takes the first free zone", () => {
    expect(pickZones("five", zones, busy())).toEqual(["A1"]);
    expect(pickZones("five", zones, busy("A1"))).toEqual(["A2"]);
    expect(pickZones("five", zones, busy("A1", "A2", "A3"))).toEqual(["B1"]);
  });

  it("returns null when every zone is busy", () => {
    expect(pickZones("five", zones, busy("A1", "A2", "A3", "B1", "B2", "B3"))).toBeNull();
  });
});

describe("pickZones (seven-a-side)", () => {
  it("takes a whole surface", () => {
    expect(pickZones("seven", zones, busy())).toEqual(["A1", "A2", "A3"]);
  });

  it("skips a surface with any busy zone", () => {
    expect(pickZones("seven", zones, busy("A2"))).toEqual(["B1", "B2", "B3"]);
    expect(pickZones("seven", zones, busy("B3"))).toEqual(["A1", "A2", "A3"]);
  });

  it("returns null when no surface is completely free", () => {
    expect(pickZones("seven", zones, busy("A1", "B1"))).toBeNull();
    expect(pickZones("seven", zones, busy("A3", "B2"))).toBeNull();
  });
});
