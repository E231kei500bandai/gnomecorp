/**
 * The Terms of Use and Privacy Policy text for Gnomestack, as structured data so
 * the /terms and /privacy pages render from one place. Pure, client-safe.
 *
 * Drafted to be enforceable under Commonwealth of Redmont law: no binding
 * arbitration (void under the Contracts Act), no disclaimer of our duty of good
 * faith or of funds held in custody, authors keep their copyright, the Service
 * may not be used for banking or other financial-institution activity (Commercial
 * Standards Act s9), and we never require real-life information including email
 * (Privacy Act s8). Access may be suspended at our discretion, but funds held for
 * a user are always handled in good faith. Acceptance is by use of the site. Bump
 * LEGAL_VERSION and LEGAL_EFFECTIVE in legal.ts when this changes substantively.
 */

export type LegalBlock = { p: string } | { list: string[] };
export interface LegalSection {
  heading: string;
  blocks: LegalBlock[];
}
export interface LegalDocContent {
  title: string;
  intro: string;
  sections: LegalSection[];
}

export const TERMS: LegalDocContent = {
  title: "Terms of Use",
  intro:
    "Gnomestack is a community newsletter and content platform for the DemocracyCraft Minecraft server, operated by GnomeCorp (in-game firm 2162). It deals only in DemocracyCraft server currency and has no real-world monetary value. By accessing or using Gnomestack (the \"Service\"), as a writer or a reader, you agree to these Terms and our Privacy Policy. You accept them by using the Service, and continued use is your agreement to the current version. These Terms are governed by, and read consistently with, the law of the Commonwealth of Redmont, including the Contracts Act and its implied duty of good faith and fair dealing.",
  sections: [
    {
      heading: "1. Eligibility and capacity",
      blocks: [
        {
          list: [
            "You must be a registered DemocracyCraft player in good standing, and not a permanently deported or banned player.",
            "You confirm you have the legal capacity to enter a binding agreement under Redmont law. You must link your Minecraft account to move funds or run a publication, and you are responsible for activity on your account.",
            "We never require real-life personal information, including an email address, as a condition of using the Service. The Service works through your Discord and Minecraft identity and delivers on the site, so you do not need to give us an email. Please keep real-life information out of your posts, comments, and any other input.",
          ],
        },
      ],
    },
    {
      heading: "2. Our role as the platform",
      blocks: [
        {
          p: "Gnomestack provides the platform that lets writers publish content and offer free or paid access, and lets readers access it. We are not the writer, do not create or own writer content, and are not a party to the agreement between a writer and a reader. We do not endorse, verify, or guarantee any content, and we are not responsible for a writer's statements, conduct, or delivery.",
        },
      ],
    },
    {
      heading: "3. Funds, custody, and disbursement",
      blocks: [
        {
          p: "Wallets are custodial and short-term. Funds you add are held by Gnomestack in a custodial capacity, backed by real DemocracyCraft currency, and are not a deposit, loan, or investment; they earn no interest. Because the DemocracyCraft Treasury taxes held balances, we hold your funds only as long as needed: a wallet balance you have not spent is returned automatically to your linked Minecraft account within about an hour, and you may also withdraw it yourself at any time. Adding funds and withdrawals are free, and we charge no platform fee.",
        },
        {
          p: "Purchases are final, and writer earnings are paid out promptly. Subscriptions, passes, and post unlocks are charged from your wallet to the publication's escrow and forwarded to the writer (and any revenue-share members) within a short time rather than accruing; once forwarded they cannot be recalled. Refunds are at the discretion of the writer or Gnomestack admins. We do not create money: every balance is backed by real funds. We may correct errors and reverse transactions arising from bugs, exploits, fraud, or mistaken payments, and may recover amounts you owe us.",
        },
        {
          p: "The DemocracyCraft server periodically levies a tax on the total balance held in our custodial account. Because that tax is charged on the pooled balance of everyone's held funds, we allocate the actual tax charged in proportion to the funds held at the moment it is levied and deduct each holder's share. We add no fee and keep no part of it beyond our own funds' proportional share, and funds already returned or forwarded bear none. You remain responsible for any taxes on your own activity.",
        },
        {
          p: "Gnomestack is not a financial institution, and you may not use it as one or on behalf of one. The Commercial Standards Act defines a financial institution as a business that deals in deposits, loans, or investments, and lists four kinds: Commercial Banks, Investment Banks, Stock Exchanges, and Credit Unions. You may not use your wallet, a publication, a subscription, or any other part of the Service to take or solicit deposits, to pay or promise interest or returns, to lend money or arrange credit, to invest or manage money for others, to deal in shares, securities, or fund interests, or to run money-transmission, currency-exchange, or insurance services. You also may not use the Service to operate or front for a bank or any other financial institution. Subscriptions, passes, and unlocks pay for access to content and carry no financial return. We may remove any publication that breaks this rule and suspend or close any account behind it.",
        },
      ],
    },
    {
      heading: "4. Access, subscriptions, and billing",
      blocks: [
        {
          p: "Access you buy is a limited, personal, revocable, non-transferable licence to view specified content while it remains available. It is not ownership of the content, and it is not a guarantee that any content stays available.",
        },
        {
          p: "A subscription renews each period from your wallet until you turn off auto-renew, and your access continues through the period you have paid for. You may turn off auto-renew at any time. A writer or Gnomestack may change the price of future periods with reasonable notice, and continuing a subscription after the change accepts the new price. We do not extend credit, so access requires available funds in your wallet.",
        },
      ],
    },
    {
      heading: "5. Writer content and intellectual property",
      blocks: [
        {
          p: "You retain ownership of content you publish. Under the Intellectual Property Act your original work attracts automatic copyright. You grant us a non-exclusive, royalty-free licence to host, format, display, and deliver your content to your permitted readers and to promote it within the Service, and you grant your paying readers a personal licence to access it under their entitlement. You are responsible for your content, including that it is lawful and that you hold the rights to it, and readers may not copy, redistribute, resell, or publicly repost paid content beyond their entitlement.",
        },
        {
          p: "We respond to intellectual-property complaints. Consistent with the Intellectual Property Act, a rights-holder should send a Cease-and-Desist style notice identifying the work and the material, and we may remove or disable access to allegedly infringing content (which may appear to readers as a removed-content placeholder) and suspend or terminate repeat infringers.",
        },
      ],
    },
    {
      heading: "6. Content standards, conduct, and moderation",
      blocks: [
        {
          p: "You must not use the Service for any unlawful purpose; publish content that is unlawful, fraudulent, infringing, plagiarised, or in breach of server rules; commit fraud or misrepresentation; launder money or move proceeds of crime; act as or on behalf of a bank or other financial institution, or use the Service for deposit-taking, lending, interest, investment, securities, or money-transmission activity (see section 3); exploit bugs or the server economy; exploit new or inexperienced players; use bots or automation without our permission; multi-account or share accounts or entitlements to gain advantage; circumvent paywalls; harass others; or attack, probe, or reverse-engineer the Service.",
        },
        {
          p: "We may review, remove, restrict, or place a placeholder over content, and may pause, suspend, or refund publications, acting reasonably and in good faith, but we are not obliged to monitor content.",
        },
      ],
    },
    {
      heading: "7. Privacy",
      blocks: [
        {
          p: "Our handling of personal information is set out in our Privacy Policy. We process information on lawful bases under the Privacy Act, including performance of this contract, our legitimate interests, and your consent, and we never require real-life personal information, including email.",
        },
      ],
    },
    {
      heading: "8. Disclaimers and limitation of liability",
      blocks: [
        {
          p: "To the fullest extent permitted by Redmont law, the Service is provided \"as is\" and \"as available\" without warranties of any kind. We do not warrant uninterrupted or error-free operation, the accuracy, quality, or continued availability of any content, or any outcome, and we are not responsible for the DemocracyCraft server, the Treasury, Discord, or the conduct of writers or readers.",
        },
        {
          p: "To the fullest extent permitted by Redmont law, we are not liable for indirect, incidental, special, or consequential losses, lost profits or opportunities, or losses arising from content, writer or reader conduct, removal of content, or events beyond our reasonable control. Our total liability to you for any claim is limited to the greater of the funds properly held by us for you when the liability arose and the amounts you paid us in the prior 90 days.",
        },
        {
          p: "Nothing in these Terms limits liability that cannot be limited under Redmont law, including our duty of good faith and fair dealing and our responsibility for funds properly held in custody. We do not exclude liability for our own fraud or for misappropriation of funds entrusted to us.",
        },
      ],
    },
    {
      heading: "9. Indemnity, suspension, and changes",
      blocks: [
        {
          p: "To the extent permitted by Redmont law, you will indemnify us against claims, losses, and reasonable costs arising from your use of the Service, your content, your breach of these Terms, or your violation of law or server rules. We may suspend, restrict, or terminate your access, account, or content at any time, with or without cause, and with or without notice. Your access to the Service is a permission that we grant and may revoke. This discretion does not extend to your funds. The duty of good faith and fair dealing that Redmont law reads into these Terms still applies, and we do not disclaim it, so on any suspension or termination we keep handling funds held for you in good faith. We return your unspent wallet balance and release properly-owed writer funds, after settling amounts you owe us and any reasonable investigation, and we may withhold or reverse funds connected to fraud, exploitation, or breach.",
        },
        {
          p: "We may modify or discontinue features and may amend these Terms. We post changes in the Service, and continued use after a change takes effect is your acceptance of it.",
        },
      ],
    },
    {
      heading: "10. Governing law and disputes",
      blocks: [
        {
          p: "These Terms are governed by the law of the Commonwealth of Redmont. If a dispute arises, you agree to first contact us and try in good faith to resolve it, and the parties may agree to non-binding mediation. Consistent with the Contracts Act, nothing in these Terms requires binding arbitration or removes your right to bring a matter before the courts of Redmont. A dispute between a writer and a reader is between those parties. If any provision is unenforceable, the rest remain in effect, and our not enforcing a right is not a waiver of it.",
        },
      ],
    },
  ],
};

export const PRIVACY: LegalDocContent = {
  title: "Privacy Policy",
  intro:
    "This Privacy Policy explains what information Gnomestack collects, why, and your rights over it, in line with the Commonwealth of Redmont Privacy Act. Gnomestack is built to need as little personal information as possible, and we never require real-life information about you, including an email address.",
  sections: [
    {
      heading: "1. We never require real-life information",
      blocks: [
        {
          p: "Under Privacy Act s8 we do not require, and ask you not to provide, real-life personal information (such as your legal name, age, address, phone number, email address, or images). A newsletter usually runs on email; Gnomestack is built to deliver on the site and through your Discord identity instead, so we do not ask for your email. We sign you in through Discord requesting only the basic profile (your Discord account id, username, and avatar). Please keep real-life information out of your posts, comments, and any other input.",
        },
      ],
    },
    {
      heading: "2. What we collect",
      blocks: [
        {
          list: [
            "Account: your Discord account id, username, and avatar, and the role we assign you.",
            "Minecraft link: your in-game player name and UUID, so funds reach the right account.",
            "Financial activity: your wallet balance, deposits, withdrawals, subscriptions, passes, and unlocks, kept as a ledger.",
            "Content you publish or comment, and any support requests you send.",
            "Technical: session and basic log data needed to operate and secure the Service.",
          ],
        },
        {
          p: "The Privacy Act treats financial records held by a private organisation, including balances and transaction history, as personal information, and we handle yours accordingly.",
        },
      ],
    },
    {
      heading: "3. Why we use it (lawful bases)",
      blocks: [
        {
          p: "We process your information on the lawful bases in Privacy Act s9: to perform our contract with you (running your account, wallet, subscriptions, and publications), for our legitimate interests (operating, improving, and securing the Service and preventing fraud and money laundering), where you have consented, and where required or permitted by law or server rules.",
        },
      ],
    },
    {
      heading: "4. When we share it",
      blocks: [
        {
          list: [
            "DemocracyCraft and the Redmont Treasury: the minimum needed to move server currency to and from your linked account.",
            "Our administrators and moderators, on a need-to-know basis, to run the Service and investigate abuse.",
            "Authorities and regulators where lawfully required, or to comply with law or server rules.",
            "We do not sell your personal information.",
          ],
        },
        {
          p: "Published content and anything you post publicly are public by design and are not protected personal information under the Privacy Act.",
        },
      ],
    },
    {
      heading: "5. Your rights",
      blocks: [
        {
          p: "Under Privacy Act s6 you may be informed about how your information is handled (this Policy), access the information we hold about you, have it corrected, ask us to delete it where it is no longer needed (subject to records we must keep for financial and legal integrity), withdraw consent, use a pseudonym where practicable, and make a complaint. Where a breach of the Act causes you quantifiable loss, the Act allows you to seek damages. To exercise any of these, contact us through the Discord link below.",
        },
      ],
    },
    {
      heading: "6. Security, retention, and changes",
      blocks: [
        {
          p: "We apply reasonable safeguards to protect your information against loss, theft, and unauthorised access, and limit access to those who need it. We keep your information while your account is active and for as long as needed to run the Service, keep accurate financial records, and meet legal or server-rule obligations. Permanently deported players are not entitled to the protections of the Privacy Act, except the protection of real-life information, which always applies. We may update this Policy and will note material changes in the Service.",
        },
      ],
    },
  ],
};
