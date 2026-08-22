import { PRIVACY, LEGAL_EFFECTIVE, DISCORD_INVITE } from "@/lib/legal";
import { LegalDoc } from "@/components/legal-doc";

export const metadata = { title: "Privacy · GnomeFundMe" };

export default function PrivacyPage() {
  return (
    <LegalDoc doc={PRIVACY} effective={LEGAL_EFFECTIVE}>
      <p className="text-[var(--gf-faint)] text-xs">
        Reach us on the{" "}
        <a
          href={DISCORD_INVITE}
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-[var(--gf-text)]"
        >
          GnomeFundMe Discord
        </a>
        .
      </p>
    </LegalDoc>
  );
}
