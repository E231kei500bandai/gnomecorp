import { clsx } from "clsx";
import { renderMarkdown } from "@/lib/markdown";

/**
 * Renders a Markdown body (campaign story, update) as formatted HTML. The input
 * goes through renderMarkdown, which HTML-escapes everything before applying its
 * limited transforms, so the output is safe for dangerouslySetInnerHTML - never
 * pass raw HTML here. `compact` tightens the type scale for smaller bodies like
 * campaign updates.
 */
export function MarkdownBody({
  markdown,
  compact = false,
  className,
}: {
  markdown: string;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={clsx("prose", compact && "prose-compact", className)}
      dangerouslySetInnerHTML={{ __html: renderMarkdown(markdown) }}
    />
  );
}
