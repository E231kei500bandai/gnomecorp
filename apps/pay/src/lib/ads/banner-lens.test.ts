import { describe, expect, it } from "vitest";
import {
  BANNER_ZOOM_MAX,
  DEFAULT_BANNER_POS,
  UPSCALE_FLOOR,
  clamp01,
  drawRect,
  fitScale,
  isDefaultBannerPos,
  roundBannerPos,
  type BannerPos,
} from "./banner-lens";

const TARGETS: [number, number][] = [
  [728, 90],
  [300, 250],
];
const SOURCES: [number, number][] = [
  [1200, 1200],
  [2000, 400],
  [400, 2000],
  [100, 100],
  [50, 40], // smaller than both slots
];
const FR = [0, 0.5, 1];
const ZS = [1, 2, BANNER_ZOOM_MAX];
const EPS = 1e-6;

describe("drawRect covering invariant", () => {
  it("always fully covers the frame (no letterbox) for every src/target/pos", () => {
    for (const [tW, tH] of TARGETS) {
      for (const [sw, sh] of SOURCES) {
        for (const z of ZS) {
          for (const x of FR) {
            for (const y of FR) {
              const { dx, dy, dw, dh } = drawRect(sw, sh, tW, tH, { x, y, z });
              expect(dx).toBeLessThanOrEqual(EPS);
              expect(dy).toBeLessThanOrEqual(EPS);
              expect(dx + dw).toBeGreaterThanOrEqual(tW - EPS);
              expect(dy + dh).toBeGreaterThanOrEqual(tH - EPS);
            }
          }
        }
      }
    }
  });
});

describe("fitScale binding axis", () => {
  it("picks the axis that needs the most magnification to cover", () => {
    expect(fitScale(100, 100, 728, 90)).toBeCloseTo(728 / 100); // wide frame, width binds
    expect(fitScale(100, 100, 300, 250)).toBeCloseTo(300 / 100); // width binds
    expect(fitScale(400, 100, 300, 250)).toBeCloseTo(250 / 100); // wide source, height binds
    expect(fitScale(100, 400, 728, 90)).toBeCloseTo(728 / 100); // tall source into wide frame, width binds
  });
});

describe("zoom", () => {
  it("grows the drawn image monotonically with z", () => {
    const a = drawRect(800, 600, 728, 90, { x: 0.5, y: 0.5, z: 1 });
    const b = drawRect(800, 600, 728, 90, { x: 0.5, y: 0.5, z: 2 });
    expect(b.dw).toBeGreaterThan(a.dw);
    expect(b.dh).toBeGreaterThan(a.dh);
    expect(b.dw / a.dw).toBeCloseTo(2);
  });

  it("z=1 centered equals a plain cover crop centered in the frame", () => {
    const { dx, dy, dw, dh } = drawRect(1000, 1000, 300, 250, { x: 0.5, y: 0.5, z: 1 });
    expect(dx).toBeCloseTo((300 - dw) / 2);
    expect(dy).toBeCloseTo((250 - dh) / 2);
  });
});

describe("pos helpers", () => {
  it("clamp01 bounds to [0,1]", () => {
    expect(clamp01(-0.3)).toBe(0);
    expect(clamp01(1.7)).toBe(1);
    expect(clamp01(0.42)).toBe(0.42);
  });

  it("roundBannerPos clamps and rounds stably", () => {
    const r = roundBannerPos({ x: 1.999, y: -5, z: 99 });
    expect(r.x).toBe(1);
    expect(r.y).toBe(0);
    expect(r.z).toBe(BANNER_ZOOM_MAX);
    expect(roundBannerPos({ x: 0.12345678, y: 0.5, z: 1.23456 })).toEqual({ x: 0.1235, y: 0.5, z: 1.235 });
  });

  it("isDefaultBannerPos recognizes the identity lens", () => {
    expect(isDefaultBannerPos(DEFAULT_BANNER_POS)).toBe(true);
    expect(isDefaultBannerPos({ x: 0.4, y: 0.5, z: 1 } as BannerPos)).toBe(false);
    expect(isDefaultBannerPos({ x: 0.5, y: 0.5, z: 1.2 } as BannerPos)).toBe(false);
  });
});

describe("upscale floor", () => {
  it("flags a source smaller than the slot", () => {
    // 50x40 into 300x250 needs >1.5x magnification to cover.
    expect(fitScale(50, 40, 300, 250)).toBeGreaterThan(UPSCALE_FLOOR);
    // a large source does not.
    expect(fitScale(4000, 3000, 300, 250)).toBeLessThan(UPSCALE_FLOOR);
  });
});
