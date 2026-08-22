"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { createCampaignAction, updateCampaignAction, type CampaignFormState } from "@/lib/actions/ads";
import { countAnimatedFrames, isAnimatedImage, validateImageForSize } from "@/lib/ads/creative";
import { MAX_ANIMATED_FRAMES, MAX_ANIMATED_INPUT_BYTES } from "@/lib/ads/constants";
import { CROP_POSITIONS, cropCss, DEFAULT_CROP_POSITION, type CropPosition } from "@/lib/ads/crop";
import { Money } from "@/components/ui";
import { BannerEditor } from "./banner-editor";

/**
 * Banner campaign builder (Danbo model). You advertise on ONE site: pick standard
 * placements (desktop 728x90 / mobile 300x250, header/footer), upload a banner for
 * each size you run, set a landing URL, budget, bid, and optional targeting. There is
 * no headline/body/CTA; the banner is the ad. The preview shows the banners at real
 * size. In edit mode, settings save immediately; new banners re-enter review.
 */

export interface ZoneUnit {
  id: string;
  name: string;
  width: number;
  height: number;
}
export interface CampaignInitial {
  campaignId: string;
  status: string;
  name: string;
  landingUrl: string;
  zones: string[];
  countries: string[];
  daypart: boolean;
  dpStart: number;
  dpEnd: number;
  freqCap: number;
  maxBid: string;
  totalBudget: string;
  dailyBudget: string;
  startDate: string; // "YYYY-MM-DD" or "" (runs immediately)
  endDate: string; // "YYYY-MM-DD" or "" (runs until the budget is spent)
  banners: Record<string, string>; // sizeKey -> creativeId (existing image)
}

/** Per-zone competitive snapshot (aggregated; see lib/ads/landscape.ts). */
export interface BidLandscapeData {
  byZone: Record<string, { topBid: string | null; competitors: number; recentClearing: string | null }>;
}

const inputCls = "gf-input";

export function CampaignBuilder({
  publisher,
  units,
  minPrice,
  available,
  initial,
  landscape,
}: {
  publisher: { slug: string; name: string };
  units: ZoneUnit[];
  minPrice: string;
  available: string; // account credit free to commit (excludes this campaign when editing)
  initial?: CampaignInitial;
  landscape?: BidLandscapeData;
}) {
  const editing = !!initial;
  const floor = parseFloat(minPrice) || 0.02;
  const availNum = parseFloat(available);
  const [state, formAction, pending] = useActionState<CampaignFormState, FormData>(
    editing ? updateCampaignAction : createCampaignAction,
    {},
  );

  const [name, setName] = useState(initial?.name ?? "");
  const [landing, setLanding] = useState(initial?.landingUrl ?? "");
  const [maxBid, setMaxBid] = useState(initial?.maxBid ?? "");
  const [totalBudget, setTotalBudget] = useState(initial?.totalBudget ?? "");
  const [dailyBudget, setDailyBudget] = useState(initial?.dailyBudget ?? "");
  const [selectedUnits, setSelectedUnits] = useState<string[]>(initial?.zones ?? units.map((u) => u.id));
  const [daypart, setDaypart] = useState(initial?.daypart ?? false);
  const [dpStart, setDpStart] = useState(initial?.dpStart ?? 18);
  const [dpEnd, setDpEnd] = useState(initial?.dpEnd ?? 1);
  const [freqCap, setFreqCap] = useState(initial?.freqCap ?? 3);
  const [startDate, setStartDate] = useState(initial?.startDate ?? "");
  const [endDate, setEndDate] = useState(initial?.endDate ?? "");
  const [showTargeting, setShowTargeting] = useState(editing);
  const [showErrors, setShowErrors] = useState(false);

  // Banner state per size (728x90, 300x250).
  const [banners, setBanners] = useState<Record<string, { previewUrl: string; name: string } | null>>({});
  const [removed, setRemoved] = useState<Record<string, boolean>>({});

  const bidNum = parseFloat(maxBid);
  const totNum = parseFloat(totalBudget);
  const dayNum = parseFloat(dailyBudget);

  // Distinct sizes required by the selected placements.
  const neededSizes = useMemo(() => {
    const chosen = units.filter((u) => selectedUnits.includes(u.id));
    const seen = new Map<string, { key: string; width: number; height: number }>();
    for (const u of chosen) {
      const key = `${u.width}x${u.height}`;
      if (!seen.has(key)) seen.set(key, { key, width: u.width, height: u.height });
    }
    return [...seen.values()].sort((a, b) => b.width - a.width);
  }, [units, selectedUnits]);

  function bannerShown(key: string): string | null {
    const b = banners[key];
    if (b) return b.previewUrl;
    if (removed[key]) return null;
    const cid = initial?.banners?.[key];
    return cid ? `/api/ads/asset/${cid}` : null;
  }
  function hasBanner(key: string): boolean {
    return !!banners[key] || (!removed[key] && !!initial?.banners?.[key]);
  }

  const clientErrors = useMemo(() => {
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = "Name your campaign.";
    if (selectedUnits.length === 0) e.zones = "Pick at least one placement.";
    if (!landing.trim()) e.landingUrl = "Where should clicks go?";
    else if (!/^https?:\/\/.+/i.test(landing.trim())) e.landingUrl = "Start with http:// or https://";
    if (!maxBid.trim()) e.maxBid = "Set a max bid.";
    else if (!/^\d+(\.\d{1,2})?$/.test(maxBid.trim())) e.maxBid = "Whole cents only.";
    else if (bidNum < floor) e.maxBid = `At least $${floor.toFixed(2)}.`;
    if (!totalBudget.trim()) e.totalBudget = "Set a total budget.";
    else if (bidNum > 0 && totNum < bidNum) e.totalBudget = "At least your max bid.";
    if (dailyBudget.trim() && bidNum > 0 && dayNum < bidNum) e.dailyBudget = "At least your max bid.";
    if (daypart && dpStart === dpEnd) e.daypart = "Start and end differ.";
    if (startDate && endDate && endDate < startDate) e.endAt = "Ends before it starts.";
    for (const s of neededSizes) if (!hasBanner(s.key)) e[`image_${s.key}`] = `Upload a ${s.key} banner.`;
    return e;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, selectedUnits, landing, maxBid, totalBudget, dailyBudget, daypart, dpStart, dpEnd, startDate, endDate, neededSizes, banners, removed, bidNum, totNum, dayNum, floor]);

  const isValid = Object.keys(clientErrors).length === 0;
  const err = (k: string) => (showErrors ? clientErrors[k] : undefined) ?? state.fieldErrors?.[k];
  // Jump to the FIRST failing field (errors are marked with data-field-error), not the
  // page top: on this long form the broken banner slot or budget can be far below the
  // fold. Deferred a tick so the error nodes exist before we look for them.
  const scrollToFirstError = () => {
    if (typeof window === "undefined") return;
    setTimeout(() => {
      const el = document.querySelector("[data-field-error]");
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
      else window.scrollTo({ top: 0, behavior: "smooth" });
    }, 30);
  };
  useEffect(() => {
    if (state.error) scrollToFirstError();
  }, [state]);
  const onSubmitClick = (e: React.MouseEvent) => {
    setShowErrors(true);
    if (!isValid) {
      e.preventDefault();
      scrollToFirstError();
    }
  };
  // The budget is locked out of the balance when submitted for review, so it can't
  // exceed what's available. This only blocks "Submit for review" (a draft commits
  // nothing). Editing gates budget increases server-side, so skip the client block.
  const overBudget = !editing && totNum > 0 && Number.isFinite(availNum) && totNum > availNum;
  const shortBy = overBudget ? ((Math.round(totNum * 100) - Math.round(availNum * 100)) / 100).toFixed(2) : "0.00";
  const onReviewClick = (e: React.MouseEvent) => {
    setShowErrors(true);
    if (!isValid || overBudget) {
      e.preventDefault();
      scrollToFirstError();
    }
  };

  const reach = totNum > 0 && bidNum >= floor ? { low: Math.floor(totNum / bidNum), high: Math.floor(totNum / floor) } : null;

  function toggleUnit(id: string) {
    setSelectedUnits((z) => (z.includes(id) ? z.filter((x) => x !== id) : [...z, id]));
  }
  const hoursFmt = (h: number) => `${String(h).padStart(2, "0")}:00`;

  const desktopUnits = units.filter((u) => u.width === 728);
  const mobileUnits = units.filter((u) => u.width === 300);

  return (
    <form action={formAction} className="grid gap-8 lg:grid-cols-[1fr_360px]">
      <input type="hidden" name="publisher" value={publisher.slug} />
      {editing && <input type="hidden" name="id" value={initial.campaignId} />}
      <input type="hidden" name="zones" value={selectedUnits.join(",")} />
      {daypart && (
        <>
          <input type="hidden" name="daypartStart" value={dpStart} />
          <input type="hidden" name="daypartEnd" value={dpEnd} />
        </>
      )}
      <input type="hidden" name="freqCapDaily" value={freqCap} />
      {startDate && <input type="hidden" name="startAt" value={`${startDate}T00:00:00.000Z`} />}
      {endDate && <input type="hidden" name="endAt" value={`${endDate}T23:59:59.000Z`} />}

      <div className="flex flex-col gap-5">
        {state.error && (
          <p data-field-error className="gf-inset border-[color:var(--gf-danger)] px-3 py-2 text-sm text-[color:var(--gf-danger)]">{state.error}</p>
        )}

        <Section title="Placements" subtitle={`Where your ad runs on ${publisher.name}.`}>
          {err("zones") && <p data-field-error className="text-[11px] text-[color:var(--gf-danger)]">{err("zones")}</p>}
          <UnitGroup label="Desktop (728x90)" units={desktopUnits} selected={selectedUnits} onToggle={toggleUnit} />
          <UnitGroup label="Mobile (300x250)" units={mobileUnits} selected={selectedUnits} onToggle={toggleUnit} />
        </Section>

        {neededSizes.length > 0 && (
          <Section title="Banners" subtitle="One image per size. PNG, JPG, GIF or WEBP. Animated GIFs and WebP stay animated; we scale them to fit the slot.">
            {neededSizes.map((s) => (
              <BannerSlot
                key={s.key}
                sizeKey={s.key}
                width={s.width}
                height={s.height}
                shownUrl={bannerShown(s.key)}
                error={err(`image_${s.key}`)}
                onPick={(previewUrl, fname) => {
                  setBanners((b) => ({ ...b, [s.key]: { previewUrl, name: fname } }));
                  setRemoved((r) => ({ ...r, [s.key]: false }));
                }}
                onRemove={() => {
                  setBanners((b) => ({ ...b, [s.key]: null }));
                  setRemoved((r) => ({ ...r, [s.key]: true }));
                }}
                hasExisting={!!initial?.banners?.[s.key]}
              />
            ))}
          </Section>
        )}

        <Section title="Details">
          <Field label="Campaign name" hint="Just for you, not shown to viewers." error={err("name")}>
            <input name="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className={inputCls} placeholder="Spring mall promo" />
          </Field>
          <Field label="Landing URL" hint="Where clicks go." error={err("landingUrl")}>
            <input name="landingUrl" value={landing} onChange={(e) => setLanding(e.target.value)} className={inputCls} placeholder="https://yourshop.com" />
          </Field>
        </Section>

        <Section
          title="Budget & bidding"
          subtitle="Charged per view. Whole cents only."
          action={
            Number.isFinite(availNum) ? (
              <span className="text-xs text-[color:var(--gf-muted)]">
                Available: <Money amount={availNum} className="text-[color:var(--gf-primary)]" />
              </span>
            ) : null
          }
        >
          <div className="grid grid-cols-3 gap-3">
            <Field label="Max bid / view" hint={`min $${minPrice}`} error={err("maxBid")}>
              <MoneyInput name="maxBid" value={maxBid} onChange={setMaxBid} placeholder={floor.toFixed(2)} />
            </Field>
            <Field label="Total budget" error={err("totalBudget")}>
              <MoneyInput name="totalBudget" value={totalBudget} onChange={setTotalBudget} placeholder="10.00" />
            </Field>
            <Field label="Daily budget" hint="optional" error={err("dailyBudget")}>
              <MoneyInput name="dailyBudget" value={dailyBudget} onChange={setDailyBudget} placeholder="none" />
            </Field>
          </div>
          <BidLandscape landscape={landscape} selectedZones={selectedUnits} bid={bidNum} floor={floor} />
          {showErrors && overBudget && (
            <p data-field-error className="text-xs text-[color:var(--gf-warn)]">
              Your budget is <Money amount={shortBy} /> over the <Money amount={available} /> you have available. Add credit
              or lower it to submit for review. You can still save it as a draft.
            </p>
          )}
          <p className="text-[11px] text-[color:var(--gf-muted)]">
            The full budget is locked out of your balance while the campaign runs, and the unspent part is released when it
            finishes or you close it.
          </p>
          {reach && (
            <p className="text-xs text-[color:var(--gf-muted)]">
              About <span className="font-semibold text-[color:var(--gf-text)]">{reach.low.toLocaleString()}-{reach.high.toLocaleString()}</span> views for this budget, depending on how many others bid.
            </p>
          )}
        </Section>

        <Section title="Schedule" subtitle="Optional. Whole days, UTC.">
          <div className="grid grid-cols-2 gap-3">
            <Field label="First day" hint="starts 00:00 UTC; blank runs immediately">
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className={inputCls}
              />
            </Field>
            <Field label="Last day" hint="ends 23:59 UTC; blank runs until the budget is spent" error={err("endAt")}>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className={inputCls}
              />
            </Field>
          </div>
        </Section>

        <Section
          title="Targeting"
          subtitle="Optional. Defaults to everyone."
          action={
            <button type="button" onClick={() => setShowTargeting((s) => !s)} className="text-xs text-[color:var(--gf-primary)] hover:underline">
              {showTargeting ? "Hide" : "Customize"}
            </button>
          }
        >
          {!showTargeting ? (
            <p className="text-sm text-[color:var(--gf-muted)]">
              {daypart ? `Shown ${hoursFmt(dpStart)} to ${hoursFmt(dpEnd)} local.` : "Shown any time to everyone."}
            </p>
          ) : (
            <div className="flex flex-col gap-5">
              <div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={daypart} onChange={(e) => setDaypart(e.target.checked)} className="accent-[color:var(--gf-primary)]" />
                  Only show during certain hours <span className="text-xs text-[color:var(--gf-muted)]">(local to each viewer)</span>
                </label>
                {daypart && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                    <HourSelect value={dpStart} onChange={setDpStart} />
                    <span className="text-[color:var(--gf-muted)]">to</span>
                    <HourSelect value={dpEnd} onChange={setDpEnd} />
                    <span className="text-xs text-[color:var(--gf-muted)]">shows {hoursFmt(dpStart)} to {hoursFmt(dpEnd)} local{dpStart > dpEnd ? " (overnight)" : ""}</span>
                    {err("daypart") && <span data-field-error className="text-xs text-[color:var(--gf-danger)]">{err("daypart")}</span>}
                  </div>
                )}
              </div>
              <Field label="Frequency cap" hint="Max times one person sees it per day.">
                <input type="number" min={1} max={100} value={freqCap} onChange={(e) => setFreqCap(Number(e.target.value) || 1)} className={`${inputCls} w-24`} />
              </Field>
            </div>
          )}
        </Section>

        <div className="flex flex-wrap items-center gap-3">
          {editing ? (
            <>
              <button onClick={onSubmitClick} disabled={pending} className="gf-btn gf-btn-primary">
                {pending ? "Saving" : "Save changes"}
              </button>
              <span className="text-xs text-[color:var(--gf-muted)]">Settings apply right away. Replacing a banner sends the ad back for review.</span>
            </>
          ) : (
            <>
              <button name="intent" value="review" onClick={onReviewClick} disabled={pending} className="gf-btn gf-btn-primary">
                {pending ? "Submitting" : "Submit for review"}
              </button>
              <button name="intent" value="draft" onClick={onSubmitClick} disabled={pending} className="gf-btn">
                Save as draft
              </button>
              <span className="text-xs text-[color:var(--gf-muted)]">We review every campaign before it runs. No gambling or banking ads.</span>
            </>
          )}
        </div>
      </div>

      <aside className="lg:sticky lg:top-6 flex h-fit flex-col gap-3">
        <div className="gf-label mb-0">Live preview</div>
        {neededSizes.length === 0 ? (
          <p className="text-xs text-[color:var(--gf-muted)]">Pick a placement to preview your banner.</p>
        ) : (
          neededSizes.map((s) => (
            <div key={s.key} className="flex flex-col gap-1">
              <div className="text-[10px] uppercase tracking-wide text-[color:var(--gf-muted)]">{s.key}</div>
              <div className="gf-inset inline-flex items-center justify-center overflow-hidden" style={{ width: Math.min(s.width, 320), height: (Math.min(s.width, 320) / s.width) * s.height }}>
                {bannerShown(s.key) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={bannerShown(s.key)!} alt="" className="h-full w-full object-contain" />
                ) : (
                  <span className="text-[10px] text-[color:var(--gf-muted)]">banner goes here</span>
                )}
              </div>
            </div>
          ))
        )}
        <div className="gf-card p-4 text-sm">
          <SummaryRow k="Site" v={publisher.name} />
          <SummaryRow k="Placements" v={selectedUnits.length ? `${selectedUnits.length} selected` : "none"} />
          <SummaryRow k="Budget" v={totNum > 0 ? <Money amount={totNum} /> : "not set"} />
          <SummaryRow k="Max bid" v={bidNum >= floor ? <><Money amount={bidNum} /> / view</> : "not set"} last />
        </div>
      </aside>
    </form>
  );
}

// ---------- building blocks ----------

function Section({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="gf-card p-5">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-[color:var(--gf-muted)]">{subtitle}</p>}
        </div>
        {action}
      </div>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  );
}

function UnitGroup({ label, units, selected, onToggle }: { label: string; units: ZoneUnit[]; selected: string[]; onToggle: (id: string) => void }) {
  if (units.length === 0) return null;
  return (
    <div>
      <div className="mb-1.5 text-xs font-medium text-[color:var(--gf-muted)]">{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {units.map((u) => {
          const on = selected.includes(u.id);
          return (
            <button
              key={u.id}
              type="button"
              onClick={() => onToggle(u.id)}
              className={
                on
                  ? "rounded-full border border-[color:var(--gf-primary)] bg-[color:var(--gf-primary-soft)] px-2.5 py-1 text-xs text-[color:var(--gf-primary)]"
                  : "rounded-full border border-[color:var(--gf-border)] px-2.5 py-1 text-xs text-[color:var(--gf-muted)] hover:border-[color:var(--gf-muted)]"
              }
            >
              {u.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function BannerSlot({
  sizeKey: key,
  width,
  height,
  shownUrl,
  error,
  onPick,
  onRemove,
  hasExisting,
}: {
  sizeKey: string;
  width: number;
  height: number;
  shownUrl: string | null;
  error?: string;
  onPick: (previewUrl: string, name: string) => void;
  onRemove: () => void;
  hasExisting: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const lastFile = useRef<File | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pickedName, setPickedName] = useState<string | null>(null);
  const [pickedAnimated, setPickedAnimated] = useState(false);
  // True when the accepted file is an off-size animation the SERVER will scale to the
  // slot (keeping it animated); drives the hidden reencode flag + the framing control.
  const [pickedReencode, setPickedReencode] = useState(false);
  // Which part of an off-size animation is kept when it is cover-cropped to the slot.
  const [framePos, setFramePos] = useState<CropPosition>(DEFAULT_CROP_POSITION);
  const [dragActive, setDragActive] = useState(false);
  const [editorSource, setEditorSource] = useState<{ src: File | string; animated: boolean } | null>(null);
  const id = `img-${key}`;
  const MAX_INPUT = 15 * 1024 * 1024; // generous input cap; output is re-encoded under 512 KB

  // Put a File into the form input via DataTransfer so the server action reads it
  // unchanged, and mirror it into the parent's preview/validation via onPick.
  function acceptFile(file: File, opts: { animated?: boolean; reencode?: boolean } = {}) {
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      if (fileRef.current) fileRef.current.files = dt.files;
      lastFile.current = file;
      setPickedName(file.name);
      setPickedAnimated(!!opts.animated);
      setPickedReencode(!!opts.reencode);
      setFramePos(DEFAULT_CROP_POSITION);
      setErr(null);
      onPick(URL.createObjectURL(file), file.name);
    } catch {
      setErr("Your browser could not attach the cropped image. Update your browser and try again.");
    }
  }

  async function ingest(file: File) {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) { setErr("PNG, JPG, GIF or WEBP only."); return; }
    if (file.size > MAX_INPUT) { setErr("Image is too large. Keep it under 15 MB."); return; }
    setErr(null);
    let bytes: Uint8Array<ArrayBuffer> | null = null;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      bytes = null;
    }
    if (!bytes) { setEditorSource({ src: file, animated: false }); return; }

    const animated = isAnimatedImage(bytes);
    // Exactly slot size and within every cap: store verbatim (keeps a GIF/WebP animated).
    if (!("error" in validateImageForSize(bytes, width, height))) {
      acceptFile(file, { animated });
      return;
    }
    // Off-size or over the stored cap, but animated: the server scales it to fill the
    // slot and keeps it animated. Send the original bytes + a reencode flag.
    if (animated) {
      if (file.size > MAX_ANIMATED_INPUT_BYTES) {
        setErr(`This animation is over ${Math.round(MAX_ANIMATED_INPUT_BYTES / (1024 * 1024))} MB. Use a smaller file.`);
        return;
      }
      if (countAnimatedFrames(bytes) > MAX_ANIMATED_FRAMES) {
        setErr(`This animation has too many frames (max ${MAX_ANIMATED_FRAMES}). Shorten the loop, then try again.`);
        return;
      }
      acceptFile(file, { animated: true, reencode: true });
      return;
    }
    // Static and off-size/too big: the crop tool re-encodes it to fit under 512 KB.
    setEditorSource({ src: file, animated: false });
  }

  function onInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = ""; // let the same file be re-picked; acceptFile re-attaches it
    if (f) void ingest(f);
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragActive(false);
    const f = e.dataTransfer.files?.[0];
    if (!f || !/^image\//.test(f.type)) { setErr("Drop a PNG, JPG, GIF or WEBP image."); return; }
    void ingest(f);
  }

  const dropCls = dragActive
    ? "border-[color:var(--gf-primary)] text-[color:var(--gf-primary)]"
    : "border-[color:var(--gf-border)] text-[color:var(--gf-muted)]";

  // Crop-framing preview, drawn at the slot aspect so object-position mirrors the
  // server's cover crop exactly.
  const pvScale = Math.min(150 / width, 120 / height);
  const pvW = Math.max(1, Math.round(width * pvScale));
  const pvH = Math.max(1, Math.round(height * pvScale));

  return (
    <div
      onDragEnter={(e) => { e.preventDefault(); setDragActive(true); }}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDragActive(true); }}
      onDragLeave={(e) => { e.preventDefault(); setDragActive(false); }}
      onDrop={onDrop}
    >
      <FieldLabel label={`${width}x${height} banner`} hint={hasExisting ? "current image kept unless replaced" : "required"} />
      <input ref={fileRef} id={id} type="file" name={`image_${key}`} accept="image/png,image/jpeg,image/gif,image/webp" onChange={onInputChange} className="hidden" />
      {pickedReencode && <input type="hidden" name={`reencode_${key}`} value="1" />}
      {pickedReencode && <input type="hidden" name={`crop_${key}`} value={framePos} />}
      <div className="mt-1.5">
        {shownUrl ? (
          <div className="gf-inset flex items-center gap-3 p-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={shownUrl} alt="" className="h-12 shrink-0 rounded border border-[color:var(--gf-border)] object-contain" style={{ maxWidth: 120 }} />
            <div className="min-w-0 flex-1 truncate text-xs text-[color:var(--gf-text)]">{pickedName ?? "Current image"}</div>
            {!pickedAnimated && (
              <button type="button" onClick={() => setEditorSource({ src: lastFile.current ?? shownUrl, animated: false })} className="text-xs text-[color:var(--gf-primary)] hover:underline">Adjust</button>
            )}
            <label htmlFor={id} className="cursor-pointer text-xs text-[color:var(--gf-primary)] hover:underline">Replace</label>
            <button
              type="button"
              onClick={() => {
                if (fileRef.current) fileRef.current.value = "";
                lastFile.current = null;
                setPickedName(null);
                setPickedAnimated(false);
                setPickedReencode(false);
                onRemove();
              }}
              className="text-xs text-[color:var(--gf-muted)] hover:text-[color:var(--gf-danger)]"
            >
              Remove
            </button>
          </div>
        ) : (
          <label
            htmlFor={id}
            className={`gf-inset flex cursor-pointer flex-col items-center justify-center gap-1 border-dashed ${dropCls} px-3 py-6 text-center text-xs hover:border-[color:var(--gf-primary)] hover:text-[color:var(--gf-primary)]`}
          >
            <span><span aria-hidden>+</span> Upload or drop a {width}x{height} banner</span>
            <span className="text-[10px] text-[color:var(--gf-muted)]">Any image works. You can crop it to fit.</span>
          </label>
        )}
        {(err || error) && <p data-field-error className="mt-1 text-[11px] text-[color:var(--gf-danger)]">{err ?? error}</p>}
        {pickedReencode && shownUrl && (
          <div className="mt-2 flex flex-wrap items-start gap-3">
            <div className="gf-inset overflow-hidden p-0" style={{ width: pvW, height: pvH }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={shownUrl} alt="" className="h-full w-full" style={{ objectFit: "cover", objectPosition: cropCss(framePos) }} />
            </div>
            <div>
              <div className="grid grid-cols-3 gap-0.5" role="group" aria-label="Choose which part of the animation to keep">
                {CROP_POSITIONS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => setFramePos(p.key)}
                    aria-pressed={framePos === p.key}
                    aria-label={p.key}
                    title={p.key}
                    className={`h-5 w-5 rounded border ${framePos === p.key ? "border-[color:var(--gf-primary)] bg-[color:var(--gf-primary-soft)]" : "border-[color:var(--gf-border)] hover:border-[color:var(--gf-muted)]"}`}
                  />
                ))}
              </div>
              <p className="mt-1 text-[10px] text-[color:var(--gf-muted)]">Scaled to fill {width}x{height}, kept animated. Pick which part shows.</p>
            </div>
          </div>
        )}
        {pickedReencode && (
          <p className="mt-1.5 text-[11px] text-[color:var(--gf-muted)]">
            Would rather crop it by hand?{" "}
            <button
              type="button"
              onClick={() => { if (lastFile.current) setEditorSource({ src: lastFile.current, animated: true }); }}
              className="text-[color:var(--gf-primary)] hover:underline"
            >
              Use a still image instead
            </button>
          </p>
        )}
      </div>
      {editorSource && (
        <BannerEditor
          source={editorSource.src}
          isAnimated={editorSource.animated}
          targetW={width}
          targetH={height}
          sizeKey={key}
          onCommit={(file) => { acceptFile(file); setEditorSource(null); }}
          onCancel={() => setEditorSource(null)}
        />
      )}
    </div>
  );
}

function FieldLabel({ label, hint }: { label: string; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between">
      <span className="text-xs font-medium text-[color:var(--gf-text)]">{label}</span>
      {hint && <span className="text-[10px] text-[color:var(--gf-muted)]">{hint}</span>}
    </div>
  );
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-xs font-medium text-[color:var(--gf-text)]">{label}</span>
        <span className="text-[10px] text-[color:var(--gf-muted)]">{error ? "" : hint ?? ""}</span>
      </div>
      {children}
      {error && <p data-field-error className="mt-1 text-[11px] text-[color:var(--gf-danger)]">{error}</p>}
    </label>
  );
}

function MoneyInput({ name, value, onChange, placeholder }: { name: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[color:var(--gf-muted)]">$</span>
      <input
        name={name}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        inputMode="decimal"
        placeholder={placeholder}
        className={inputCls}
        style={{ paddingLeft: "1.75rem" }}
      />
    </div>
  );
}

function HourSelect({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(Number(e.target.value))} className="gf-input w-auto px-2 py-1 text-sm">
      {Array.from({ length: 24 }, (_, h) => (
        <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>
      ))}
    </select>
  );
}

function SummaryRow({ k, v, last }: { k: string; v: React.ReactNode; last?: boolean }) {
  return (
    <div className={`flex items-center justify-between gap-3 py-1.5 ${last ? "" : "border-b border-[color:var(--gf-border)]"}`}>
      <span className="text-xs text-[color:var(--gf-muted)]">{k}</span>
      <span className="text-right text-xs font-medium text-[color:var(--gf-text)]">{v}</span>
    </div>
  );
}

/**
 * What the auction looks like right now for the selected placements: the top competing
 * bid to beat, the recent clearing price, and whether the entered bid would win. All
 * data is aggregated; no competitor is named.
 */
function BidLandscape({
  landscape,
  selectedZones,
  bid,
  floor,
}: {
  landscape?: BidLandscapeData;
  selectedZones: string[];
  bid: number;
  floor: number;
}) {
  const INCREMENT = 0.01; // BID_INCREMENT: the winner pays the second bid plus this
  const agg = useMemo(() => {
    if (!landscape) return null;
    const zs = selectedZones.map((z) => landscape.byZone[z]).filter(Boolean);
    if (zs.length === 0) return null;
    const tops = zs.map((z) => (z.topBid ? parseFloat(z.topBid) : null)).filter((x): x is number => x !== null);
    const clears = zs.map((z) => (z.recentClearing ? parseFloat(z.recentClearing) : null)).filter((x): x is number => x !== null);
    return {
      topToBeat: tops.length ? Math.max(...tops) : null,
      competitors: zs.reduce((m, z) => Math.max(m, z.competitors), 0),
      clearing: clears.length ? clears.reduce((a, b) => a + b, 0) / clears.length : null,
    };
  }, [landscape, selectedZones]);

  if (!agg || selectedZones.length === 0) return null;
  const { topToBeat, competitors, clearing } = agg;
  const hasBid = Number.isFinite(bid) && bid >= floor;
  const wins = topToBeat === null || (hasBid && bid > topToBeat);

  return (
    <div className="gf-inset p-3 text-xs">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-medium text-[color:var(--gf-text)]">Bid landscape</span>
        <span className="text-[color:var(--gf-muted)]">{competitors === 0 ? "no competing campaigns" : `${competitors} competing`}</span>
      </div>
      <div className="flex flex-col gap-1 text-[color:var(--gf-muted)]">
        <div className="flex items-center justify-between">
          <span>Top bid to beat</span>
          <span className="font-medium text-[color:var(--gf-text)]">{topToBeat !== null ? <><Money amount={topToBeat} /> / view</> : "none yet"}</span>
        </div>
        {clearing !== null && (
          <div className="flex items-center justify-between">
            <span>Recently clearing</span>
            <span className="font-medium text-[color:var(--gf-text)]">~<Money amount={clearing} /> / view</span>
          </div>
        )}
      </div>
      {hasBid ? (
        wins ? (
          <p className="mt-2 text-[color:var(--gf-primary)]">Your <Money amount={bid} /> bid is above the current top bid, so it would win the auction on your placements.</p>
        ) : (
          <p className="mt-2 text-[color:var(--gf-warn)]">Below the current top bid of <Money amount={topToBeat!} />. Bid <Money amount={topToBeat! + INCREMENT} /> or more to win.</p>
        )
      ) : (
        <p className="mt-2 text-[color:var(--gf-muted)]">
          {topToBeat !== null ? (
            <>Bid above <Money amount={topToBeat} /> to win the auction here.</>
          ) : (
            <>No competition yet, so the <Money amount={floor} /> minimum wins.</>
          )}
        </p>
      )}
    </div>
  );
}
