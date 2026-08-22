"use client";

/** A <select> that submits its enclosing form on change (server-rendered filters). */
export function AutoSubmitSelect({
  name,
  defaultValue,
  options,
  className,
  disabled,
  "aria-label": ariaLabel,
}: {
  name: string;
  defaultValue: string;
  options: { value: string; label: string }[];
  className?: string;
  /** For a filter that is provably empty against the current selection, so the
   *  combination cannot be reached rather than returning zero rows. */
  disabled?: boolean;
  "aria-label"?: string;
}) {
  return (
    <select
      name={name}
      defaultValue={defaultValue}
      aria-label={ariaLabel}
      disabled={disabled}
      onChange={(e) => e.currentTarget.form?.requestSubmit()}
      className={className ?? "adm-select"}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
