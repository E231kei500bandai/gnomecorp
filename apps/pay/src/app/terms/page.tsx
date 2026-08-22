import { TERMS, LEGAL_EFFECTIVE, DISCORD_INVITE } from "@/lib/legal";
import { LegalDoc } from "@/components/legal-doc";

export const metadata = { title: "Terms · GnomePay" };

export default function TermsPage() {
  return (
    <LegalDoc doc={TERMS} effective={LEGAL_EFFECTIVE}>
      <p className="text-xs text-[color:var(--gf-faint)]">
        You accept these Terms and the Privacy Policy by using GnomePay; continued use
        of the Service is your agreement to them. Reach us on the{" "}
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
