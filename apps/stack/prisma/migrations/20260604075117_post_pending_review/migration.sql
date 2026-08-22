-- Add the author-approval state. Add-only (the value is not used in this migration),
-- so it is safe under `prisma migrate deploy` on PostgreSQL.
ALTER TYPE "PostStatus" ADD VALUE IF NOT EXISTS 'PENDING_REVIEW';
