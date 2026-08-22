"use client";

/** A <select> that submits its enclosing form on change (server-rendered filters). */
export function AutoSubmitSelect({
  name,
  defaultValue,
  options,
  className,
  "aria-label": ariaLabel,
}: {
  name: string;
  defaultValue: string;
  options: { value: string; label: string }[];
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <select
      name={name}
      defaultValue={defaultValue}
      aria-label={ariaLabel}
      onChange={(e) => e.currentTarget.form?.requestSubmit()}
      className={className ?? "mc-input w-auto"}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
