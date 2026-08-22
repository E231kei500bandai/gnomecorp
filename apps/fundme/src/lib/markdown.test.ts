import { describe, it, expect } from "vitest";
import { renderMarkdown } from "@/lib/markdown";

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

  it("renders unordered and ordered lists", () => {
    const ul = renderMarkdown("- one\n- two");
    expect(ul).toContain("<ul>");
    expect(ul).toContain("<li>one</li>");
    const ol = renderMarkdown("1. first\n2. second");
    expect(ol).toContain("<ol>");
    expect(ol).toContain("<li>first</li>");
  });

  it("renders a table with a header/divider/body", () => {
    const html = renderMarkdown("| A | B |\n| --- | --- |\n| 1 | 2 |");
    expect(html).toContain("<table>");
    expect(html).toContain("<th>A</th>");
    expect(html).toContain("<td>1</td>");
  });
});

describe("renderMarkdown inline media", () => {
  it("renders an inline image with lazy loading", () => {
    const html = renderMarkdown("![a cat](/uploads/abc123.png)");
    expect(html).toContain('<img src="/uploads/abc123.png" alt="a cat" loading="lazy" referrerpolicy="no-referrer" />');
  });

  it("renders a same-origin .mp4/.webm upload as a <video>, not an <img>", () => {
    for (const ext of ["mp4", "webm"]) {
      const html = renderMarkdown(`![](/uploads/clip.${ext})`);
      expect(html).toContain(`<video src="/uploads/clip.${ext}"`);
      expect(html).toContain("controls");
      expect(html).not.toContain("<img");
    }
  });

  it("blocks unsafe image URLs (javascript:) and falls back to the alt text", () => {
    const html = renderMarkdown("![oops](javascript:alert(1))");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<img");
    expect(html).toContain("oops");
  });
});

describe("renderMarkdown attribute-injection hardening", () => {
  it("does not let a nested image placeholder break out of a link href attribute", () => {
    const html = renderMarkdown("[x](![y](/z.png))");
    // The stashed <img> must never land raw inside href="...".
    expect(html).not.toContain("<img");
    expect(html).not.toContain('href="<');
    expect(html).toContain("x");
  });

  it("does not let a nested video placeholder break out of a link href attribute", () => {
    const html = renderMarkdown("[a](![v](/x.mp4))");
    expect(html).not.toContain("<video");
    expect(html).not.toContain('href="<');
  });

  it("still renders a legitimate image used as a link", () => {
    const html = renderMarkdown("[![alt](/img.png)](/link)");
    expect(html).toContain('<a href="/link"');
    expect(html).toContain('<img src="/img.png"');
  });

  it("rejects protocol-relative //host URLs (links and images)", () => {
    const link = renderMarkdown("[pay here](//evil.com/login)");
    expect(link).not.toContain("//evil.com");
    expect(link).not.toContain("<a ");
    const img = renderMarkdown("![](//evil.com/track.png)");
    expect(img).not.toContain("<img");
  });

  it("still allows same-origin absolute-path links", () => {
    const html = renderMarkdown("[dashboard](/dashboard)");
    expect(html).toContain('<a href="/dashboard"');
  });

  it("strips author-supplied NUL bytes so they can't collide with placeholders", () => {
    // A code span (chunk 0) followed by a literal \x000\x00 must NOT duplicate the chunk.
    const html = renderMarkdown("`real`\x000\x00");
    expect((html.match(/<code>real<\/code>/g) ?? []).length).toBe(1);
    // An out-of-range reference must not erase surrounding text.
    expect(renderMarkdown("hello \x0099\x00 world")).toContain("hello");
    expect(renderMarkdown("hello \x0099\x00 world")).toContain("world");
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
