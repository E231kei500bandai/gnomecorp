-- Category rework (2026-06-12): the taxonomy now matches the venue (Law, Towns,
-- Events replace Technology, Gaming, Guides). Data-only: remap any rows on the
-- removed categories (all three had zero live publications at migration time).

UPDATE "Publication" SET category = 'Other' WHERE category IN ('Technology', 'Gaming', 'Guides');
