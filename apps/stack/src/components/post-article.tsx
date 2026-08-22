import { clsx } from "clsx";

/**
 * Renders a post's body. `html` MUST be the output of renderMarkdown() (already
 * HTML-escaped + sanitized in src/lib/markdown.ts), produced in the server
 * component, never raw user input. When `teaser` is set, the body fades out at
 * the bottom to hand off to the paywall.
 */
export function PostArticle({
  html,
  teaser = false,
  className,
}: {
  html: string;
  teaser?: boolean;
  className?: string;
}) {
  return (
    <div className={clsx(teaser && "gf-teaser")}>
      <div className={clsx("prose", className)} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
