import { describe, it, expect } from "vitest";
import { formatAdminDate, selectOptions, filterState } from "@/lib/admin-format";

describe("formatAdminDate", () => {
  const d = new Date("2026-06-13T15:20:25.123Z");
  it("formats UTC at each precision", () => {
    expect(formatAdminDate(d, "date")).toBe("2026-06-13");
    expect(formatAdminDate(d, "minute")).toBe("2026-06-13 15:20");
    expect(formatAdminDate(d, "datetime")).toBe("2026-06-13 15:20:25");
  });
  it("defaults to minute precision", () => {
    expect(formatAdminDate(d)).toBe("2026-06-13 15:20");
  });
  it("accepts an ISO string and stays in UTC regardless of host zone", () => {
    expect(formatAdminDate("2026-01-02T03:04:05.000Z", "datetime")).toBe("2026-01-02 03:04:05");
  });
});

describe("selectOptions", () => {
  it("prepends the all-sentinel then maps values", () => {
    expect(selectOptions(["A", "B"], "All")).toEqual([
      { value: "", label: "All" },
      { value: "A", label: "A" },
      { value: "B", label: "B" },
    ]);
  });
  it("applies a label formatter", () => {
    expect(selectOptions(["PENDING_REVIEW"], "Any", (v) => v.toLowerCase().replace("_", " "))).toEqual([
      { value: "", label: "Any" },
      { value: "PENDING_REVIEW", label: "pending review" },
    ]);
  });
});

describe("filterState", () => {
  it("keeps only truthy requested keys", () => {
    expect(filterState({ kind: "VIDEO", q: "", page: undefined, status: "SENT" }, ["kind", "q", "status"])).toEqual({
      kind: "VIDEO",
      status: "SENT",
    });
  });
});
