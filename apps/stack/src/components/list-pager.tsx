import Link from "next/link";

/**
 * Newer/Older pagination links for +1-row paginated lists (the hasMore pattern):
 * page 1 shows no "Newer", the last page shows no "Older".
 */
export function ListPager({
  page,
  hasMore,
  hrefFor,
  newerLabel = "← Newer",
  olderLabel = "Older →",
}: {
  page: number;
  hasMore: boolean;
  hrefFor: (page: number) => string;
  newerLabel?: string;
  olderLabel?: string;
}) {
  if (page <= 1 && !hasMore) return null;
  return (
    <div className="flex items-center justify-between text-sm mt-4">
      {page > 1 ? (
        <Link href={hrefFor(page - 1)} className="gf-link">
          {newerLabel}
        </Link>
      ) : (
        <span />
      )}
      {hasMore && (
        <Link href={hrefFor(page + 1)} className="gf-link">
          {olderLabel}
        </Link>
      )}
    </div>
  );
}
