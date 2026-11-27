// Redaction before storage (Requirement 23, OPS-09). Secrets first, then email addresses, then phone
// numbers. The replacement tokens hold no digit, "@" or secret text, so a second pass changes nothing.
// Object keys are redacted like values. UUIDs and long hex IDs (task, trace, span and approval IDs) are
// never changed: their digit runs can look like a phone number, and a changed ID is a broken one.

const SECRET_NAME = /(_KEY|_KEYS|_SECRET|_TOKEN|_PASSWORD)$/;
/** Names whose values are lists: `caller:key,caller:key` (OSSUARY_MCP_KEYS) or `name=value,name=value` (OTLP headers). */
const LIST_NAMES = /(_KEYS|_HEADERS)$/;
const SECRET_NAMES = new Set(["DATABASE_URL", "OTEL_EXPORTER_OTLP_HEADERS", "OTEL_EXPORTER_OTLP_TRACES_HEADERS"]);
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// A UUID, or a run of 16 or more hex characters, standing alone (not inside a longer word).
const ID = /(?<![A-Za-z0-9])(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{16,})(?![A-Za-z0-9])/;

// A separator run of up to two characters between digits: space, dot, hyphen or parentheses.
const S = "[ .()\\-]{0,2}";
const digits = (n: number) => Array.from({ length: n }, () => "\\d").join(S);
const PHONES = [
  // Nigerian mobile, local form: 070, 071, 080, 081, 090 or 091, then 8 more digits. "(0803) 123-4567".
  new RegExp(`(?<![\\d+])\\(?0[789][01]${S}${digits(8)}(?!\\d)`, "g"),
  // Nigerian mobile, international form: +234, 234 or +234 (0), then the number without its leading 0.
  new RegExp(`(?<![\\d+])\\+?234${S}(?:\\(0\\)${S})?[789][01]${S}${digits(8)}(?!\\d)`, "g"),
  // Any international number: + then 8 to 15 digits (covers +234 landlines such as +234 1 234 5678).
  new RegExp(`\\+\\d(?:${S}\\d){7,14}(?!\\d)`, "g"),
  // A North American number without +: "(415) 555-2671", "415-555-2671", "1 415.555.2671". The groups must
  // be separated, so a bare 10-digit reference or amount is left alone.
  /(?<![\w+])(?:1[ .-])?(?:\([2-9]\d{2}\) ?|[2-9]\d{2}[ .-])[2-9]\d{2}[ .-]\d{4}(?![\w])/g,
];

export type Redactor = <T>(value: T) => T;

/** The secret parts of a list value: each key of `caller:key,...`, each value of `name=value,...`. */
function listParts(value: string): string[] {
  return value.split(",").flatMap((pair) => {
    const at = pair.search(/[:=]/);
    const part = (at >= 0 ? pair.slice(at + 1) : pair).trim();
    let decoded = part;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      // not URL-encoded
    }
    const bearer = /^Bearer\s+(.+)$/i.exec(decoded)?.[1];
    return [part, decoded, ...(bearer ? [bearer] : [])];
  });
}

/**
 * Secret values from the environment: 8+ characters, from *_KEY, *_KEYS, *_SECRET, *_TOKEN, *_PASSWORD,
 * DATABASE_URL or the OTLP headers. A list (*_KEYS, *_HEADERS) also gives each of its parts.
 */
export function secretValues(env: NodeJS.ProcessEnv): string[] {
  const found = new Set<string>();
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || !(SECRET_NAME.test(name) || SECRET_NAMES.has(name))) continue;
    for (const v of [value, ...(LIST_NAMES.test(name) ? listParts(value) : [])]) if (v.length >= 8) found.add(v);
  }
  return [...found].sort((a, b) => b.length - a.length);
}

function redactPlain(text: string): string {
  let out = text;
  for (const re of PHONES) out = out.replace(re, "[phone]");
  return out;
}

export function redactText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (out.includes(secret)) out = out.split(secret).join("[secret]");
  out = out.replace(EMAIL, "[email]");
  // Phone numbers are looked for only between IDs: split() with a capturing group keeps the IDs at odd indexes.
  return out
    .split(new RegExp(`(${ID.source})`))
    .map((part, i) => (i % 2 === 1 ? part : redactPlain(part)))
    .join("");
}

/** Build a redactor over the given environment's secret values. */
export function createRedactor(env: NodeJS.ProcessEnv = process.env): Redactor {
  const secrets = secretValues(env);
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return redactText(value, secrets);
    if (Array.isArray(value)) return value.map(walk);
    if (value instanceof Date || value instanceof Uint8Array) return value;
    if (value && typeof value === "object") {
      const used = new Set<string>();
      const entries = Object.entries(value as Record<string, unknown>).map(([k, v]): [string, unknown] => {
        // Two keys that redact alike both stay: the later one gets a counter.
        const key = redactText(k, secrets);
        let name = key;
        for (let n = 2; used.has(name); n++) name = `${key} (${n})`;
        used.add(name);
        return [name, walk(v)];
      });
      return Object.fromEntries(entries);
    }
    return value;
  };
  return <T>(value: T) => walk(value) as T;
}

/** Redact with the current process environment's secrets. */
export function redact<T>(value: T): T {
  return createRedactor(process.env)(value);
}
