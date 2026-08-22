SELECT p.slug,
       p.title,
       p.status,
       p."publishedAt",
       p."createdAt",
       p."scheduledFor"
FROM "Post" p
JOIN "Publication" pub ON pub.id = p."publicationId"
WHERE pub.slug = 'outsidenews'
  AND p.slug = 'larry-returns-but-more-broke-this-time';
