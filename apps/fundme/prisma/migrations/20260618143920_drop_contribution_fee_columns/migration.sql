/*
  Warnings:

  - You are about to drop the column `coveredFee` on the `Contribution` table. All the data in the column will be lost.
  - You are about to drop the column `fee` on the `Contribution` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "Contribution" DROP COLUMN "coveredFee",
DROP COLUMN "fee";
