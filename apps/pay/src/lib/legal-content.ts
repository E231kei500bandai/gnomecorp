/**
 * The Terms of Use and Privacy Policy text for GnomePay, as structured data so
 * the /terms and /privacy pages render from one place. Pure, client-safe. Same
 * shape as stack/fundme's legal-content.ts.
 *
 * Compiled from legal/tos/tos-gnomepay.md with one material rewrite: the draft
 * predates the orchestrator model and framed the player Wallet as held in
 * custody by GnomePay. Shipped reality (lib/money/
 * orchestrator.ts): player balances stay with the Connected Service that holds
 * them, GnomePay mirrors them and carries instructions, and the ONE balance
 * GnomePay holds in custody is prepaid advertising credit in the segregated
 * GnomeBeacon account. The Terms say what shipped. Also added: an Advertising
 * section the draft predates, consistent with lib/ads/content-policy.ts
 * (gambling, banking, adult, and scam creatives rejected; landing pages
 * re-verified) and the publisher rev-share model.
 *
 * Redmont-law levers kept from the draft: no binding arbitration (void under
 * Contracts Act s11), no disclaimer of good faith or of funds actually held,
 * never require real-life information including email (Privacy Act s8), fees
 * never stated as interest. The Privacy Policy treats balances and transaction
 * history as protected personal information per Privacy Act s4.
 *
 * Config coupling: Privacy section 3 claims production runs no geolocation.
 * That is true while MAXMIND_DB_PATH stays unset on the Railway services; if
 * geo is ever wired, rewrite section 3 and bump the version FIRST (see
 * lib/ads/geo.ts). Bump LEGAL_VERSION and LEGAL_EFFECTIVE in legal.ts when
 * this changes substantively.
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
    "GnomePay is the identity and payments coordinator for the GnomeCorp services on the DemocracyCraft Minecraft server, operated by GnomeCorp (in-game firm 2231). It deals only in Redmont Dollars, the server currency, which have no real-world monetary value. By accessing or using GnomePay (the \"Service\") you agree to these Terms and our Privacy Policy. You accept them by using the Service, and continued use is your agreement to the current version. These Terms are governed by, and read consistently with, the law of the Commonwealth of Redmont, including the Contracts Act and its implied duty of good faith and fair dealing.",
  sections: [
    {
      heading: "1. Key points (a summary, not the Terms)",
      blocks: [
        {
          list: [
            "GnomePay shows your balances across the GnomeCorp services and carries your transfer instructions to the service that holds each balance. Those balances stay with those services; GnomePay does not hold them.",
            "The one balance GnomePay itself holds is prepaid advertising credit, kept in a dedicated segregated account, backed by real funds, and earning no interest. No balance here is a bank account, deposit, or investment.",
            "We do not lend or extend credit. You cannot spend funds you do not have. Transfers are final once executed.",
            "We never ask for real-life personal information. Redmont law governs, disputes go to the Redmont courts, and we do not use forced arbitration.",
          ],
        },
      ],
    },
    {
      heading: "2. What GnomePay is, and is not",
      blocks: [
        {
          p: "GnomePay coordinates your identity across the GnomeCorp services it links to, such as GnomeStack and GnomeFundMe (each a \"Connected Service\"), and gives you one place to see your balances and move Redmont Dollars. Funds you hold on a Connected Service are held by that service in its own custody under its own terms. GnomePay reads the balance, shows it to you, and, on your instruction, tells the holding service to execute a withdrawal or transfer (each a \"Transfer\"). Each Connected Service is governed by its own terms, and these Terms do not modify them.",
        },
        {
          p: "GnomePay is not a bank and does not provide banking services. No balance shown or held here is a bank account, a deposit, a loan, or an investment, none confers ownership in us, and none earns interest.",
        },
        {
          p: "No credit. We do not extend credit, loans, overdrafts, or buy-now-pay-later. You may only Transfer or spend Redmont Dollars actually available to you.",
        },
        {
          p: "GnomePay is a convenience layer over the Redmont Treasury and the Connected Services. It is not a guaranteed or exclusive means of payment, and every Connected Service can also be used directly.",
        },
      ],
    },
    {
      heading: "3. Eligibility and capacity",
      blocks: [
        {
          list: [
            "You must be a registered player of the server in good standing, and not a permanently deported or banned player.",
            "You confirm you have the legal capacity to enter a binding contract under Redmont law. We may set a minimum-playtime or account-age requirement, and may decline or limit service to new or low-playtime accounts, which Redmont contract law treats as possibly lacking capacity.",
            "One account per person unless we expressly permit otherwise. You may not share, sell, or transfer your account.",
            "We never require real-life personal information, including an email address, as a condition of using the Service (Privacy Act s8). Do not submit it.",
          ],
        },
      ],
    },
    {
      heading: "4. Accounts, identity, and security",
      blocks: [
        {
          p: "You access the Service with your Discord identity, and you can link your Minecraft account by paying a unique micro-amount from it in-game, which the Treasury attests came from that account; the payment becomes your advertising credit. GnomePay links your identity across Connected Services so you can sign in and transact in one place, and by using GnomePay you consent to that linking for the purpose of operating the Service.",
        },
        {
          p: "You are responsible for all activity under your account. Keep your credentials secure and tell us promptly about any suspected unauthorised use. We may require reasonable verification that an account is yours before processing Transfers or resolving disputes, and where two claims to the same identity conflict, a person reviews the conflict; nothing is merged automatically.",
        },
      ],
    },
    {
      heading: "5. Balances and Transfers",
      blocks: [
        {
          p: "The balance GnomePay shows for a Connected Service is read from that service and refreshed when you look; the service remains the custodian. A Transfer you start here is an instruction: GnomePay validates it, records it, and passes it to the service that holds the funds, which executes the movement of real Redmont Dollars. We do not create money. Every Redmont Dollar moved is a real, backed Treasury balance.",
        },
        {
          p: "You authorise the Transfers you initiate. Transfers are final once executed and may not be reversible. Check the destination and amount before confirming.",
        },
        {
          p: "We may set minimums, maximums, velocity limits, and processing times, and may delay, decline, or place a hold on a Transfer or account where we reasonably suspect fraud, error, exploitation, or breach of these Terms, or where law or server rules require it.",
        },
        {
          p: "We may correct errors, and may reverse or instruct the reversal of Transfers arising from bugs, exploits, fraud, or mistaken payments, and may recover amounts you owe us, including from balances we hold for you.",
        },
        {
          p: "You may withdraw available balances to your linked in-game account, subject to these Terms, limits, and verification. If your account is inactive for an extended period, we may notify you and take reasonable steps to return balances we hold for you; server-level pruning of inactive in-game balances is outside our control. You are responsible for any taxes arising from your activity, and we may deduct or remit amounts where law or server rules require it.",
        },
      ],
    },
    {
      heading: "6. Advertising: GnomeAds",
      blocks: [
        {
          p: "GnomeAds is the Service's self-serve advertising product. Advertising credit you deposit is the one balance GnomePay holds in custody: it sits in a dedicated account segregated from all other estate money, stays backed by real funds, and earns no interest. Serving bills your credit per impression, and you may withdraw uncommitted credit to your linked in-game account, subject to these Terms.",
        },
        {
          p: "The DemocracyCraft server periodically levies a tax on the total balance held in that segregated account. Because the tax is charged on the pooled balance of everyone's held funds, we allocate the actual tax charged in proportion to the funds held at the moment it is levied - advertiser credit, accrued publisher earnings, and our own retained revenue alike - and deduct each holder's share. We add no fee and keep no part of it beyond our own funds' proportional share.",
        },
        {
          p: "Campaigns, creatives, and landing pages are reviewed before and while they run. Gambling, banking and financial services, adult content, and deceptive offers are not accepted, and we may hold, pause, or reject a campaign or creative at our discretion, including after it has started. A paused campaign keeps its budget reserved so it can resume; unspent budget on a rejected or closed campaign returns to your withdrawable credit.",
        },
        {
          p: "Publishers who carry GnomeAds banners earn a disclosed share of the revenue their impressions bill, paid to the account they nominate. Publishers must embed ad units as documented and must not manufacture impressions or clicks; we may pause or remove a publisher for invalid traffic.",
        },
        {
          p: "An advertisement is the advertiser's statement, not ours, and we do not endorse what it offers. Advertisers are responsible for their creatives and landing pages complying with law and server rules, including the Commercial Standards Act's false and misleading advertising standards.",
        },
      ],
    },
    {
      heading: "7. Anti-fraud and lawful use",
      blocks: [
        {
          p: "You must not use GnomePay to launder money, move proceeds of crime, finance unlawful activity, or evade server rules or law. Consistent with the Criminal Code Act, we may freeze, decline, reverse, or report Transfers or funds that we reasonably believe involve fraud or proceeds of crime, and may suspend accounts involved.",
        },
      ],
    },
    {
      heading: "8. Fees",
      blocks: [
        {
          p: "The Service's fees, if any, are disclosed within the Service, and the advertising revenue share is disclosed to publishers. We may change fees prospectively with reasonable notice. We will not misstate our fees. We do not charge interest, and any fee will be stated as a fee, not as interest.",
        },
      ],
    },
    {
      heading: "9. Prohibited conduct",
      blocks: [
        {
          p: "You must not: use the Service for any unlawful purpose; commit fraud, scams, or misrepresentation; launder money or move proceeds of crime; operate a bank or other financial institution through the Service, including taking deposits, lending, paying or promising interest or returns, or running money-transmission or currency-exchange services for others (Commercial Standards Act s9); exploit bugs or the server economy; exploit new or inexperienced players; manufacture ad impressions or clicks; use bots or automation without permission; multi-account or share accounts to gain advantage; circumvent limits or controls; or attack, probe, or reverse-engineer the Service.",
        },
      ],
    },
    {
      heading: "10. Intellectual property",
      blocks: [
        {
          p: "The Service, including its software and branding, is owned by us or our licensors and is protected, including by automatic protection under the Intellectual Property Act. We grant you a limited, revocable, non-transferable licence to use the Service for its intended purpose. Do not use our marks without our written permission. Advertisers keep the rights in their creatives and grant us a licence to store, review, and display them for serving.",
        },
      ],
    },
    {
      heading: "11. Privacy",
      blocks: [
        {
          p: "GnomePay coordinates identity across Connected Services, so our Privacy Policy is central to how it works. We process information on lawful bases under the Privacy Act, including performance of this contract, our legitimate interests, and your consent, and the Act treats the financial records we hold, including balances and transaction history, as protected personal information. We do not require, and ask you not to provide, real-life personal information.",
        },
      ],
    },
    {
      heading: "12. Disclaimers",
      blocks: [
        {
          p: "To the fullest extent permitted by Redmont law, the Service is provided \"as is\" and \"as available\" without warranties of any kind. We do not warrant uninterrupted, timely, or error-free Transfers, continuous availability, or any outcome. We are not responsible for the server, the Treasury, Discord, or other third-party systems.",
        },
      ],
    },
    {
      heading: "13. Limitation of liability",
      blocks: [
        {
          p: "To the fullest extent permitted by Redmont law, we are not liable for indirect, incidental, special, consequential, or exemplary losses, for lost profits or opportunities, or for losses arising from a delayed, declined, or failed Transfer, third-party conduct, or events beyond our reasonable control.",
        },
        {
          p: "Our total aggregate liability to you for any claim arising out of the Service is limited to the greater of (a) the balances we actually held for you when the liability arose, such as advertising credit, and (b) the fees you paid us in the 90 days before the event giving rise to the claim.",
        },
        {
          p: "Nothing in these Terms limits liability that cannot be limited under Redmont law, including our duty of good faith and fair dealing and our responsibility for funds properly held in custody for you. We do not exclude liability for our own fraud or for misappropriation of funds entrusted to us.",
        },
      ],
    },
    {
      heading: "14. Indemnification",
      blocks: [
        {
          p: "To the extent permitted by Redmont law, you will indemnify and hold us harmless from claims, losses, and reasonable costs arising from your use of the Service, your breach of these Terms, your violation of law or server rules, or your infringement of another person's rights.",
        },
      ],
    },
    {
      heading: "15. Suspension and termination",
      blocks: [
        {
          p: "We may suspend, restrict, or terminate your access or account, acting reasonably and in good faith, including for suspected breach, fraud, exploitation, legal or server-rule requirements, or risk to the Service or others. You may stop using the Service at any time and withdraw balances we hold for you, subject to these Terms.",
        },
        {
          p: "On termination we will return the available, properly-owed balances we hold for you after settling amounts you owe and completing any reasonable investigation; funds connected to fraud, exploitation, or breach may be withheld or reversed. If we discontinue the Service, we will give reasonable notice and a window to withdraw.",
        },
      ],
    },
    {
      heading: "16. Changes to the Service and these Terms",
      blocks: [
        {
          p: "We may modify or discontinue features, limits, Connected Services, and fees, and may amend these Terms. We post the current version at this address with its effective date and, for material changes, give reasonable notice within the Service. Continued use after a change takes effect is your acceptance of it. If you do not accept a change, stop using the Service and withdraw any balance we hold for you.",
        },
      ],
    },
    {
      heading: "17. Governing law, disputes, and general terms",
      blocks: [
        {
          p: "These Terms are governed by the law of the Commonwealth of Redmont. If a dispute arises, contact us first and we will try in good faith to resolve it, and the parties may agree to non-binding mediation. Consistent with the Contracts Act, nothing in these Terms requires binding arbitration or removes your right to bring a matter before the courts of Redmont.",
        },
        {
          p: "If any provision is unenforceable, the rest remain in effect, and our not enforcing a right is not a waiver of it. These Terms, the Privacy Policy, and rules published within the Service are the entire agreement. We may assign these Terms on a transfer of the Service; you may not assign without our consent. We are not liable for failures beyond our reasonable control, but that does not excuse our own mismanagement, negligence, or misuse of funds held in custody.",
        },
      ],
    },
  ],
};

export const PRIVACY: LegalDocContent = {
  title: "Privacy Policy",
  intro:
    "This Privacy Policy explains what information GnomePay collects, why, and your rights over it, in line with the Commonwealth of Redmont Privacy Act. GnomePay coordinates identity and payments across the GnomeCorp services, so much of what it holds is what the Act protects most: financial records held by a private organisation, including balances and transaction history, are personal information under the Act, and we handle yours accordingly. We never require real-life information about you, including an email address.",
  sections: [
    {
      heading: "1. We never require real-life information",
      blocks: [
        {
          p: "Under Privacy Act s8 we do not require, and ask you not to provide, real-life personal information such as your legal name, age, address, phone number, email address, or images. Sign-in runs through Discord requesting only the basic profile: your Discord account id, username, and avatar. The sign-in scope deliberately excludes your email, so Discord never shows it to us. Keep real-life information out of payment memos and support requests.",
        },
      ],
    },
    {
      heading: "2. What we collect",
      blocks: [
        {
          list: [
            "Account: your Discord account id, username, and avatar, the role we assign you, and the technical tokens Discord issues at sign-in. A session record stops being valid after about a month or when you sign out.",
            "Minecraft link: your in-game name and UUID, proven by a unique micro-payment from your account that the Treasury attests; the challenge record (amount, transaction id, outcome) is kept.",
            "Estate identity: one canonical record linking your Discord identity, your Minecraft identity, and your accounts on Connected Services, so you can sign in and move money in one place. It can be assembled from an account you already linked on a Connected Service, so it may exist before your first GnomePay visit. Where two claims to the same identity conflict, a person reviews the conflict; nothing is merged automatically.",
            "Financial records: the balances Connected Services report for you, your instruction history (withdrawals, transfers to players and firms, cross-site transfers, with destinations and amounts), your advertising credit ledger, advertising withdrawals, and publisher earnings and payouts.",
            "Treasury transaction records: when you pay one of our accounts, or we pay you, the Treasury's record of that transaction (payer, payee, amount, memo) enters our books, as it does for any payment.",
            "Advertiser and publisher business records: campaigns, creatives, landing pages, budgets, review notes, and nominated payout accounts.",
          ],
        },
      ],
    },
    {
      heading: "3. If you only ever see an ad",
      blocks: [
        {
          p: "GnomeAds banners run on GnomeCorp sites and partner sites. The ad frame sets one cookie, gads_vid, a random identifier used to cap how often you see the same campaign. It lasts a year, and your browser partitions it per site, so it cannot connect your visits on one site with your visits on another. We store a salted hash of it, never the identifier itself.",
        },
        {
          p: "A serving record (the hashed viewer id, the hour of day derived from your browser timezone, the site and slot, the price, and whether the ad was seen or clicked) is kept for 30 days, then reduced to aggregate counts that identify no one. Your IP address is used in memory to limit request rates and is never stored or logged by the application, and production runs no geolocation, so not even a country is recorded. The ad frame is told which site and slot it sits in and your browser timezone, never which page you are reading.",
        },
      ],
    },
    {
      heading: "4. Cookies",
      blocks: [
        {
          p: "GnomePay itself sets cookies only for sign-in: a session cookie readable by the server only, a request-forgery guard, and short-lived cookies for the Discord handshake. The one advertising cookie is gads_vid, described in section 3. There are no analytics cookies and no tracking pixels anywhere on the Service.",
        },
      ],
    },
    {
      heading: "5. Why we use it (lawful bases)",
      blocks: [
        {
          p: "We process your information on the lawful bases in Privacy Act s9: to perform our contract with you (your account, balances, Transfers, campaigns, and payouts), with your consent (linking your Minecraft account), and for our legitimate interests (preventing fraud and invalid traffic, scheduling and capping ads by viewer-local time, keeping every ledger reconciled against the real Treasury balance, and securing the Service).",
        },
      ],
    },
    {
      heading: "6. When we share it",
      blocks: [
        {
          list: [
            "Connected Services: to run one identity across the estate, a Connected Service can resolve your canonical identity (Minecraft name, UUID, link status, and which Connected Services you have an account on), receives the Transfer instructions you initiate, and reports your balances back.",
            "The Redmont Treasury: executing a Transfer shares the destination and amount with the Treasury and the receiving party, as any payment does.",
            "Discord: our operations channel receives alerts that name campaigns and publishers; they never carry viewer identifiers.",
            "Railway: hosts the Service, so traffic passes through its platform and it keeps its own infrastructure logs.",
            "Authorities: we disclose information where Redmont law or DemocracyCraft server rules lawfully require it.",
          ],
        },
        {
          p: "We do not sell personal information, and we run no analytics or data partnerships. One mirror is broader than our own books: for accounting and reconciliation, the Treasury feeds of estate accounts and the reporting feeds of Connected Services record each transaction's counterparty (in-game name and UUID), item-level trade detail, and recurring-payment patterns, including for players who have never used GnomePay. That is what any payee's books record about the people who pay them. We keep those records under the legitimate-interests basis for as long as the books they reconcile, and access is restricted to the operator.",
        },
      ],
    },
    {
      heading: "7. Retention and deletion",
      blocks: [
        {
          list: [
            "Financial records (instruction history, ledgers, withdrawals, payouts) are kept indefinitely: a ledger that forgets cannot reconcile, and the deletion right in the Privacy Act yields to records needed for financial and legal integrity.",
            "Ad serving records that identify a viewer are kept for 30 days, then aggregated.",
            "Sessions stop being valid after about a month, or when you sign out.",
            "You can delete a draft campaign and cancel an open Minecraft link challenge yourself.",
            "Everything else: ask us through Discord. The operator handles requests by hand: we delete what is no longer needed, and where a record must stay, such as money records and the audit trail, we say so and restrict access to it.",
          ],
        },
      ],
    },
    {
      heading: "8. Your rights",
      blocks: [
        {
          p: "Your rights under Privacy Act s6 include being informed about how your information is handled (this Policy), access to the information we hold about you, correction, deletion where the information is no longer needed, withdrawing consent, and making a complaint. Where a breach of the Act causes you quantifiable loss or harm, it lets you seek damages through civil proceedings in the Redmont courts. GnomeCorp (in-game firm 2231), as operator, is accountable for requests under this Policy; to make one, contact us through the Discord link below.",
        },
      ],
    },
    {
      heading: "9. Security, changes, and contact",
      blocks: [
        {
          p: "Money operations re-check your role on every write and fail closed. Advertising money is held apart from all other estate money in a dedicated account and reconciled against the real Treasury balance. Publisher API secrets are stored as hashes, impression billing is authenticated end to end, and the audit trail of admin actions records no network addresses. We may update this Policy; the current version lives at this address with its effective date, and we will note material changes in the Service.",
        },
      ],
    },
  ],
};
