-- Custom display names are abolished: a player's name everywhere is their linked
-- Minecraft username. Drop the now-unused column.
-- AlterTable
ALTER TABLE "User" DROP COLUMN "displayName";
