import { describe, it, expect } from "vitest";
import {
  isModerated,
  isBanned,
  isLockedOut,
  isServingStatus,
  isPublicationPubliclyServable,
  isPostPubliclyVisible,
  moderationLabel,
  VISIBLE_OWNER,
  VISIBLE_POST,
  SERVING_PUB_STATUSES,
} from "@/lib/moderation";

describe("moderation predicates", () => {
  it("isModerated / isBanned / isLockedOut", () => {
    expect(isModerated("NONE")).toBe(false);
    expect(isModerated("SUSPENDED")).toBe(true);
    expect(isModerated("BANNED")).toBe(true);

    expect(isBanned("NONE")).toBe(false);
    expect(isBanned("SUSPENDED")).toBe(false);
    expect(isBanned("BANNED")).toBe(true);

    // Suspended and banned are both full lockouts today.
    expect(isLockedOut("NONE")).toBe(false);
    expect(isLockedOut("SUSPENDED")).toBe(true);
    expect(isLockedOut("BANNED")).toBe(true);
  });

  it("isServingStatus covers ACTIVE/PAUSED/ARCHIVED only", () => {
    expect(isServingStatus("ACTIVE")).toBe(true);
    expect(isServingStatus("PAUSED")).toBe(true);
    expect(isServingStatus("ARCHIVED")).toBe(true);
    for (const s of ["DRAFT", "PENDING_REVIEW", "SUSPENDED", "BANNED"]) {
      expect(isServingStatus(s)).toBe(false);
    }
  });

  it("isPublicationPubliclyServable folds in the owner's moderation", () => {
    expect(isPublicationPubliclyServable("ACTIVE", "NONE")).toBe(true);
    expect(isPublicationPubliclyServable("PAUSED", "NONE")).toBe(true);
    expect(isPublicationPubliclyServable("ARCHIVED", "NONE")).toBe(true);
    // status takedown
    expect(isPublicationPubliclyServable("SUSPENDED", "NONE")).toBe(false);
    expect(isPublicationPubliclyServable("BANNED", "NONE")).toBe(false);
    // owner takedown hides an otherwise-live publication
    expect(isPublicationPubliclyServable("ACTIVE", "SUSPENDED")).toBe(false);
    expect(isPublicationPubliclyServable("PAUSED", "BANNED")).toBe(false);
  });

  it("isPostPubliclyVisible cascades post → author → publication → owner", () => {
    const ok = {
      postStatus: "PUBLISHED",
      postModeration: "NONE",
      authorModeration: "NONE",
      pubStatus: "ACTIVE",
      ownerModeration: "NONE",
    };
    expect(isPostPubliclyVisible(ok)).toBe(true);

    expect(isPostPubliclyVisible({ ...ok, postStatus: "DRAFT" })).toBe(false);
    expect(isPostPubliclyVisible({ ...ok, postModeration: "SUSPENDED" })).toBe(false);
    expect(isPostPubliclyVisible({ ...ok, postModeration: "BANNED" })).toBe(false);
    expect(isPostPubliclyVisible({ ...ok, authorModeration: "SUSPENDED" })).toBe(false);
    expect(isPostPubliclyVisible({ ...ok, authorModeration: "BANNED" })).toBe(false);
    expect(isPostPubliclyVisible({ ...ok, pubStatus: "SUSPENDED" })).toBe(false);
    expect(isPostPubliclyVisible({ ...ok, pubStatus: "BANNED" })).toBe(false);
    expect(isPostPubliclyVisible({ ...ok, ownerModeration: "SUSPENDED" })).toBe(false);
    // PAUSED/ARCHIVED publications keep serving their published posts
    expect(isPostPubliclyVisible({ ...ok, pubStatus: "PAUSED" })).toBe(true);
    expect(isPostPubliclyVisible({ ...ok, pubStatus: "ARCHIVED" })).toBe(true);
  });

  it("moderationLabel", () => {
    expect(moderationLabel("SUSPENDED")).toBe("suspended");
    expect(moderationLabel("BANNED")).toBe("banned");
    expect(moderationLabel("NONE")).toBe("active");
  });

  it("where fragments encode the visibility rule", () => {
    expect(VISIBLE_OWNER).toEqual({ moderation: "NONE" });
    expect(VISIBLE_POST).toEqual({ moderation: "NONE", author: { moderation: "NONE" } });
    expect(SERVING_PUB_STATUSES).toEqual(["ACTIVE", "PAUSED", "ARCHIVED"]);
  });
});
