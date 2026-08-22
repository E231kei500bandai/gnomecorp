-- Add the SCHEDULED post status (ordered before PUBLISHED to match the schema enum order).
ALTER TYPE "PostStatus" ADD VALUE IF NOT EXISTS 'SCHEDULED' BEFORE 'PUBLISHED';
