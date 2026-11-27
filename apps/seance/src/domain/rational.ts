// Exact arithmetic for marking and for the bank's numeric check: fractions with BigInt parts, never floating point.
// Pure: no I/O. Used by marking.ts and the bank pipeline (HAR-06: arithmetic is code).
export interface Rat {
  n: bigint;
  d: bigint;
}

const gcd = (a: bigint, b: bigint): bigint => {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y) [x, y] = [y, x % y];
  return x;
};

export function rat(n: bigint, d: bigint = 1n): Rat {
  if (d === 0n) throw new RangeError("division by zero");
  const g = gcd(n, d) || 1n;
  const s = d < 0n ? -1n : 1n;
  return { n: (s * n) / g, d: (s * d) / g };
}
export const add = (a: Rat, b: Rat) => rat(a.n * b.d + b.n * a.d, a.d * b.d);
export const sub = (a: Rat, b: Rat) => rat(a.n * b.d - b.n * a.d, a.d * b.d);
export const mul = (a: Rat, b: Rat) => rat(a.n * b.n, a.d * b.d);
export const div = (a: Rat, b: Rat) => rat(a.n * b.d, a.d * b.n);
export const neg = (a: Rat) => rat(-a.n, a.d);
export const abs = (a: Rat) => (a.n < 0n ? neg(a) : a);
export const cmp = (a: Rat, b: Rat) => {
  const l = a.n * b.d;
  const r = b.n * a.d;
  return l < r ? -1 : l > r ? 1 : 0;
};
export const eq = (a: Rat, b: Rat) => cmp(a, b) === 0;
export function pow(a: Rat, e: number): Rat {
  if (!Number.isInteger(e) || Math.abs(e) > 64) throw new RangeError("exponent out of range");
  let r = rat(1n);
  for (let i = 0; i < Math.abs(e); i++) r = mul(r, a);
  return e < 0 ? div(rat(1n), r) : r;
}

const decimal = (sign: string, whole: string, frac: string, exp: number): Rat => {
  const digits = BigInt((whole || "0") + frac);
  let r = rat(sign === "-" ? -digits : digits, 10n ** BigInt(frac.length));
  if (exp) r = exp > 0 ? mul(r, rat(10n ** BigInt(exp))) : div(r, rat(10n ** BigInt(-exp)));
  return r;
};

/** "3/4", "-1.25", "1 1/2", "1,000", "2.5e3" and "2.5 x 10^3" as an exact fraction; undefined if it is not a number. */
export function parseRational(text: string): Rat | undefined {
  let t = text.trim().replace(/[−–]/g, "-").replace(/(?<=\d),(?=\d{3}\b)/g, "");
  t = t.replace(/[.,]+$/, "");
  let m: RegExpExecArray | null;
  try {
    if ((m = /^([+-]?)(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(t))) {
      const whole = rat(BigInt(m[2]!));
      const part = rat(BigInt(m[3]!), BigInt(m[4]!));
      const v = add(whole, part);
      return m[1] === "-" ? neg(v) : v;
    }
    if ((m = /^([+-]?)(\d+)\s*\/\s*(\d+)$/.exec(t))) return rat(m[1] === "-" ? -BigInt(m[2]!) : BigInt(m[2]!), BigInt(m[3]!));
    if ((m = /^([+-]?)(\d*)(?:\.(\d+))?\s*(?:[xX×*]\s*10\s*\^?\s*([+-]?\d{1,2}))$/.exec(t)) && (m[2] || m[3])) return decimal(m[1]!, m[2]!, m[3] ?? "", Number(m[4]));
    if ((m = /^([+-]?)(\d*)(?:\.(\d+))?(?:[eE]([+-]?\d{1,2}))?$/.exec(t)) && (m[2] || m[3])) return decimal(m[1]!, m[2]!, m[3] ?? "", m[4] ? Number(m[4]) : 0);
  } catch {
    return undefined;
  }
  return undefined;
}

/** `a/b` as a decimal string, for display only (never for a decision). */
export function show(a: Rat, places = 6): string {
  const neg = a.n < 0n;
  const n = neg ? -a.n : a.n;
  const scale = 10n ** BigInt(places);
  const q = (n * scale * 2n + a.d) / (a.d * 2n);
  const whole = q / scale;
  const frac = (q % scale).toString().padStart(places, "0").replace(/0+$/, "");
  return `${neg && q !== 0n ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** Evaluate `+ - * / ^` and brackets over decimals and fractions, exactly. Undefined for anything else or a division by zero. */
export function evalExpression(expr: string): Rat | undefined {
  if (expr.length > 200) return undefined;
  const src = expr.replace(/\s+/g, "").replace(/[×]/g, "*").replace(/[÷]/g, "/").replace(/[−–]/g, "-");
  let i = 0;
  const fail = (): never => {
    throw new SyntaxError("bad expression");
  };
  const number = (): Rat => {
    const m = /^\d+(?:\.\d+)?|^\.\d+/.exec(src.slice(i));
    if (!m) return fail();
    i += m[0].length;
    return parseRational(m[0]) ?? fail();
  };
  const atom = (): Rat => {
    if (src[i] === "(") {
      i++;
      const v = sum();
      if (src[i++] !== ")") fail();
      return v;
    }
    if (src[i] === "-") {
      i++;
      return neg(atom());
    }
    if (src[i] === "+") {
      i++;
      return atom();
    }
    return number();
  };
  const power = (): Rat => {
    const base = atom();
    if (src[i] === "^") {
      i++;
      const e = atom();
      if (e.d !== 1n) fail();
      return pow(base, Number(e.n));
    }
    return base;
  };
  const product = (): Rat => {
    let v = power();
    while (src[i] === "*" || src[i] === "/") {
      const op = src[i++];
      const r = power();
      v = op === "*" ? mul(v, r) : div(v, r);
    }
    return v;
  };
  const sum = (): Rat => {
    let v = product();
    while (src[i] === "+" || src[i] === "-") {
      const op = src[i++];
      const r = product();
      v = op === "+" ? add(v, r) : sub(v, r);
    }
    return v;
  };
  try {
    const v = sum();
    return i === src.length ? v : undefined;
  } catch {
    return undefined;
  }
}
