/**
 * A small, dependency-free, XSS-safe Markdown renderer. We escape all HTML first,
 * then apply a limited set of block + inline transforms, so user-authored post
 * bodies can never inject markup. Pure + client-safe.
 *
 * Supported: headings (#..######), bold, italic, inline code,
 * links [text](url) (http/https/relative only), bare-URL autolinks,
 * images ![alt](url), tables, unordered (-,*) and ordered (1.) lists,
 * blockquotes (>), fenced code (```), horizontal rules (---), paragraphs,
 * single-newline line breaks, and YouTube embeds (a video URL alone on its
 * own line). The embed iframe src is REBUILT from the validated video id -
 * the author's URL never reaches the markup, so the no-raw-HTML posture holds.
 */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Only allow safe URL schemes (block javascript:, data:, etc.). */
function safeUrl(url: string): string | null {
  const u = url.trim();
  if (/^(https?:\/\/|\/)/i.test(u)) return u;
  if (/^[^:]+$/.test(u)) return u; // relative without scheme
  return null;
}

/** Shared empty set so callers that don't moderate media skip an allocation. */
const NO_REMOVED: ReadonlySet<string> = new Set();

/**
 * Pull-quote attribution marker: a blockquote line of "-- Name, Title". Em/en
 * dashes are accepted alongside "--" (writers paste attributions from the
 * forum, which types the dash form); they appear as escapes because the estate
 * typography rule bans the raw glyphs in source. The lookahead keeps a "---"
 * rule-like line from reading as an attribution of "-".
 */
const QUOTE_ATTRIBUTION = new RegExp("^(?:--|\\u2014|\\u2013)\\s*(?![-\\s])(\\S.*)$");

function inline(text: string, removed: ReadonlySet<string> = NO_REMOVED): string {
  let s = escapeHtml(text);

  // Generated HTML is stashed behind null-byte-delimited placeholders so later
  // transforms (autolink, bold/italic - URLs are full of underscores) can never
  // mangle it. Null bytes can't collide with user text.
  const chunks: string[] = [];
  const stash = (html: string) => {
    chunks.push(html);
    return `\x00${chunks.length - 1}\x00`;
  };

  // Inline code spans first so their contents aren't further formatted.
  s = s.replace(/`([^`]+)`/g, (_m, code) => stash(`<code>${code}</code>`));

  // Images + inline video: ![alt](url). A same-origin .mp4/.webm upload renders as
  // a <video>; anything else an <img>. Media a moderator soft-removed (passed in
  // `removed`) renders as a placeholder so the author's body text stays intact.
  // `alt` + `url` are already HTML-escaped above.
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt, url) => {
    const safe = safeUrl(url);
    if (!safe) return alt;
    if (removed.has(safe)) return stash(`<span class="gf-media-gone">▢ Media removed</span>`);
    if (/\.(mp4|webm)($|\?|#)/i.test(safe))
      return stash(`<video src="${safe}" controls preload="metadata" playsinline></video>`);
    return stash(`<img src="${safe}" alt="${alt}" loading="lazy" />`);
  });
  // Links: [text](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, url) => {
    const safe = safeUrl(url);
    return safe
      ? stash(`<a href="${safe}" rel="nofollow noopener noreferrer"${safe.startsWith("http") ? ' target="_blank"' : ""}>${label}</a>`)
      : label;
  });
  // Bare URLs autolink (writers paste share links as plain text). Trailing
  // sentence punctuation stays outside the link. The text is already escaped,
  // so quotes/brackets can't appear raw inside the match.
  s = s.replace(/https?:\/\/[^\s\x00]+/g, (m) => {
    const trimmed = m.replace(/[.,!?;:]+$/, "");
    const trailer = m.slice(trimmed.length);
    return stash(`<a href="${trimmed}" rel="nofollow noopener noreferrer" target="_blank">${trimmed}</a>`) + trailer;
  });
  // Bold then italic.
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  s = s.replace(/(^|[^_])_([^_]+)_/g, "$1<em>$2</em>");

  // Restore stashed HTML. Looped: a link's label can itself hold a stashed
  // code span. Chunks never reference themselves, so this terminates.
  while (/\x00\d+\x00/.test(s)) {
    s = s.replace(/\x00(\d+)\x00/g, (_m, i) => chunks[Number(i)] ?? "");
  }
  return s;
}

/** Parse a YouTube watch/share/shorts/live URL to a video id + start offset. */
function parseYouTube(raw: string): { id: string; start: number } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  let id: string | null = null;
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else id = /^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})$/.exec(u.pathname)?.[1] ?? null;
  } else if (host === "youtu.be") {
    id = /^\/([A-Za-z0-9_-]{11})$/.exec(u.pathname)?.[1] ?? null;
  }
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  return { id, start: parseStartParam(u.searchParams.get("t") ?? u.searchParams.get("start")) };
}

/** "90", "90s", or "1h2m3s" -> seconds (0 when absent/unparsable). */
function parseStartParam(t: string | null): number {
  if (!t) return 0;
  if (/^\d+s?$/.test(t)) return parseInt(t, 10);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  if (!m || (!m[1] && !m[2] && !m[3])) return 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** A video URL alone on its own line embeds the player instead of a dead link.
 *  The src is BUILT from the validated id - the author's URL is discarded. */
function youTubeEmbed(line: string): string | null {
  const trimmed = line.trim();
  if (!/^https?:\/\/\S+$/.test(trimmed)) return null;
  const yt = parseYouTube(trimmed);
  if (!yt) return null;
  const src = `https://www.youtube-nocookie.com/embed/${yt.id}${yt.start > 0 ? `?start=${yt.start}` : ""}`;
  return `<div class="gf-embed"><iframe src="${src}" title="YouTube video" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>`;
}

/**
 * Render Markdown to a safe HTML string. `opts.removed` is a set of same-origin
 * upload URLs a moderator has removed; inline references to them render as a
 * placeholder instead of the image/video (see src/lib/post-media.ts).
 */
export function renderMarkdown(md: string, opts?: { removed?: ReadonlySet<string> }): string {
  const removed = opts?.removed ?? NO_REMOVED;
  // The author's teaser-cut marker is an instruction, not content (raw HTML is
  // escaped by this renderer, so it would otherwise show literally).
  const lines = (md ?? "").replace(/\r\n/g, "\n").replace(/<!--\s*more\s*-->/gi, "").split("\n");
  const out: string[] = [];
  let i = 0;
  let listType: "ul" | "ol" | null = null;

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block.
    if (/^```/.test(line.trim())) {
      closeList();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        buf.push(escapeHtml(lines[i]));
        i++;
      }
      i++; // skip closing fence
      out.push(`<pre><code>${buf.join("\n")}</code></pre>`);
      continue;
    }

    // Blank line.
    if (line.trim() === "") {
      closeList();
      i++;
      continue;
    }

    // Horizontal rule.
    if (/^(---|\*\*\*|___)\s*$/.test(line.trim())) {
      closeList();
      out.push("<hr />");
      i++;
      continue;
    }

    // Heading.
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      closeList();
      const level = h[1].length;
      out.push(`<h${level}>${inline(h[2], removed)}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote. When the FINAL quoted line is an attribution ("-- Name, Title"),
    // the whole block renders as an attributed pull quote: figure + caption, with
    // the speaker's Minecraft head when the attribution starts with a bare
    // username (mc-heads.net resolves names as well as UUIDs).
    if (/^>\s?/.test(line)) {
      closeList();
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      const att = buf.length >= 2 ? QUOTE_ATTRIBUTION.exec(buf[buf.length - 1]) : null;
      if (att) {
        const attribution = att[1].trim();
        // The username charset is URL-safe by construction, so the validated
        // match can be placed in the src directly (same posture as the YouTube
        // embed: markup is built from validated input, never the author's text).
        const name = /^([A-Za-z0-9_]{2,16})\s*(?:,|$)/.exec(attribution)?.[1];
        const head = name
          ? `<img class="gf-quote-head" src="https://mc-heads.net/avatar/${name}/64" alt="" loading="lazy" width="40" height="40" />`
          : "";
        out.push(
          `<figure class="gf-quote">${head}<blockquote>${buf
            .slice(0, -1)
            .map((l) => inline(l, removed))
            .join("<br />\n")}</blockquote><figcaption>${inline(attribution, removed)}</figcaption></figure>`,
        );
        continue;
      }
      out.push(`<blockquote>${buf.map((l) => inline(l, removed)).join("<br />\n")}</blockquote>`);
      continue;
    }

    // YouTube embed: a video URL alone on its own line (the share-button
    // paste) becomes the player instead of dead text.
    const embed = youTubeEmbed(line);
    if (embed) {
      closeList();
      out.push(embed);
      i++;
      continue;
    }

    // Table: a header row of |cells| followed by a |---|---| divider. The one
    // renderer addition the venue's content actually reaches for (election
    // results, court dockets, budgets).
    if (/^\s*\|.+\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      closeList();
      const splitRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = splitRow(line);
      i += 2; // header + divider
      const bodyRows: string[][] = [];
      while (i < lines.length && /^\s*\|.+\|\s*$/.test(lines[i])) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map((c) => `<th>${inline(c, removed)}</th>`).join("")}</tr></thead>`;
      const tbody =
        bodyRows.length > 0
          ? `<tbody>${bodyRows
              .map((r) => `<tr>${headers.map((_, ci) => `<td>${inline(r[ci] ?? "", removed)}</td>`).join("")}</tr>`)
              .join("")}</tbody>`
          : "";
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Unordered list item.
    if (/^\s*[-*]\s+/.test(line)) {
      if (listType !== "ul") {
        closeList();
        out.push("<ul>");
        listType = "ul";
      }
      out.push(`<li>${inline(line.replace(/^\s*[-*]\s+/, ""), removed)}</li>`);
      i++;
      continue;
    }
    // Ordered list item.
    if (/^\s*\d+\.\s+/.test(line)) {
      if (listType !== "ol") {
        closeList();
        out.push("<ol>");
        listType = "ol";
      }
      out.push(`<li>${inline(line.replace(/^\s*\d+\.\s+/, ""), removed)}</li>`);
      i++;
      continue;
    }

    // Paragraph (gather consecutive non-blank, non-special lines). Single newlines
    // within the paragraph become <br> so the writer's line breaks are preserved;
    // a blank line starts a new paragraph.
    closeList();
    const buf: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,6}\s|>\s?|\s*[-*]\s+|\s*\d+\.\s+|```|(---|\*\*\*|___)\s*$|\s*\|.+\|\s*$)/.test(lines[i]) &&
      // A lone YouTube line inside a paragraph still embeds (writers put the
      // link directly under their intro sentence).
      youTubeEmbed(lines[i]) === null
    ) {
      buf.push(lines[i]);
      i++;
    }
    out.push(`<p>${buf.map((l) => inline(l, removed)).join("<br />\n")}</p>`);
  }

  closeList();
  return out.join("\n");
}

/**
 * Build a short, BOUNDED free preview of a Markdown body for the paywall teaser.
 *
 * The cap is a CHARACTER BUDGET, not a paragraph count. The old block-count
 * version returned the ENTIRE body whenever it had <= 3 blank-line blocks, so any
 * paid post written as one block (or with only a few paragraphs) leaked in full
 * behind the paywall, and with `truncated:false` it didn't even get a fade. We
 * now show at most `maxChars`, and never more than ~35% of the body, trimmed back
 * to a clean paragraph / sentence / word boundary.
 *
 * Returns the preview Markdown and `truncated` (true whenever any content was
 * withheld) so the paywall always shows its fade + CTA.
 */
export function previewMarkdown(md: string, maxChars = 400): { preview: string; truncated: boolean } {
  const src = (md ?? "").replace(/\r\n/g, "\n").trim();
  if (!src) return { preview: "", truncated: false };

  // An explicit <!--more--> marker lets the author pick exactly where the
  // teaser cuts, instead of the machine's character-count guess.
  const marker = src.search(/<!--\s*more\s*-->/i);
  if (marker > 0) {
    return { preview: src.slice(0, marker).trim(), truncated: true };
  }

  const budget = Math.min(maxChars, Math.ceil(src.length * 0.35));
  let preview = cutAtBoundary(src, budget);

  // Never leave a fenced code block open - it would render the rest as code.
  if ((preview.match(/```/g) ?? []).length % 2 === 1) {
    preview = preview.slice(0, preview.lastIndexOf("```")).trim();
  }

  return { preview, truncated: preview.length < src.length };
}

/**
 * Cut `s` down to at most `n` characters, trimming back to the nearest clean
 * boundary so a teaser never ends mid-word: prefer a paragraph break, then a
 * sentence end, then a word boundary (but never back past half the budget, so
 * the teaser doesn't collapse to almost nothing).
 */
function cutAtBoundary(s: string, n: number): string {
  if (s.length <= n) return s;
  const slice = s.slice(0, n);
  const floor = n * 0.5;

  const para = slice.lastIndexOf("\n\n");
  if (para >= floor) return s.slice(0, para).trim();

  let sentence = -1;
  for (const m of slice.matchAll(/[.!?](?=\s|$)/g)) {
    if (m.index !== undefined) sentence = m.index + 1;
  }
  if (sentence >= floor) return s.slice(0, sentence).trim();

  const word = slice.lastIndexOf(" ");
  if (word >= floor) return s.slice(0, word).trim();

  return slice.trim();
}
