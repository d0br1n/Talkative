// Tiny table-driven validator shared by the link and phone codecs.
// A field spec maps a field name to its kind; a trailing "?" on the name marks it optional.
// `string?` is a string or null; `string[]` a list of strings; `{ each }` a list of objects of that spec.
export type Kind = "string" | "number" | "boolean" | "string?" | "string[]" | readonly string[] | { each: FieldSpec };
export interface FieldSpec { [field: string]: Kind }

function matches(value: unknown, kind: Kind): boolean {
  if (kind === "string?") return value === null || typeof value === "string";
  if (kind === "string[]") return Array.isArray(value) && value.every((v) => typeof v === "string");
  if (typeof kind === "string") return typeof value === kind;
  if ("each" in kind) return Array.isArray(value) && value.every((v) => badField(v, kind.each) === null);
  return typeof value === "string" && kind.includes(value);
}

/** What is wrong with an object against its spec, or null. */
export function badField(obj: unknown, spec: FieldSpec): string | null {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return "not an object";
  const rec = obj as Record<string, unknown>;
  for (const [key, kind] of Object.entries(spec)) {
    const optional = key.endsWith("?");
    const name = optional ? key.slice(0, -1) : key;
    const value = rec[name];
    if (value === undefined) {
      if (!optional) return `missing field ${name}`;
    } else if (!matches(value, kind)) return `bad field ${name}`;
  }
  return null;
}

/** Parse JSON and check it against the per-`t` spec table. Returns the object or throws via `fail`. */
export function parseMessage<T>(
  raw: string,
  table: Record<string, FieldSpec>,
  fail: (msg: string) => never,
): T {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return fail("malformed JSON");
  }
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return fail("message is not an object");
  const rec = obj as Record<string, unknown>;
  const spec = typeof rec.t === "string" && Object.hasOwn(table, rec.t) ? table[rec.t] : undefined;
  if (!spec) return fail(`unknown message type: ${String(rec.t)}`);
  const bad = badField(rec, spec);
  if (bad) return fail(`${rec.t}: ${bad}`);
  return rec as T;
}
