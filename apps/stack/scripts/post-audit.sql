\set ON_ERROR_STOP off
\pset pager off

-- Reusable subquery: the ids of the three target posts. Single quotes doubled for \set.
\set target '(SELECT p.id FROM "Post" p JOIN "Publication" pub ON pub.id = p."publicationId" WHERE pub.slug = ''outsidenews'' AND p.slug IN (''avoiding-scams-what-to-know-before-purchasing-critical-new-player-infomation'', ''the-issues-with-spawn-public-opinion'', ''larry-returns-but-more-broke-this-time''))'

\echo '================ 1. POST RECORDS (metadata) ================'
\x on
SELECT p.id, p.slug, p.title, p.subtitle, p."publicationId", p."authorId",
       p.visibility, p."minTierLevel", p."unlockPrice", p."freeAfter", p."scheduledFor",
       p.tags, p.status, p."publishedAt", p."createdAt", p."updatedAt", p."revisedAt",
       p."likeCount", p."dislikeCount", p."commentCount", p."viewCount",
       p."awardCount", p."awardNetTotal",
       p."aiFlaggedAt", p."featuredAt",
       p.moderation, p."moderatedAt", p."moderatedById", p."moderationReason",
       p."coverImageUrl", p."coverPos", p."previewToken"
FROM "Post" p WHERE p.id IN :target
ORDER BY p."publishedAt";
\x off

\echo '================ 2. FULL POST BODY (markdown source) ================'
\x on
SELECT p.slug, length(p.body) AS body_chars, p.body
FROM "Post" p WHERE p.id IN :target
ORDER BY p."publishedAt";
\x off

\echo '================ 3. AUTHOR (User) ================'
\x on
SELECT u.id, u.name, u."displayName", u.handle, u.role, u."discordId",
       u.bio, u."avatarUrl", u."acceptedTosAt", u.moderation,
       u."moderatedAt", u."moderationReason", u."createdAt", u."updatedAt"
FROM "User" u
WHERE u.id IN (SELECT "authorId" FROM "Post" p WHERE p.id IN :target);
\x off

\echo '================ 4. AUTHOR MINECRAFT LINK (in-game identity) ================'
\x on
SELECT ml.* FROM "MinecraftLink" ml
WHERE ml."userId" IN (SELECT "authorId" FROM "Post" p WHERE p.id IN :target);
\x off

\echo '================ 5. PUBLICATION ================'
\x on
SELECT pub.* FROM "Publication" pub
WHERE pub.id IN (SELECT "publicationId" FROM "Post" p WHERE p.id IN :target);
\x off

\echo '================ 6. POST MEDIA (uploaded images/files attached) ================'
SELECT m.id, p.slug, m.url, m.type, m.kind, m.bytes, m."createdAt", m."removedAt", m."removedById"
FROM "PostMedia" m JOIN "Post" p ON p.id = m."postId"
WHERE p.id IN :target
ORDER BY p.slug, m."createdAt";

\echo '================ 7. COMMENTS ================'
SELECT c.id, p.slug, c."authorId", au."displayName" AS author_name,
       c."parentId", c."createdAt", c.body
FROM "PostComment" c
JOIN "Post" p ON p.id = c."postId"
LEFT JOIN "User" au ON au.id = c."authorId"
WHERE p.id IN :target
ORDER BY p.slug, c."createdAt";

\echo '================ 8. LIKES / DISLIKES ================'
SELECT p.slug, lu."displayName" AS user_name, l.*
FROM "PostLike" l
JOIN "Post" p ON p.id = l."postId"
LEFT JOIN "User" lu ON lu.id = l."userId"
WHERE p.id IN :target
ORDER BY p.slug;

\echo '================ 9. VIEWS (per-user view-row count) ================'
SELECT p.slug, count(*) AS view_rows
FROM "PostView" v JOIN "Post" p ON p.id = v."postId"
WHERE p.id IN :target
GROUP BY p.slug;

\echo '================ 10. UNLOCKS (paid per-post purchases) ================'
SELECT p.slug, x.* FROM "PostUnlock" x
JOIN "Post" p ON p.id = x."postId"
WHERE p.id IN :target
ORDER BY p.slug;

\echo '================ 11. AWARDS ================'
SELECT p.slug, a.* FROM "PostAward" a
JOIN "Post" p ON p.id = a."postId"
WHERE p.id IN :target
ORDER BY p.slug;

\echo '================ 12. BOOKMARKS ================'
SELECT p.slug, count(*) AS bookmark_count
FROM "Bookmark" b JOIN "Post" p ON p.id = b."postId"
WHERE p.id IN :target
GROUP BY p.slug;

\echo '================ 13. POLLS ================'
SELECT p.slug, po.* FROM "Poll" po
JOIN "Post" p ON p.id = po."postId"
WHERE p.id IN :target
ORDER BY p.slug;

\echo '================ 14. REPORTS filed against these posts ================'
\x on
SELECT r.*, rep."displayName" AS reporter_name
FROM "Report" r
LEFT JOIN "User" rep ON rep.id = r."reporterId"
WHERE r."targetType" = 'POST' AND r."targetId" IN :target
ORDER BY r."createdAt";
\x off

\echo '================ 15. AUDIT LOG entries referencing these posts ================'
\x on
SELECT al.* FROM "AuditLog" al
WHERE al."targetId" IN :target
ORDER BY al."createdAt";
\x off
