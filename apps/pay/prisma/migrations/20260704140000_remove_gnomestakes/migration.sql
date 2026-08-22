-- Retire the defunct GnomeStakes site. SiteLink is a non-custody balance mirror, so
-- its STAKES rows are safe to delete; provenSite is only a provenance hint, so NULL it.
DELETE FROM "SiteLink" WHERE site = 'STAKES';
UPDATE "Identity" SET "provenSite" = NULL WHERE "provenSite" = 'STAKES';

-- Postgres cannot drop an enum value in place, so recreate the Site type without
-- STAKES and swap the two columns that use it. Requires no remaining STAKES rows
-- (handled above).
ALTER TYPE "Site" RENAME TO "Site_old";
CREATE TYPE "Site" AS ENUM ('FUNDME', 'STACK');
ALTER TABLE "SiteLink" ALTER COLUMN "site" TYPE "Site" USING ("site"::text::"Site");
ALTER TABLE "Identity" ALTER COLUMN "provenSite" TYPE "Site" USING ("provenSite"::text::"Site");
DROP TYPE "Site_old";
