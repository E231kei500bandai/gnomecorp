import { clsx } from "clsx";

/** A $-prefixed amount input (was cloned wherever a price is set). Uncontrolled. */
export function PriceInput({
  name,
  defaultValue,
  placeholder = "0.00",
  className,
  id,
  required,
}: {
  name: string;
  defaultValue?: string;
  placeholder?: string;
  className?: string;
  id?: string;
  required?: boolean;
}) {
  return (
    <div className={clsx("relative", className)}>
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--gf-muted)]">$</span>
      <input
        id={id}
        name={name}
        inputMode="decimal"
        defaultValue={defaultValue}
        required={required}
        className="gf-input pl-8!"
        placeholder={placeholder}
        autoComplete="off"
      />
    </div>
  );
}
