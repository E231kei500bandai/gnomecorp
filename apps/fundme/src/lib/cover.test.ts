import { describe, it, expect } from "vitest";
import {
  parseCoverPos,
  serializeCoverPos,
  roundCoverPos,
  isDefaultCoverPos,
  coverImageStyle,
  DEFAULT_COVER_POS,
  COVER_ZOOM_MAX,
} from "@/lib/cover";

describe("cover framing", () => {
  it("parses null / empty / junk to the centered default", () => {
    expect(parseCoverPos(null)).toEqual(DEFAULT_COVER_POS);
    expect(parseCoverPos("")).toEqual(DEFAULT_COVER_POS);
    expect(parseCoverPos("not json")).toEqual(DEFAULT_COVER_POS);
    expect(parseCoverPos('{"x":"nope"}')).toEqual(DEFAULT_COVER_POS);
    expect(parseCoverPos("{}")).toEqual(DEFAULT_COVER_POS);
  });

  it("round-trips a valid framing", () => {
    const raw = serializeCoverPos({ x: 30, y: 70, z: 1.5 });
    expect(raw).not.toBeNull();
    expect(parseCoverPos(raw)).toEqual({ x: 30, y: 70, z: 1.5 });
  });

  it("clamps out-of-range values into bounds", () => {
    expect(parseCoverPos('{"x":-50,"y":250,"z":99}')).toEqual({ x: 0, y: 100, z: COVER_ZOOM_MAX });
    expect(roundCoverPos({ x: -5, y: 130, z: 0.2 })).toEqual({ x: 0, y: 100, z: 1 });
  });

  it("treats the centered/un-zoomed framing as default and stores null for it", () => {
    expect(isDefaultCoverPos({ x: 50, y: 50, z: 1 })).toBe(true);
    expect(serializeCoverPos({ x: 50, y: 50, z: 1 })).toBeNull();
    // A moved focal point or any zoom is not default.
    expect(isDefaultCoverPos({ x: 50, y: 51, z: 1 })).toBe(false);
    expect(serializeCoverPos({ x: 50, y: 50, z: 1.2 })).not.toBeNull();
  });

  it("style omits transform at zoom 1 (so it cannot block a CSS hover scale) but sets it when zoomed", () => {
    const flat = coverImageStyle({ x: 25, y: 75, z: 1 });
    expect(flat.objectPosition).toBe("25% 75%");
    expect(flat.transformOrigin).toBe("25% 75%");
    expect(flat.transform).toBeUndefined();

    const zoomed = coverImageStyle({ x: 40, y: 60, z: 2 });
    expect(zoomed.transform).toBe("scale(2)");
    expect(zoomed.transformOrigin).toBe("40% 60%");
  });
});
