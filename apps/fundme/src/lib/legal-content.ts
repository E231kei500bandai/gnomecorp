/**
 * The Terms of Use and Privacy Policy text for GnomeFundMe, as structured data
 * so the /terms and /privacy pages render from one place. Pure, client-safe.
 *
 * Drafted to be enforceable under Commonwealth of Redmont law: no binding
 * arbitration (void under the Contracts Act), no disclaimer of our duty of good
 * faith or of funds held in custody, GnomeFundMe is kept strictly non-investment
 * and may not be used for banking or other financial-institution activity
 * (Commercial Standards Act s9), and we never require real-life information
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
    "GnomeFundMe is a community crowdfunding platform for the DemocracyCraft Minecraft server, operated by GnomeCorp (in-game firm 2099). It deals only in DemocracyCraft server currency and has no real-world monetary value. By accessing or using GnomeFundMe (the \"Service\"), as a creator or a backer, you agree to these Terms and our Privacy Policy. You accept them by using the Service, and continued use is your agreement to the current version. These Terms are governed by, and read consistently with, the law of the Commonwealth of Redmont, including the Contracts Act and its implied duty of good faith and fair dealing.",
  sections: [
    {
      heading: "1. Eligibility and capacity",
      blocks: [
        {
          list: [
            "You must be a registered DemocracyCraft player in good standing, and not a permanently deported or banned player.",
            "You confirm you have the legal capacity to enter a binding agreement under Redmont law. You must link your Minecraft account to create campaigns or move funds, and you are responsible for activity on your account.",
            "We never require real-life personal information as a condition of using the Service. Please do not submit it. You sign in with Discord and link your Minecraft account, which is all we need.",
          ],
        },
      ],
    },
    {
      heading: "2. Our role: a platform, not a party",
      blocks: [
        {
          p: "GnomeFundMe provides the platform that lets creators raise DemocracyCraft currency and lets backers contribute. We are not the creator, not a fundraiser, and not a party to the agreement between a creator and a backer.",
        },
        {
          p: "We do not create, own, endorse, vet for accuracy, or guarantee any campaign, its purpose, its feasibility, or the delivery of any reward. A backer's contractual relationship is with the creator, and a backer's recourse for non-delivery is against the creator.",
        },
      ],
    },
    {
      heading: "3. Not an investment, security, or banking service",
      blocks: [
        {
          p: "Contributions are donations or payments for non-financial rewards. GnomeFundMe does not offer or facilitate equity, shares, securities, investment contracts, profit-sharing, revenue-sharing, dividends, interest, or any financial return. Backers are not investors and acquire no ownership, financial, or creditor interest in any creator or in us. Creators must not present or structure a campaign as an investment, and we may remove any campaign that does.",
        },
        {
          p: "GnomeFundMe is not a financial institution, and you may not use it as one or on behalf of one. The Commercial Standards Act defines a financial institution as a business that deals in deposits, loans, or investments, and lists four kinds: Commercial Banks, Investment Banks, Stock Exchanges, and Credit Unions. You may not use any campaign, your wallet, or any other part of the Service to take or solicit deposits, to pay or promise interest or returns, to lend money or arrange credit, to invest or manage money for others, to deal in shares, securities, or fund interests, or to run money-transmission, currency-exchange, or insurance services. You also may not use the Service to operate or front for a bank or any other financial institution. We may remove any campaign that does this and suspend or close any account behind it.",
        },
      ],
    },
    {
      heading: "4. Funds, custody, and disbursement",
      blocks: [
        {
          p: "Wallets are custodial and short-term. Funds you add are held by GnomeFundMe in a custodial capacity, backed by real DemocracyCraft currency, and are not a deposit, loan, or investment; they earn no interest. Because the DemocracyCraft Treasury taxes held balances, we hold your funds only as long as needed: a wallet balance you have not spent is returned automatically to your linked Minecraft account within about an hour, and you may also withdraw it yourself at any time. Adding funds and withdrawals are free, and we charge no platform fee.",
        },
        {
          p: "Contributions are forwarded promptly and are final. When you contribute, the funds reach the campaign's recipient within a short time rather than sitting in escrow, and once forwarded they cannot be recalled. If a campaign's payout destination is missing or invalid, its contributions wait until the destination is fixed or an administrator returns them under our published rules for refunds and for failed or fraudulent campaigns. Outside those rules, refunds are a matter between backer and creator.",
        },
        {
          p: "The DemocracyCraft server periodically levies a tax on the total balance held in our custodial account. Because that tax is charged on the pooled balance of everyone's held funds, we allocate the actual tax charged in proportion to the funds held at the moment it is levied and deduct each holder's share. We add no fee and keep no part of it beyond our own funds' proportional share, and funds already returned or forwarded bear none. We do not create money: every balance is backed by real funds. We may correct errors and reverse transactions arising from bugs, exploits, fraud, or mistaken payments, and may recover amounts you owe us. You remain responsible for any taxes on your own activity.",
        },
      ],
    },
    {
      heading: "5. Creator and backer responsibilities",
      blocks: [
        {
          p: "Creators are solely responsible for their campaigns, including the accuracy of what they state, the legality of their fundraising and rewards, their use of the funds, and delivery of anything they promise. Creators will indemnify us for claims arising from their campaign, use of funds, content, or breach of these Terms.",
        },
        {
          p: "Backers understand that campaigns may not succeed, may be delayed, and may never deliver promised rewards, and that they contribute at their own risk. We may, but are not obliged to, assist, mediate, or act against a creator.",
        },
      ],
    },
    {
      heading: "6. Prohibited conduct",
      blocks: [
        {
          p: "You must not use the Service for any unlawful purpose; run fraudulent, deceptive, or misleading campaigns; launder money or move proceeds of crime; raise funds for prohibited purposes; structure a campaign as a security or investment; act as or on behalf of a bank or other financial institution, or use the Service for deposit-taking, lending, interest, investment, securities, or money-transmission activity (see section 3); exploit bugs or the server economy; exploit new or inexperienced players; use bots or automation without our permission; multi-account or share accounts to gain advantage; harass others; or attack, probe, or reverse-engineer the Service.",
        },
      ],
    },
    {
      heading: "7. Content and intellectual property",
      blocks: [
        {
          p: "The Service, including its software and branding, is owned by us or our licensors and is protected, including by automatic trademark under the Intellectual Property Act. You retain ownership of content you submit to your campaign, and you grant us a non-exclusive, royalty-free licence to host, display, and distribute it to operate and promote the Service. You are responsible for your content and confirm you hold the rights to it.",
        },
        {
          p: "We respond to intellectual-property complaints. Consistent with the Intellectual Property Act, a rights-holder should send a Cease-and-Desist style notice, and we may remove or disable allegedly infringing content and suspend repeat infringers.",
        },
      ],
    },
    {
      heading: "8. Privacy",
      blocks: [
        {
          p: "Our handling of personal information is set out in our Privacy Policy. We process information on lawful bases under the Privacy Act, including performance of this contract, our legitimate interests, and your consent, and we never require real-life personal information.",
        },
      ],
    },
    {
      heading: "9. Disclaimers and limitation of liability",
      blocks: [
        {
          p: "To the fullest extent permitted by Redmont law, the Service is provided \"as is\" and \"as available\" without warranties of any kind. We do not warrant uninterrupted or error-free operation, the success or honesty of any campaign, or any outcome, and we are not responsible for the DemocracyCraft server, the Treasury, Discord, or the conduct of creators or backers.",
        },
        {
          p: "To the fullest extent permitted by Redmont law, we are not liable for indirect, incidental, special, or consequential losses, lost profits or opportunities, or losses arising from campaign failure, creator or backer conduct, or events beyond our reasonable control. Our total liability to you for any claim is limited to the greater of the funds properly held by us for you when the liability arose and the fees you paid us in the prior 90 days.",
        },
        {
          p: "Nothing in these Terms limits liability that cannot be limited under Redmont law, including our duty of good faith and fair dealing and our responsibility for funds properly held in custody. We do not exclude liability for our own fraud or for misappropriation of funds entrusted to us.",
        },
      ],
    },
    {
      heading: "10. Indemnity, suspension, and changes",
      blocks: [
        {
          p: "To the extent permitted by Redmont law, you will indemnify us against claims, losses, and reasonable costs arising from your use of the Service, your breach of these Terms, or your violation of law or server rules. We may suspend, restrict, or terminate your access, account, or any campaign at any time, with or without cause, and with or without notice. Your access to the Service is a permission that we grant and may revoke. This discretion does not extend to your funds. The duty of good faith and fair dealing that Redmont law reads into these Terms still applies, and we do not disclaim it, so on any suspension or termination we keep handling funds held for you in good faith. We return undisbursed contributions or release properly-owed funds, after settling amounts you owe us and any reasonable investigation, and we may withhold or reverse funds connected to fraud, exploitation, or breach.",
        },
        {
          p: "We may modify or discontinue features and may amend these Terms. We post changes in the Service, and continued use after a change takes effect is your acceptance of it.",
        },
      ],
    },
    {
      heading: "11. Governing law and disputes",
      blocks: [
        {
          p: "These Terms are governed by the law of the Commonwealth of Redmont. If a dispute arises, you agree to first contact us and try in good faith to resolve it, and the parties may agree to non-binding mediation. Consistent with the Contracts Act, nothing in these Terms requires binding arbitration or removes your right to bring a matter before the courts of Redmont. A dispute between a creator and a backer is between those parties. If any provision is unenforceable, the rest remain in effect, and our not enforcing a right is not a waiver of it.",
        },
      ],
    },
  ],
};

export const PRIVACY: LegalDocContent = {
  title: "Privacy Policy",
  intro:
    "This Privacy Policy explains what information GnomeFundMe collects, why, and your rights over it, in line with the Commonwealth of Redmont Privacy Act. GnomeFundMe is built to need as little personal information as possible, and we never require real-life information about you.",
  sections: [
    {
      heading: "1. We never require real-life information",
      blocks: [
        {
          p: "Under Privacy Act s8 we do not require, and ask you not to provide, real-life personal information (such as your legal name, age, address, phone number, email address, or images). We sign you in through Discord requesting only the basic profile (your Discord account id, username, and avatar), and we deliberately do not request your email. Please keep real-life information out of campaign text, comments, and any other input.",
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
            "Financial activity: your wallet balance, deposits, withdrawals, contributions, and the campaigns you create or back, kept as a ledger.",
            "Campaign content you publish, and any messages or support requests you send.",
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
          p: "We process your information on the lawful bases in Privacy Act s9: to perform our contract with you (running your account, wallet, and campaigns), for our legitimate interests (operating, improving, and securing the Service and preventing fraud and money laundering), where you have consented, and where required or permitted by law or server rules.",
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
          p: "Public campaign pages and anything you post publicly are public by design and are not protected personal information under the Privacy Act.",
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
