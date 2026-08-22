/**
 * A small, dependency-free, XSS-safe Markdown renderer. We escape all HTML first,
 * then apply a limited set of block + inline transforms, so user-authored campaign
 * stories and updates can never inject markup. Pure + client-safe (used both on the
 * server for rendering and in the editor's live preview).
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
  // A generated placeholder (\x00N\x00) must never be accepted as a URL: it would
  // let a stashed <img>/<video>/<code> chunk expand INSIDE an href/src attribute
  // and, via its literal quotes, break out of it. Real URLs never contain NUL.
  if (u.includes("\x00")) return null;
  if (/^https?:\/\//i.test(u)) return u;
  // Same-origin absolute path, but reject protocol-relative //host and the /\host
  // variant - browsers resolve both offsite.
  if (u.startsWith("/")) return /^\/[/\\]/.test(u) ? null : u;
  if (/^[^:]+$/.test(u)) return u; // relative without a scheme (no colon)
  return null;
}

function inline(text: string): string {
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
  // a <video>; anything else an <img>. `alt` + `url` are already HTML-escaped above.
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt, url) => {
    const safe = safeUrl(url);
    if (!safe) return alt;
    if (/\.(mp4|webm)($|\?|#)/i.test(safe))
      return stash(`<video src="${safe}" controls preload="metadata" playsinline></video>`);
    // referrerpolicy on <img> keeps an offsite image (external hosts are allowed)
    // from leaking the viewer's page URL to the third-party host.
    return stash(`<img src="${safe}" alt="${alt}" loading="lazy" referrerpolicy="no-referrer" />`);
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
 * Render Markdown to a safe HTML string. All raw HTML in the input is escaped
 * first, so the output is safe to pass to dangerouslySetInnerHTML.
 */
export function renderMarkdown(md: string): string {
  // Strip NUL bytes up front: they're the delimiter of the internal placeholder
  // scheme (see inline()), so author-supplied NUL could otherwise collide with a
  // stashed chunk and duplicate or erase content.
  const lines = (md ?? "").replace(/\x00/g, "").replace(/\r\n/g, "\n").split("\n");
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
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote.
    if (/^>\s?/.test(line)) {
      closeList();
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${buf.map((l) => inline(l)).join("<br />\n")}</blockquote>`);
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

    // Table: a header row of |cells| followed by a |---|---| divider.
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
      const thead = `<thead><tr>${headers.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>`;
      const tbody =
        bodyRows.length > 0
          ? `<tbody>${bodyRows
              .map((r) => `<tr>${headers.map((_, ci) => `<td>${inline(r[ci] ?? "")}</td>`).join("")}</tr>`)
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
      out.push(`<li>${inline(line.replace(/^\s*[-*]\s+/, ""))}</li>`);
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
      out.push(`<li>${inline(line.replace(/^\s*\d+\.\s+/, ""))}</li>`);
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
    out.push(`<p>${buf.map((l) => inline(l)).join("<br />\n")}</p>`);
  }

  closeList();
  return out.join("\n");
}
