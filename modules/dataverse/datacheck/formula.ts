/**
 * A small, safe formula language for expected outputs in data checks, for example
 * `addYears(ex_enddate, 1)` or `if(ex_amount > 100, ex_amount * 0.95, ex_amount)`.
 *
 * Column names (with an optional `relation.column` for a related record), numbers, "text", true,
 * false, + - * /, comparisons (= != < <= > >=), and, or, not, brackets and a fixed list of functions.
 * Parsed by hand into a tree and evaluated over one record: nothing is ever run as code.
 */

/** A value a formula works with. */
export type Value = number | string | boolean | Date | null;

/** A parsed formula. */
export type Node =
  | { k: "lit"; v: Value }
  | { k: "col"; name: string }
  | { k: "un"; op: "-" | "not"; a: Node }
  | { k: "bin"; op: string; a: Node; b: Node }
  | { k: "call"; fn: string; args: Node[] };

/** The functions a formula may use, with how many arguments each takes. */
export const FUNCTIONS: Record<string, [number, number]> = {
  today: [0, 0], adddays: [2, 2], addmonths: [2, 2], addyears: [2, 2], daysbetween: [2, 2],
  if: [3, 3], isblank: [1, 1], round: [1, 2], len: [1, 1], lower: [1, 1], coalesce: [1, 5], min: [2, 5], max: [2, 5]
};

const MAX_LENGTH = 500;

/** Splits a formula into tokens. Throws a readable error for anything it doesn't know. */
function tokens(src: string): string[] {
  const out: string[] = [];
  // One simple sticky pattern per kind of token, tried in order: number, quoted text, name, operator.
  const kinds = [/\d+(?:\.\d+)?/y, /"(?:[^"\\]|\\.)*"/y, /[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?/y, /<=|>=|!=|[-+*/(),=<>]/y];
  let i = 0;
  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i]!)) i++;
    if (i >= src.length) break;
    let token: string | undefined;
    for (const re of kinds) {
      re.lastIndex = i;
      const m = re.exec(src);
      if (m) { token = m[0]; i = re.lastIndex; break; }
    }
    if (token === undefined) throw new Error(`The formula has something it doesn't understand at "${src.slice(i).trim().slice(0, 12)}".`);
    out.push(token);
  }
  return out;
}

/** Parses a formula. Throws a readable error if it isn't valid. Pure. */
export function parseFormula(src: string): Node {
  if (typeof src !== "string" || !src.trim()) throw new Error("The formula is empty.");
  if (src.length > MAX_LENGTH) throw new Error(`A formula can be up to ${MAX_LENGTH} characters.`);
  const t = tokens(src);
  let p = 0;
  const peek = () => t[p];
  const take = (want?: string) => {
    const x = t.at(p);
    const valueFor = () => {
      if (want) return `The formula expects "${want}"${x ? (" before \"" + x + "\"") : " at the end"}.`;
      return "The formula ends too soon.";
    };
    if (x === undefined || (want !== undefined && x.toLowerCase() !== want)) throw new Error(valueFor());
    p++;
    return x;
  };
  const or = (): Node => { let a = and(); while (peek()?.toLowerCase() === "or") { take(); a = { k: "bin", op: "or", a, b: and() }; } return a; };
  const and = (): Node => { let a = not(); while (peek()?.toLowerCase() === "and") { take(); a = { k: "bin", op: "and", a, b: not() }; } return a; };
  const not = (): Node => (peek()?.toLowerCase() === "not" ? (take(), { k: "un", op: "not", a: not() }) : cmp());
  const cmp = (): Node => { const a = sum(); const op = peek(); if (op && ["=", "!=", "<", "<=", ">", ">="].includes(op)) { take(); return { k: "bin", op, a, b: sum() }; } return a; };
  const sum = (): Node => { let a = prod(); while (peek() === "+" || peek() === "-") { const op = take(); a = { k: "bin", op, a, b: prod() }; } return a; };
  const prod = (): Node => { let a = unary(); while (peek() === "*" || peek() === "/") { const op = take(); a = { k: "bin", op, a, b: unary() }; } return a; };
  const unary = (): Node => (peek() === "-" ? (take(), { k: "un", op: "-", a: unary() }) : atom());
  const atom = (): Node => {
    const x = take();
    if (x === "(") { const n = or(); take(")"); return n; }
    if (/^\d/.test(x)) return { k: "lit", v: Number(x) };
    if (x.startsWith('"')) return { k: "lit", v: JSON.parse(x) as string };
    const low = x.toLowerCase();
    if (low === "true" || low === "false") return { k: "lit", v: low === "true" };
    if (low === "null" || low === "blank") return { k: "lit", v: null };
    if (peek() === "(") {
      const spec = Object.hasOwn(FUNCTIONS, low) ? FUNCTIONS[low] : undefined;
      if (!spec) throw new Error(`"${x}" isn't a function a formula can use. Use ${Object.keys(FUNCTIONS).join(", ")}.`);
      take("(");
      const args: Node[] = [];
      if (peek() !== ")") { args.push(or()); while (peek() === ",") { take(); args.push(or()); } }
      take(")");
      if (args.length < spec[0] || args.length > spec[1]) throw new Error(`${x} takes ${spec[0] === spec[1] ? spec[0] : (String(spec[0]) + " to " + spec[1])} value${spec[1] === 1 ? "" : "s"}.`);
      return { k: "call", fn: low, args };
    }
    if (/^[-+*/(),=<>!]/.test(x)) throw new Error(`The formula has "${x}" where a value should be.`);
    return { k: "col", name: x.toLowerCase() };
  };
  const n = or();
  if (p < t.length) throw new Error(`The formula has "${t[p]}" left over.`);
  return n;
}

/** The columns (and relation.columns) a formula reads. Pure. */
export function columnsOf(n: Node, out = new Set<string>()): Set<string> {
  if (n.k === "col") out.add(n.name);
  else if (n.k === "un") columnsOf(n.a, out);
  else if (n.k === "bin") { columnsOf(n.a, out); columnsOf(n.b, out); }
  else if (n.k === "call") n.args.forEach((a) => columnsOf(a, out));
  return out;
}

const DAY = 86400000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/;

/** A value as a date, if it is one (a Date, or text like 2026-12-17). */
export function asDate(v: Value): Date | null {
  if (v instanceof Date) return v;
  if (typeof v === "string" && ISO_DATE.test(v)) { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d; }
  return null;
}
const asNumber = (v: Value): number | null => {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
  if (typeof v === "boolean") return Number(v);
  return null;
};
const blank = (v: Value) => v === null || v === "";
const addMonths = (d: Date, n: number) => { const r = new Date(d); const day = r.getUTCDate(); r.setUTCDate(1); r.setUTCMonth(r.getUTCMonth() + n); r.setUTCDate(Math.min(day, new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate())); return r; };

/** Compares two values (dates, numbers or text); NaN when one is empty and they can't be compared. */
function compare(a: Value, b: Value): number {
  const da = asDate(a), db = asDate(b);
  if (da && db) return da.getTime() - db.getTime();
  const na = asNumber(a), nb = asNumber(b);
  if (na !== null && nb !== null) return na - nb;
  if (a === null || b === null) return Number.NaN;
  return String(a).localeCompare(String(b));
}

/** Compares two values with =, !=, <, <=, > or >=. Blank equals blank; anything else blank compares false. */
function comparison(op: string, a: Value, b: Value): boolean {
  if (op === "=" || op === "!=") {
    const eq = (blank(a) && blank(b)) || compare(a, b) === 0;
    return op === "=" ? eq : !eq;
  }
  const c = compare(a, b);
  if (Number.isNaN(c)) return false;
  const tests: Record<string, (x: number) => boolean> = { "<": (x) => x < 0, "<=": (x) => x <= 0, ">": (x) => x > 0, ">=": (x) => x >= 0 };
  return tests[op]!(c);
}

/** +, -, * or / on two values: a date plus or minus days, text joined with +, or numbers. Null when it can't be worked out. */
function arithmetic(op: string, a: Value, b: Value): Value {
  const da = asDate(a), nb = asNumber(b);
  if (da && nb !== null && (op === "+" || op === "-")) return new Date(da.getTime() + (op === "+" ? nb : -nb) * DAY);
  const isText = (v: Value) => typeof v === "string" && asNumber(v) === null;
  if (op === "+" && (isText(a) || isText(b))) return `${a ?? ""}${b ?? ""}`;
  const x = asNumber(a), y = asNumber(b);
  if (x === null || y === null) return null;
  if (op === "+") return x + y;
  if (op === "-") return x - y;
  if (op === "*") return x * y;
  return y === 0 ? null : x / y;
}

/** A date moved by a number of units, or null when either isn't usable. */
const shiftDate = (d: Value, k: Value, by: (d: Date, k: number) => Date): Value => {
  const date = asDate(d), n = asNumber(k);
  return date && n !== null ? by(date, n) : null;
};

/** What each function a formula can call works out, from its argument values. */
const CALLS: Record<string, (a: Value[], now: Date) => Value> = {
  today: (_, now) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())),
  adddays: (a) => shiftDate(a[0]!, a[1]!, (d, k) => new Date(d.getTime() + k * DAY)),
  addmonths: (a) => shiftDate(a[0]!, a[1]!, addMonths),
  addyears: (a) => shiftDate(a[0]!, a[1]!, (d, k) => addMonths(d, k * 12)),
  daysbetween: (a) => { const d = asDate(a[0]!), e = asDate(a[1]!); return d && e ? Math.round((e.getTime() - d.getTime()) / DAY) : null; },
  if: (a) => (a[0] ? a[1]! : a[2]!),
  isblank: (a) => blank(a[0]!),
  round: (a) => { const x = asNumber(a[0]!), d = asNumber(a[1] ?? 0) ?? 0; return x === null ? null : Math.round(x * 10 ** d) / 10 ** d; },
  len: (a) => (a[0] === null ? 0 : String(a[0]).length),
  lower: (a) => (a[0] === null ? null : String(a[0]).toLowerCase()),
  coalesce: (a) => a.find((v) => !blank(v)) ?? null,
  min: (a) => { const xs = numbers(a); return xs.length ? Math.min(...xs) : null; },
  max: (a) => { const xs = numbers(a); return xs.length ? Math.max(...xs) : null; }
};
const numbers = (a: Value[]) => a.map(asNumber).filter((v): v is number => v !== null);
const COMPARISONS = new Set(["=", "!=", "<", "<=", ">", ">="]);

/** Works out a formula for one record. `get` returns a column's value. Pure apart from today(). */
export function evaluate(n: Node, get: (column: string) => Value, now = new Date()): Value { // NOSONAR: a formula's result is text, a number, a date or yes/no by design
  const ev = (x: Node) => evaluate(x, get, now);
  switch (n.k) {
    case "lit": return n.v;
    case "col": return get(n.name) ?? null;
    case "un": {
      const a = ev(n.a);
      if (n.op === "not") return !a;
      const x = asNumber(a);
      return x === null ? null : -x;
    }
    case "bin": {
      if (n.op === "and") return !!ev(n.a) && !!ev(n.b);
      if (n.op === "or") return !!ev(n.a) || !!ev(n.b);
      return COMPARISONS.has(n.op) ? comparison(n.op, ev(n.a), ev(n.b)) : arithmetic(n.op, ev(n.a), ev(n.b));
    }
    case "call": {
      const fn = Object.hasOwn(CALLS, n.fn) ? CALLS[n.fn] : undefined;
      return fn ? fn(n.args.map(ev), now) : null;
    }
  }
}

/** A value as short text for reports: dates as yyyy-mm-dd, numbers rounded to 2 places. Pure. */
export function show(v: Value): string {
  if (v === null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "number") return String(Math.round(v * 100) / 100);
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return v;
}
