// Prisma 7 config. The schema datasource has no `url`; it is supplied here for
// the CLI and via the driver adapter at runtime (see src/lib/db.ts).
import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env["DATABASE_URL"],
  },
});
