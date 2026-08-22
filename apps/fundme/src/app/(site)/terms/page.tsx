import { TERMS, LEGAL_EFFECTIVE, DISCORD_INVITE } from "@/lib/legal";
import { LegalDoc } from "@/components/legal-doc";

export const metadata = { title: "Terms · GnomeFundMe" };

export default function TermsPage() {
  return (
    <LegalDoc doc={TERMS} effective={LEGAL_EFFECTIVE}>
      <p className="text-[var(--gf-faint)] text-xs">
        You accept these Terms and the Privacy Policy by using GnomeFundMe; continued use of the site is your
        agreement to them. Reach us on the{" "}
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
