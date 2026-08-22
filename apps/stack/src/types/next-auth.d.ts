import type { Role, ModerationStatus } from "@/generated/prisma/enums";
import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: Role;
      hideAiSlop: boolean;
      stretchyAvatars: boolean;
      moderation: ModerationStatus;
    } & DefaultSession["user"];
  }
}
