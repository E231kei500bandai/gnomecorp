-- AlterTable: admin home-page spotlight pick for a post (null = not featured)
ALTER TABLE "Post" ADD COLUMN "featuredAt" TIMESTAMP(3);
