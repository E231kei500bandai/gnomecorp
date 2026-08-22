import { PRIVACY, LEGAL_EFFECTIVE, DISCORD_INVITE } from "@/lib/legal";
import { LegalDoc } from "@/components/legal-doc";

export const metadata = { title: "Privacy · GnomePay" };

export default function PrivacyPage() {
  return (
    <LegalDoc doc={PRIVACY} effective={LEGAL_EFFECTIVE}>
      <p className="text-xs text-[color:var(--gf-faint)]">
        To ask about your information, or to exercise any right above, reach us on the{" "}
        <a
          href={DISCORD_INVITE}
          target="_blank"
          rel="noopener noreferrer"
          className="underline transition-colors hover:text-[color:var(--gf-text)]"
        >
          GnomeCorp Discord
        </a>
        .
      </p>
    </LegalDoc>
  );
}
