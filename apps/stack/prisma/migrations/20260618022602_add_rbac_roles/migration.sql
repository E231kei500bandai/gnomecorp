-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "Role" ADD VALUE 'MODERATOR';
ALTER TYPE "Role" ADD VALUE 'NETWORK_STAFF';
ALTER TYPE "Role" ADD VALUE 'GOVERNMENT_OFFICIAL';
ALTER TYPE "Role" ADD VALUE 'LEGAL';
ALTER TYPE "Role" ADD VALUE 'SUPER_ADMIN';
