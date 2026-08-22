import { describe, it, expect } from "vitest";
import {
  resolveRoleFrom,
  canManagePublication,
  canManageMembers,
  canWritePosts,
  canPublishDirectly,
  canApprovePosts,
  canEditPost,
  canSeeUnpublished,
  canReadAll,
  isFounderOnly,
  type PubRoleContext,
} from "@/lib/permissions";
import type { PublicationRole, MemberStatus, Role } from "@/generated/prisma/enums";

const OWNER = "u-owner";
const COOWNER = "u-co";
const AUTHOR = "u-author";
const STRANGER = "u-stranger";

function ctx(
  userId: string | null,
  opts?: { member?: { role: PublicationRole; status: MemberStatus }; siteRole?: Role },
): PubRoleContext {
  return resolveRoleFrom({
    userId,
    ownerId: OWNER,
    siteRole: opts?.siteRole ?? null,
    member: opts?.member ? { id: "m1", role: opts.member.role, status: opts.member.status } : null,
  });
}

const founder = ctx(OWNER);
const coOwner = ctx(COOWNER, { member: { role: "CO_OWNER", status: "ACTIVE" } });
const author = ctx(AUTHOR, { member: { role: "AUTHOR", status: "ACTIVE" } });
const admin = ctx(STRANGER, { siteRole: "ADMIN" });
const stranger = ctx(STRANGER);
const anon = ctx(null);

describe("resolveRoleFrom", () => {
  it("identifies the founder", () => {
    expect(founder.isFounder).toBe(true);
    expect(founder.role).toBe("OWNER");
    expect(founder.memberId).toBeNull();
  });
  it("identifies an active co-owner / author", () => {
    expect(coOwner.isCoOwner).toBe(true);
    expect(coOwner.memberId).toBe("m1");
    expect(author.isAuthor).toBe(true);
  });
  it("treats INVITED / REMOVED members as having no role", () => {
    expect(ctx(COOWNER, { member: { role: "CO_OWNER", status: "INVITED" } }).role).toBeNull();
    expect(ctx(AUTHOR, { member: { role: "AUTHOR", status: "REMOVED" } }).isAuthor).toBe(false);
  });
  it("carries the site admin flag but not a publication role", () => {
    expect(admin.isAdmin).toBe(true);
    expect(admin.role).toBeNull();
  });
  it("returns the empty context for an anonymous viewer", () => {
    expect(anon.userId).toBeNull();
    expect(anon.role).toBeNull();
  });
});

describe("management capabilities", () => {
  it("canManagePublication: founder + co-owner only", () => {
    expect([founder, coOwner].map(canManagePublication)).toEqual([true, true]);
    expect([author, admin, stranger, anon].map(canManagePublication)).toEqual([false, false, false, false]);
  });
  it("canManageMembers: founder + co-owner only", () => {
    expect([founder, coOwner].map(canManageMembers)).toEqual([true, true]);
    expect([author, admin, stranger].map(canManageMembers)).toEqual([false, false, false]);
  });
  it("canWritePosts: founder + co-owner + author", () => {
    expect([founder, coOwner, author].map(canWritePosts)).toEqual([true, true, true]);
    expect([admin, stranger, anon].map(canWritePosts)).toEqual([false, false, false]);
  });
  it("canPublishDirectly: founder + co-owner (authors must submit for review)", () => {
    expect([founder, coOwner].map(canPublishDirectly)).toEqual([true, true]);
    expect([author, admin, stranger].map(canPublishDirectly)).toEqual([false, false, false]);
  });
  it("canApprovePosts: founder + co-owner", () => {
    expect([founder, coOwner].map(canApprovePosts)).toEqual([true, true]);
    expect([author, admin, stranger].map(canApprovePosts)).toEqual([false, false, false]);
  });
});

describe("post edit + visibility", () => {
  const ownPost = { authorId: AUTHOR };
  const othersPost = { authorId: "someone-else" };

  it("founder/co-owner edit any post", () => {
    expect(canEditPost(othersPost, founder)).toBe(true);
    expect(canEditPost(othersPost, coOwner)).toBe(true);
  });
  it("author edits only their own", () => {
    expect(canEditPost(ownPost, author)).toBe(true);
    expect(canEditPost(othersPost, author)).toBe(false);
  });
  it("admin cannot edit via author controls; stranger cannot edit", () => {
    expect(canEditPost(othersPost, admin)).toBe(false);
    expect(canEditPost(ownPost, stranger)).toBe(false);
  });
  it("canSeeUnpublished adds site admins (moderation) but keeps author own-only", () => {
    expect(canSeeUnpublished(othersPost, admin)).toBe(true);
    expect(canSeeUnpublished(ownPost, author)).toBe(true);
    expect(canSeeUnpublished(othersPost, author)).toBe(false);
    expect(canSeeUnpublished(othersPost, founder)).toBe(true);
  });
});

describe("read-all + founder-only", () => {
  it("canReadAll: founder / co-owner / admin (not plain authors)", () => {
    expect([founder, coOwner, admin].map(canReadAll)).toEqual([true, true, true]);
    expect([author, stranger, anon].map(canReadAll)).toEqual([false, false, false]);
  });
  it("isFounderOnly: only the founder", () => {
    expect([founder, coOwner, admin, author, anon].map(isFounderOnly)).toEqual([true, false, false, false, false]);
  });
});
