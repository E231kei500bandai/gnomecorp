import Link from "next/link";
import type { Metadata } from "next";
import {
  API_OPERATIONS,
  API_SCHEMAS,
  type SpecOperation,
  type SpecParameter,
  type SpecSchema,
} from "@/lib/api-spec";

export const metadata: Metadata = { title: "Campaign API · GnomeFundMe" };

function resolve(schema: SpecSchema): { schema: SpecSchema; refName: string | null } {
  if (schema.$ref) {
    const name = schema.$ref.split("/").pop()!;
    return { schema: API_SCHEMAS[name] ?? {}, refName: name };
  }
  return { schema, refName: null };
}

function typeLabel(schema: SpecSchema): string {
  const { schema: s, refName } = resolve(schema);
  let label: string;
  if (s.type === "array" && s.items) {
    const inner = resolve(s.items);
    label = `${inner.refName ?? typeLabel(inner.schema)}[]`;
  } else {
    label = refName ?? (s.enum ? s.enum.join(" | ") : (s.type ?? "object"));
  }
  return schema.nullable || s.nullable ? `${label} | null` : label;
}

export default function DevelopersPage() {
  return (
    <div className="max-w-4xl mx-auto px-4 py-10 space-y-8">
      <div>
        <h1 className="text-3xl font-extrabold">Campaign API</h1>
        <p className="text-[var(--gf-muted)] mt-2">
          Keys are issued on the campaign manage page API tab. A key is scoped to its campaign.
        </p>
        <p className="text-sm mt-2">
          <a href="/api/v1/openapi.json" className="gf-link">
            OpenAPI 3.1 spec
          </a>
        </p>
      </div>

      <section className="gf-card p-5 space-y-2">
        <h2 className="font-bold">Conventions</h2>
        <ul className="text-sm space-y-1 list-disc pl-5">
          <li>
            Base URL <code className="gf-inset px-1">https://gnomefundme.org</code>, auth header{" "}
            <code className="gf-inset px-1">Authorization: Bearer &lt;key&gt;</code>, 120 requests per minute per key.
          </li>
          <li>Money values are decimal strings with two places. Timestamps are ISO 8601 UTC.</li>
          <li>
            Errors are <code className="gf-inset px-1">{'{"error": "CODE", "message": "..."}'}</code> with
            SCREAMING_SNAKE codes; the message field is optional.
          </li>
          <li>
            List endpoints paginate by cursor: pass the previous page&apos;s{" "}
            <code className="gf-inset px-1">nextCursor</code> back as <code className="gf-inset px-1">?cursor=</code>{" "}
            until it is null.
          </li>
          <li>
            Responses never contain backer Discord ids. <code className="gf-inset px-1">anonymous</code> marks backers
            and gifts hidden on the public page.
          </li>
        </ul>
        <pre className="gf-inset p-3 text-xs font-mono overflow-x-auto">
          {'curl -H "Authorization: Bearer <key>" "https://gnomefundme.org/api/v1/backer?mc_uuid=<uuid>"'}
        </pre>
      </section>

      {API_OPERATIONS.map((op) => (
        <Operation key={`${op.method} ${op.path}`} op={op} />
      ))}

      <section className="gf-card p-5 space-y-2">
        <h2 className="font-bold">Objects</h2>
        {Object.entries(API_SCHEMAS).map(([name, schema]) => (
          <div key={name} className="pt-2">
            <h3 className="font-semibold text-sm font-mono">{name}</h3>
            <SchemaTable schema={schema} />
          </div>
        ))}
      </section>
    </div>
  );
}

function Operation({ op }: { op: SpecOperation }) {
  return (
    <section className="gf-card p-5 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <span className={`gf-badge ${op.method === "POST" ? "gf-badge-gold" : "gf-badge-primary"}`}>{op.method}</span>
        <code className="font-mono text-sm font-semibold">{op.path}</code>
        <span className="text-sm text-[var(--gf-muted)]">{op.summary}</span>
      </div>
      {op.description && <p className="text-sm text-[var(--gf-muted)]">{op.description}</p>}

      {op.parameters && op.parameters.length > 0 && (
        <div>
          <div className="gf-label">Parameters</div>
          <table className="w-full text-sm mt-1">
            <tbody>
              {op.parameters.map((p: SpecParameter) => (
                <tr key={p.name} className="border-t border-[var(--gf-border)] align-top">
                  <td className="py-1.5 pr-3 font-mono whitespace-nowrap">
                    {p.name}
                    {p.required ? "" : "?"}
                  </td>
                  <td className="py-1.5 pr-3 text-[var(--gf-faint)] whitespace-nowrap">{typeLabel(p.schema)}</td>
                  <td className="py-1.5 text-[var(--gf-muted)]">{p.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {op.requestBody && (
        <div>
          <div className="gf-label">Body</div>
          <SchemaTable schema={op.requestBody.schema} />
          {op.requestBody.example !== undefined && <Example value={op.requestBody.example} />}
        </div>
      )}

      <div>
        <div className="gf-label">Responses</div>
        <div className="space-y-2 mt-1">
          {Object.entries(op.responses).map(([status, r]) => (
            <div key={status} className="text-sm">
              <span className={`font-mono font-semibold ${status === "200" ? "text-[var(--gf-primary-dark)]" : ""}`}>
                {status}
              </span>{" "}
              <span className="text-[var(--gf-muted)]">{r.description}</span>
              {r.schema && (
                <span className="text-[var(--gf-faint)]"> {"->"} <code className="font-mono">{typeLabel(r.schema)}</code></span>
              )}
              {status === "200" && r.example !== undefined && <Example value={r.example} />}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function SchemaTable({ schema }: { schema: SpecSchema }) {
  const { schema: s } = resolve(schema);
  if (!s.properties) return null;
  return (
    <table className="w-full text-sm mt-1">
      <tbody>
        {Object.entries(s.properties).map(([name, prop]) => (
          <tr key={name} className="border-t border-[var(--gf-border)] align-top">
            <td className="py-1.5 pr-3 font-mono whitespace-nowrap">
              {name}
              {s.required?.includes(name) ? "" : "?"}
            </td>
            <td className="py-1.5 pr-3 text-[var(--gf-faint)] whitespace-nowrap">{typeLabel(prop)}</td>
            <td className="py-1.5 text-[var(--gf-muted)]">{prop.description ?? resolve(prop).schema.description ?? ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Example({ value }: { value: unknown }) {
  return (
    <pre className="gf-inset p-3 text-xs font-mono overflow-x-auto mt-1">{JSON.stringify(value, null, 2)}</pre>
  );
}
