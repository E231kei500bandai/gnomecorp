import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from "pdf-lib";
import type { FinancialReport } from "@/lib/financials";

/**
 * Formal financial-statement PDF for the tax-exemption filing. This is a
 * purpose-built accounting document, NOT a render of the operator console. It
 * carries only what appears on real non-profit statements: a cover, the Statement
 * of Financial Position, Statement of Activities, Statement of Cash Flows, and the
 * Notes. Figures use accounting presentation (right-aligned, grouped, `$` on the
 * first line of a section and on totals, negatives in parentheses, single rule
 * above a subtotal, double rule under a total). No diagnostics, proof lines, flags
 * or explanatory chatter.
 */

export interface StatementEntity {
  legalName: string;
  taxId: string;
  address: string;
  jurisdiction: string;
  treasuryAccountId: number;
}

const PW = 612;
const PH = 792;
const M = 72;
const TOP = PH - M; // 720
const BOTTOM = 66;
const LEFT = M; // 72
const RULE_L = 418; // left edge of the figure column rules
const NUM_R = 540; // right edge of figures
const DOLLAR_X = 424; // fixed x for the "$" glyph
const LINE = 15;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function usDate(d: Date): string {
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

function periodPhrase(key: string, asOf: string): string {
  if (/^\d{4}-\d{2}$/.test(key)) return `For the month ended ${asOf}`;
  if (/^\d{4}-Q[1-4]$/.test(key)) return `For the quarter ended ${asOf}`;
  if (/^\d{4}$/.test(key)) return `For the year ended ${asOf}`;
  return `For the period from inception through ${asOf}`;
}

function isZero(s: string): boolean {
  return !s || s === "0.00" || s === "-0.00";
}

/** Accounting figure: grouped, 2dp, negatives parenthesized. "-" for nil. */
function fig(s: string): string {
  if (isZero(s)) return "-";
  const neg = s.startsWith("-");
  const [intPart, frac = "00"] = (neg ? s.slice(1) : s).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const body = `${grouped}.${(frac + "00").slice(0, 2)}`;
  return neg ? `(${body})` : body;
}

interface Fonts {
  reg: PDFFont;
  bold: PDFFont;
  ital: PDFFont;
}

class Builder {
  private page!: PDFPage;
  private y = TOP;
  readonly pages: PDFPage[] = [];

  constructor(private doc: PDFDocument, private f: Fonts) {}

  newPage(): void {
    this.page = this.doc.addPage([PW, PH]);
    this.pages.push(this.page);
    this.y = TOP;
  }

  private draw(text: string, x: number, size: number, font: PDFFont): void {
    this.page.drawText(text, { x, y: this.y, size, font, color: rgb(0, 0, 0) });
  }

  centered(text: string, size: number, font: PDFFont, gap = LINE): void {
    const w = font.widthOfTextAtSize(text, size);
    this.draw(text, (PW - w) / 2, size, font);
    this.y -= gap;
  }

  space(h: number): void {
    this.y -= h;
  }

  sectionTitle(text: string): void {
    this.y -= 4;
    this.draw(text, LEFT, 10.5, this.f.bold);
    this.y -= LINE;
  }

  private hline(atY: number, thickness = 0.75): void {
    this.page.drawLine({ start: { x: RULE_L, y: atY }, end: { x: NUM_R, y: atY }, thickness, color: rgb(0, 0, 0) });
  }

  /** One statement line: label (optionally indented) and a right-aligned figure. */
  row(opts: { label: string; amount?: string; indent?: number; bold?: boolean; dollar?: boolean; ruleAbove?: boolean; doubleBelow?: boolean }): void {
    const font = opts.bold ? this.f.bold : this.f.reg;
    if (opts.ruleAbove) this.hline(this.y + 11);
    this.draw(opts.label, LEFT + (opts.indent ?? 0) * 14, 10, font);
    if (opts.amount !== undefined) {
      const t = fig(opts.amount);
      const w = font.widthOfTextAtSize(t, 10);
      this.draw(t, NUM_R - w, 10, font);
      if (opts.dollar) this.draw("$", DOLLAR_X, 10, font);
    }
    this.y -= LINE;
    if (opts.doubleBelow) {
      this.hline(this.y + 12);
      this.hline(this.y + 14);
    }
  }

  /** Wrapped body paragraph (for the notes). */
  paragraph(text: string, size = 9.5): void {
    const font = this.f.reg;
    const maxW = NUM_R - LEFT;
    const words = text.split(/\s+/);
    let line = "";
    for (const word of words) {
      const trial = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(trial, size) > maxW && line) {
        this.draw(line, LEFT, size, font);
        this.y -= size + 3;
        line = word;
      } else {
        line = trial;
      }
    }
    if (line) {
      this.draw(line, LEFT, size, font);
      this.y -= size + 3;
    }
  }

  noteHeading(text: string): void {
    this.y -= 6;
    this.draw(text, LEFT, 10, this.f.bold);
    this.y -= LINE;
  }
}

export async function buildStatementsPdf(report: FinancialReport, entity: StatementEntity, asOf: Date): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${entity.legalName} Financial Statements - ${report.period.label}`);
  doc.setProducer("GnomeFundMe");
  doc.setCreator("GnomeFundMe");

  const fonts: Fonts = {
    reg: await doc.embedFont(StandardFonts.TimesRoman),
    bold: await doc.embedFont(StandardFonts.TimesRomanBold),
    ital: await doc.embedFont(StandardFonts.TimesRomanItalic),
  };
  const b = new Builder(doc, fonts);

  const asOfStr = usDate(asOf);
  const periodStr = periodPhrase(report.period.key, asOfStr);

  // Page header block shared by each statement page.
  const header = (title: string, dateLine: string) => {
    b.newPage();
    b.space(6);
    b.centered(entity.legalName || "Organization", 15, fonts.bold, 17);
    b.centered(title, 12.5, fonts.bold, 15);
    b.centered(dateLine, 11, fonts.reg, 26);
  };

  // ---- Cover ---------------------------------------------------------------
  b.newPage();
  b.space(190);
  b.centered(entity.legalName || "Organization", 24, fonts.bold, 40);
  b.centered("FINANCIAL STATEMENTS", 15, fonts.reg, 24);
  b.centered(periodStr, 12.5, fonts.reg, 20);
  // Footer identity block on the cover.
  b.space(320);
  b.centered(`A not-for-profit organization of ${entity.jurisdiction}`, 10.5, fonts.reg, 14);
  if (entity.address) b.centered(entity.address, 10.5, fonts.reg, 14);
  b.centered(`Tax registration no. ${entity.taxId || "N/A"}`, 10.5, fonts.reg, 14);

  // ---- Statement of Financial Position -------------------------------------
  const bs = report.balanceSheet;
  header("Statement of Financial Position", `As of ${asOfStr}`);
  b.sectionTitle("Assets");
  b.row({ label: "Cash held in custodial accounts", amount: bs.assets.custodialCash, indent: 1, dollar: true });
  b.row({ label: "Total assets", amount: bs.totalAssets, bold: true, dollar: true, ruleAbove: true, doubleBelow: true });
  b.space(8);
  b.sectionTitle("Liabilities and net assets");
  b.row({ label: "Custodial funds due to contributors", amount: bs.liabilities.wallets, indent: 1, dollar: true });
  b.row({ label: "Custodial funds held in campaign escrow", amount: bs.liabilities.escrow, indent: 1 });
  if (!isZero(bs.liabilities.unattributed)) b.row({ label: "Unidentified receipts", amount: bs.liabilities.unattributed, indent: 1 });
  b.row({ label: "Total liabilities", amount: bs.liabilities.total, indent: 1, bold: true, ruleAbove: true });
  b.space(3);
  b.row({ label: "Net assets without donor restrictions", amount: bs.netAssets.total, indent: 1 });
  b.row({ label: "Total liabilities and net assets", amount: bs.totalClaims, bold: true, dollar: true, ruleAbove: true, doubleBelow: true });

  // ---- Statement of Activities ---------------------------------------------
  const ac = report.activity;
  const contributedCapital = addStr(ac.components.seedBaseline, ac.components.capitalContributions, ac.components.refundReversals);
  const distributions = addStr(ac.components.firmDraws, ac.components.manualDistributions); // negative
  const showFee = !isZero(ac.components.feeRevenue);
  const showOther = !isZero(ac.components.firmRevenue);
  header("Statement of Activities", periodStr);
  b.sectionTitle("Changes in net assets without donor restrictions");
  b.row({ label: "Revenue and support:", indent: 0 });
  if (showFee) b.row({ label: "Platform fee revenue", amount: ac.components.feeRevenue, indent: 1, dollar: true });
  if (showOther) b.row({ label: "Other income", amount: ac.components.firmRevenue, indent: 1, dollar: !showFee });
  if (!showFee && !showOther) b.row({ label: "Contributions and grants", amount: "0.00", indent: 1, dollar: true });
  b.row({ label: "Total revenue and support", amount: ac.revenue, indent: 1, bold: true, ruleAbove: true });
  b.row({ label: "Expenses:", indent: 0 });
  if (ac.expenseLines.length) {
    for (const l of ac.expenseLines) b.row({ label: l.label, amount: l.amount, indent: 1 });
  } else {
    b.row({ label: "Program and administrative expenses", amount: "0.00", indent: 1 });
  }
  b.row({ label: "Total expenses", amount: ac.expenses, indent: 1, bold: true, ruleAbove: true });
  b.row({ label: "Change in net assets from operations", amount: addStr(ac.revenue, negStr(ac.expenses)), ruleAbove: true });
  if (!isZero(contributedCapital) || !isZero(distributions)) {
    b.space(2);
    b.row({ label: "Capital transactions:", indent: 0 });
    if (!isZero(contributedCapital)) b.row({ label: "Contributed capital", amount: contributedCapital, indent: 1 });
    if (!isZero(distributions)) b.row({ label: "Capital distributions", amount: distributions, indent: 1 });
  }
  if (!isZero(ac.components.unclassified)) b.row({ label: "Other changes in net assets", amount: ac.components.unclassified, indent: 1 });
  b.row({ label: "Change in net assets", amount: ac.changeInNetAssets, bold: true, ruleAbove: true });
  b.row({ label: "Net assets, beginning of period", amount: ac.openingNetAssets });
  b.row({ label: "Net assets, end of period", amount: ac.closingNetAssets, bold: true, dollar: true, ruleAbove: true, doubleBelow: true });

  // ---- Statement of Cash Flows ---------------------------------------------
  const cf = report.cashFlows;
  header("Statement of Cash Flows", periodStr);
  b.sectionTitle("Cash flows from custodial and operating activities");
  b.row({ label: "Deposits and receipts collected", amount: cf.receiptsDeposits, indent: 1, dollar: true });
  if (!isZero(cf.receiptsDirectContributions)) b.row({ label: "Contributions received directly", amount: cf.receiptsDirectContributions, indent: 1 });
  if (!isZero(cf.receiptsSeed)) b.row({ label: "Custodial baseline established", amount: cf.receiptsSeed, indent: 1 });
  b.row({ label: "Creator payouts disbursed", amount: negStr(cf.payoutsSettled), indent: 1 });
  b.row({ label: "Wallet withdrawals disbursed", amount: negStr(cf.withdrawalsSettled), indent: 1 });
  if (!isZero(cf.firmPayoutsSettled)) b.row({ label: "Firm payouts disbursed", amount: negStr(cf.firmPayoutsSettled), indent: 1 });
  if (!isZero(cf.firmWithdrawalsSettled)) b.row({ label: "Firm capital withdrawals", amount: negStr(cf.firmWithdrawalsSettled), indent: 1 });
  if (!isZero(cf.manualOutflows)) b.row({ label: "Manual firm disbursements", amount: negStr(cf.manualOutflows), indent: 1 });
  if (!isZero(cf.timingBridge)) b.row({ label: "Net change in unsettled disbursements", amount: cf.timingBridge, indent: 1 });
  if (!isZero(cf.otherUnclassified)) b.row({ label: "Other movements", amount: cf.otherUnclassified, indent: 1 });
  b.row({ label: "Net change in cash", amount: cf.netChange, bold: true, ruleAbove: true });
  b.row({ label: "Cash, beginning of period", amount: cf.openingCash });
  b.row({ label: "Cash, end of period", amount: cf.closingCash, bold: true, dollar: true, ruleAbove: true, doubleBelow: true });

  // ---- Notes ---------------------------------------------------------------
  header("Notes to Financial Statements", periodStr);
  const feeClause = showFee
    ? "The Organization operated a platform fee that was discontinued effective June 18, 2026; fee revenue recognized in this period predates that date. The Organization charges no fee thereafter and is not operated for profit."
    : "The Organization charges no platform fee and is not operated for profit.";
  b.noteHeading("Note 1 - Nature of organization");
  b.paragraph(
    `${entity.legalName} is a not-for-profit crowdfunding organization operating in ${entity.jurisdiction} under tax registration number ${entity.taxId || "N/A"}. The Organization receives contributions on behalf of campaigns and holds contributor and campaign funds in a custodial capacity. ${feeClause}`,
  );
  b.noteHeading("Note 2 - Basis of accounting");
  b.paragraph(
    "The accompanying financial statements are prepared by management. Amounts disbursed are recognized when settled through the Treasury (cash basis). Contributions, deposits and payouts flow through funds held for others and are recognized as custodial assets and liabilities rather than as revenue or expense of the Organization. All amounts are stated in the Treasury unit of account.",
  );
  b.noteHeading("Note 3 - Custodial funds and net assets");
  b.paragraph(
    "Cash held in custodial accounts represents amounts held on behalf of contributors and campaigns and is offset by a corresponding liability of equal amount. Net assets without donor restrictions represent the Organization's operating capital. The custodial ledger is reconciled to the Treasury account of record at each period end.",
  );

  // ---- Footers (page numbers) ----------------------------------------------
  const total = b.pages.length;
  b.pages.forEach((pg, i) => {
    pg.drawLine({ start: { x: LEFT, y: BOTTOM + 14 }, end: { x: NUM_R, y: BOTTOM + 14 }, thickness: 0.5, color: rgb(0.6, 0.6, 0.6) });
    // Cover page (i === 0) carries no running footer text, only the rule is skipped.
    if (i === 0) return;
    pg.drawText("See accompanying notes to the financial statements.", { x: LEFT, y: BOTTOM, size: 8, font: fonts.ital, color: rgb(0.3, 0.3, 0.3) });
    const pageStr = `Page ${i + 1} of ${total}`;
    const w = fonts.reg.widthOfTextAtSize(pageStr, 8);
    pg.drawText(pageStr, { x: NUM_R - w, y: BOTTOM, size: 8, font: fonts.reg, color: rgb(0.3, 0.3, 0.3) });
  });

  return doc.save();
}

// --- small decimal-string helpers (2dp, no float) ---------------------------

function toCents(s: string): bigint {
  if (!s) return 0n;
  const neg = s.startsWith("-");
  const [i, f = "0"] = (neg ? s.slice(1) : s).split(".");
  const cents = BigInt(i) * 100n + BigInt((f + "00").slice(0, 2));
  return neg ? -cents : cents;
}
function fromCents(c: bigint): string {
  const neg = c < 0n;
  const abs = neg ? -c : c;
  const whole = abs / 100n;
  const rem = (abs % 100n).toString().padStart(2, "0");
  return `${neg ? "-" : ""}${whole}.${rem}`;
}
function addStr(...vals: string[]): string {
  return fromCents(vals.reduce((a, v) => a + toCents(v), 0n));
}
function negStr(s: string): string {
  return isZero(s) ? "0.00" : fromCents(-toCents(s));
}
