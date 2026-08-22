import { describe, it, expect } from "vitest";
import { renderMarkdown, previewMarkdown } from "@/lib/markdown";

describe("renderMarkdown", () => {
  it("turns single newlines into <br> and blank lines into new paragraphs", () => {
    const html = renderMarkdown("First line.\nSecond line.\n\nNew paragraph.");
    expect(html).toContain("First line.<br />");
    expect(html).toContain("Second line.</p>");
    expect(html).toContain("<p>New paragraph.</p>");
  });

  it("does not mangle numbers surrounded by spaces (the old code-span placeholder bug)", () => {
    const html = renderMarkdown("from 1 to 10 apples");
    expect(html).toContain("from 1 to 10 apples");
    expect(html).not.toContain("undefined");
  });

  it("renders inline code without affecting nearby numbers", () => {
    const html = renderMarkdown("use `npm 2` and 3 more");
    expect(html).toContain("<code>npm 2</code>");
    expect(html).toContain("3 more");
  });

  it("escapes raw HTML so user bodies can't inject markup", () => {
    const html = renderMarkdown("<script>alert(1)</script>");
    expect(html).not.toContain("<script>");
  });

  it("still renders bold, headings, and blockquotes", () => {
    expect(renderMarkdown("**bold**")).toContain("<strong>bold</strong>");
    expect(renderMarkdown("# Title")).toContain("<h1>Title</h1>");
    expect(renderMarkdown("> quote")).toContain("<blockquote>quote</blockquote>");
  });
});

describe("renderMarkdown attributed pull quotes", () => {
  const QUOTE = "> We either prosecute people the right way, or we don't do it at all.\n> -- AmityBlamity, Former Acting Attorney General";

  it("renders a blockquote ending in '-- Name, Title' as a figure with a caption", () => {
    const html = renderMarkdown(QUOTE);
    expect(html).toContain('<figure class="gf-quote">');
    expect(html).toContain("<blockquote>We either prosecute people the right way, or we don't do it at all.</blockquote>".replace(/'/g, "&#39;"));
    expect(html).toContain("<figcaption>AmityBlamity, Former Acting Attorney General</figcaption>");
  });

  it("shows the speaker's head when the attribution starts with a bare player name", () => {
    const html = renderMarkdown(QUOTE);
    expect(html).toContain('src="https://mc-heads.net/avatar/AmityBlamity/64"');
    expect(html).toContain('class="gf-quote-head"');
  });

  it("skips the head for non-username attributions", () => {
    const html = renderMarkdown("> A statement.\n> -- The Department of Justice");
    expect(html).toContain('<figure class="gf-quote">');
    expect(html).toContain("<figcaption>The Department of Justice</figcaption>");
    expect(html).not.toContain("mc-heads.net");
  });

  it("accepts a pasted em/en dash as the attribution marker", () => {
    // Raw glyphs are banned in source (estate typography rule), hence the codepoints.
    for (const dash of [String.fromCharCode(0x2014), String.fromCharCode(0x2013)]) {
      const html = renderMarkdown(`> A quote.\n> ${dash} AmityBlamity, Judge`);
      expect(html).toContain('<figure class="gf-quote">');
      expect(html).toContain("<figcaption>AmityBlamity, Judge</figcaption>");
    }
  });

  it("keeps a plain blockquote (no attribution line) as a plain blockquote", () => {
    const html = renderMarkdown("> just a quote\n> with two lines");
    expect(html).not.toContain("gf-quote");
    expect(html).toContain("<blockquote>just a quote<br />");
  });

  it("does not treat a lone attribution line as a pull quote", () => {
    const html = renderMarkdown("> -- AmityBlamity, Judge");
    expect(html).not.toContain("gf-quote");
    expect(html).toContain("<blockquote>");
  });

  it("does not read a '---' line inside a quote as an attribution", () => {
    const html = renderMarkdown("> a quote\n> ---");
    expect(html).not.toContain("gf-quote");
  });

  it("joins multi-line quotes and keeps inline formatting", () => {
    const html = renderMarkdown("> First line with **bold**.\n> Second line.\n> -- AmityBlamity, Judge");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("First line with <strong>bold</strong>.<br />");
  });

  it("escapes HTML in the attribution and never builds the head from unvalidated text", () => {
    const html = renderMarkdown('> quote\n> -- <img onerror=x>, "Boss"');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("mc-heads.net");
    expect(html).toContain("&lt;img onerror=x&gt;");
  });
});

describe("renderMarkdown inline media", () => {
  it("renders an inline image with lazy loading", () => {
    const html = renderMarkdown("![a cat](/uploads/abc123.png)");
    expect(html).toContain('<img src="/uploads/abc123.png" alt="a cat" loading="lazy" />');
  });

  it("renders a same-origin .mp4/.webm upload as a <video>, not an <img>", () => {
    for (const ext of ["mp4", "webm"]) {
      const html = renderMarkdown(`![](/uploads/clip.${ext})`);
      expect(html).toContain(`<video src="/uploads/clip.${ext}"`);
      expect(html).toContain("controls");
      expect(html).not.toContain("<img");
    }
  });

  it("shows a placeholder for moderator-removed media instead of the file", () => {
    const removed = new Set(["/uploads/bad.png"]);
    const html = renderMarkdown("Look: ![](/uploads/bad.png)", { removed });
    expect(html).toContain("gf-media-gone");
    expect(html).not.toContain("<img");
  });

  it("still renders non-removed media when a removed set is supplied", () => {
    const removed = new Set(["/uploads/bad.png"]);
    const html = renderMarkdown("![](/uploads/good.png)", { removed });
    expect(html).toContain('<img src="/uploads/good.png"');
  });

  it("blocks unsafe image URLs (javascript:) and falls back to the alt text", () => {
    const html = renderMarkdown("![oops](javascript:alert(1))");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<img");
    expect(html).toContain("oops");
  });
});

describe("renderMarkdown YouTube embeds + autolinks", () => {
  const ID = "dQw4w9WgXcQ";

  it("embeds a watch URL standing on its own line", () => {
    const html = renderMarkdown(`Check this out.\nhttps://www.youtube.com/watch?v=${ID}\nGreat stuff.`);
    expect(html).toContain(`src="https://www.youtube-nocookie.com/embed/${ID}"`);
    expect(html).toContain('class="gf-embed"');
    expect(html).toContain("allowfullscreen");
    expect(html).toContain("Check this out.");
    expect(html).toContain("Great stuff.");
  });

  it("embeds youtu.be, shorts, and live URLs", () => {
    for (const url of [`https://youtu.be/${ID}`, `https://youtube.com/shorts/${ID}`, `https://www.youtube.com/live/${ID}`]) {
      expect(renderMarkdown(url)).toContain(`/embed/${ID}`);
    }
  });

  it("carries the start time through (plain seconds and 1h2m3s forms)", () => {
    expect(renderMarkdown(`https://youtu.be/${ID}?t=90`)).toContain(`/embed/${ID}?start=90`);
    expect(renderMarkdown(`https://www.youtube.com/watch?v=${ID}&t=1m30s`)).toContain(`/embed/${ID}?start=90`);
  });

  it("the iframe src is built from the id, never the author's URL", () => {
    const html = renderMarkdown(`https://www.youtube.com/watch?v=${ID}&evil="><script>x</script>`);
    expect(html).toContain(`src="https://www.youtube-nocookie.com/embed/${ID}"`);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("evil");
  });

  it("does not embed a YouTube link inside a sentence (autolinks it instead)", () => {
    const html = renderMarkdown(`Watch https://youtu.be/${ID} tonight.`);
    expect(html).not.toContain("gf-embed");
    expect(html).toContain(`<a href="https://youtu.be/${ID}"`);
    expect(html).toContain("tonight.");
  });

  it("rejects malformed video ids (wrong length stays a plain link)", () => {
    const html = renderMarkdown("https://youtu.be/short");
    expect(html).not.toContain("gf-embed");
    expect(html).toContain('<a href="https://youtu.be/short"');
  });

  it("does not embed lookalike hosts", () => {
    const html = renderMarkdown(`https://evilyoutube.com/watch?v=${ID}`);
    expect(html).not.toContain("gf-embed");
  });

  it("autolinks bare non-YouTube URLs without breaking on underscores or trailing punctuation", () => {
    const html = renderMarkdown("See https://example.com/some_long_path?a=1&b=2, okay?");
    expect(html).toContain('<a href="https://example.com/some_long_path?a=1&amp;b=2"');
    expect(html).not.toContain("<em>"); // underscores inside the URL must not italicize
    expect(html).toContain("</a>, okay?"); // the comma stays outside the link
  });

  it("does not autolink URLs already inside markdown links", () => {
    const html = renderMarkdown("[label](https://example.com/page)");
    const matches = html.match(/<a /g) ?? [];
    expect(matches.length).toBe(1);
    expect(html).toContain(">label</a>");
  });
});

describe("previewMarkdown (paywall teaser)", () => {
  // A long body written as ONE block (no blank lines) - the exact case that used
  // to leak in full behind the paywall.
  const oneBlock = Array.from({ length: 30 }, (_, i) => `This is sentence number ${i} with some filler words.`).join(" ");

  it("never returns the whole body, even for a single-block post", () => {
    const { preview, truncated } = previewMarkdown(oneBlock);
    expect(truncated).toBe(true);
    expect(preview).not.toBe(oneBlock);
    expect(preview.length).toBeLessThan(oneBlock.length);
    expect(oneBlock.startsWith(preview)).toBe(true); // a real prefix, never reformatted-but-complete
  });

  it("caps a long body to a small taste, not ~90% of it", () => {
    const { preview } = previewMarkdown(oneBlock);
    expect(preview.length).toBeLessThanOrEqual(400);
    expect(preview.length / oneBlock.length).toBeLessThan(0.4);
  });

  it("caps multi-paragraph bodies too (old code showed the first 3 paragraphs)", () => {
    const body = Array.from({ length: 8 }, (_, i) => `Paragraph ${i}. It has two sentences with enough words to matter.`).join("\n\n");
    const { preview, truncated } = previewMarkdown(body);
    expect(truncated).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(400);
    expect(preview.length).toBeLessThan(body.length);
  });

  it("shows at most ~35% of a short post", () => {
    const short = "First sentence here. Second sentence here. Third sentence here. Fourth sentence here. Fifth sentence here. Sixth one too.";
    const { preview, truncated } = previewMarkdown(short);
    expect(truncated).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(Math.ceil(short.length * 0.35) + 2);
  });

  it("ends on a clean boundary, not mid-word", () => {
    const { preview } = previewMarkdown(oneBlock);
    const nextChar = oneBlock.charAt(preview.length);
    expect(nextChar === "" || /\s/.test(nextChar) || /[.!?]$/.test(preview)).toBe(true);
  });

  it("returns nothing for an empty body", () => {
    expect(previewMarkdown("")).toEqual({ preview: "", truncated: false });
  });
});
