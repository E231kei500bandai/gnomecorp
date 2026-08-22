import { renderMarkdown } from "@/lib/markdown";
import { PostArticle } from "@/components/post-article";
import { PollWidget } from "@/components/poll-widget";
import type { PollView } from "@/lib/polls";

/**
 * Renders a readable post body with its polls embedded. The author drops a token
 * line `[[poll:N]]` (1-based, on its own line) where a poll should appear; this
 * splits the body on those token lines, renders the surrounding Markdown into
 * <PostArticle> segments, and slots a <PollWidget> in for each token. Any poll the
 * author never referenced is appended after the body so a poll always shows.
 *
 * Server component: renderMarkdown is server-only (it imports the sanitizer), and
 * the poll views are already gated per-viewer by getPostPolls.
 */

// A line that is EXACTLY a poll token (optionally surrounded by whitespace).
const POLL_TOKEN_LINE = /^\s*\[\[poll:(\d+)\]\]\s*$/;

type Segment = { kind: "text"; text: string } | { kind: "poll"; index: number };

export function PostBody({
  body,
  polls,
  removedMedia,
  authed,
}: {
  body: string;
  polls: PollView[];
  removedMedia: ReadonlySet<string>;
  authed: boolean;
}) {
  const segments = splitBody(body);
  const referenced = new Set<number>();

  const rendered: React.ReactNode[] = [];
  segments.forEach((seg, i) => {
    if (seg.kind === "text") {
      // Skip empty text runs (e.g. between two adjacent tokens) so we don't emit
      // a stray empty article.
      if (seg.text.trim() === "") return;
      rendered.push(
        <PostArticle key={`text-${i}`} html={renderMarkdown(seg.text, { removed: removedMedia })} />,
      );
    } else {
      const poll = polls[seg.index]; // index is already 0-based here
      if (!poll) return; // out-of-range token: ignore it
      referenced.add(seg.index);
      rendered.push(<PollWidget key={`poll-${poll.id}`} poll={poll} authed={authed} />);
    }
  });

  // Append any poll the author didn't place a token for, in order.
  polls.forEach((poll, i) => {
    if (referenced.has(i)) return;
    rendered.push(<PollWidget key={`poll-trailing-${poll.id}`} poll={poll} authed={authed} />);
  });

  return <>{rendered}</>;
}

/**
 * Split the body into text segments and poll references. A `[[poll:N]]` line
 * becomes a poll segment (converted to a 0-based index); every other run of lines
 * is a text segment. Adjacent tokens yield an empty text run between them, which
 * the renderer drops.
 */
function splitBody(body: string): Segment[] {
  const lines = body.split("\n");
  const segments: Segment[] = [];
  let buf: string[] = [];

  const flush = () => {
    if (buf.length > 0) {
      segments.push({ kind: "text", text: buf.join("\n") });
      buf = [];
    }
  };

  for (const line of lines) {
    const m = POLL_TOKEN_LINE.exec(line);
    if (m) {
      flush();
      segments.push({ kind: "poll", index: Number(m[1]) - 1 });
    } else {
      buf.push(line);
    }
  }
  flush();
  return segments;
}
