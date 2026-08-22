-- AlterEnum
ALTER TYPE "BeneficiaryType" ADD VALUE 'ACCOUNT';

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "autoForward" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "payoutAccountId" BIGINT;

-- AlterTable
ALTER TABLE "CampaignPayout" ADD COLUMN     "toAccountId" BIGINT,
ALTER COLUMN "toUuid" DROP NOT NULL;
