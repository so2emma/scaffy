/**
 * Template/expression semantics. The generated Java runtime (Expr.java) mirrors these rules exactly,
 * so the simulator predicts what the generated code does.
 *
 *  - "{{path}}" alone          → the raw value at path (type preserved)
 *  - "Hi {{user.name}}!"       → string interpolation (null → "")
 *  - "42", "PAID"              → literal string (coerced when compared / used in math)
 *  - Built-ins: {{now}}, {{today}}, {{now-30d}}, {{now+2h}}, {{now-15m}}
 *  - Path segments walk objects/maps; lists support ".size" and numeric indexes.
 */

const SINGLE = /^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/;
const ANY = /\{\{\s*([^{}]+?)\s*\}\}/g;
const NOW = /^now(?:([+-])(\d+)([dhm]))?$/;

export type Ctx = Record<string, unknown>;

export function referencedPaths(template: string | undefined | null): string[] {
  if (!template) return [];
  return Array.from(String(template).matchAll(ANY), (m) => m[1].trim());
}

export function isBuiltin(root: string): boolean {
  return root === 'today' || NOW.test(root);
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Local ISO without zone, like java.time.LocalDateTime.toString() (seconds precision). */
export function localIso(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function resolvePath(path: string, ctx: Ctx, clock: () => Date = () => new Date()): unknown {
  const segs = path.split('.').map((s) => s.trim());
  const head = segs[0];
  let cur: unknown;
  const nowMatch = NOW.exec(head);
  if (nowMatch) {
    const d = clock();
    if (nowMatch[1]) {
      const amount = Number(nowMatch[2]) * (nowMatch[1] === '-' ? -1 : 1);
      const ms = { d: 86400000, h: 3600000, m: 60000 }[nowMatch[3] as 'd' | 'h' | 'm'];
      d.setTime(d.getTime() + amount * ms);
    }
    cur = localIso(d);
  } else if (head === 'today') {
    cur = localIso(clock()).slice(0, 10);
  } else {
    cur = ctx[head];
  }
  for (const seg of segs.slice(1)) {
    if (cur == null) return null;
    if (Array.isArray(cur)) {
      if (seg === 'size' || seg === 'length') cur = cur.length;
      else if (/^\d+$/.test(seg)) cur = cur[Number(seg)];
      else return null;
    } else if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return null;
    }
  }
  return cur === undefined ? null : cur;
}

export function stringify(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function evalTemplate(template: string | undefined | null, ctx: Ctx, clock?: () => Date): unknown {
  if (template == null) return null;
  const s = String(template);
  const single = SINGLE.exec(s);
  if (single) return resolvePath(single[1], ctx, clock);
  if (!s.includes('{{')) return s;
  return s.replace(ANY, (_, p: string) => stringify(resolvePath(p.trim(), ctx, clock)));
}

/** For JSON bodies: each placeholder becomes a JSON value (strings quoted and escaped), so no manual quoting is needed. */
export function evalJson(template: string | undefined | null, ctx: Ctx, clock?: () => Date): string {
  if (template == null) return '';
  return String(template).replace(ANY, (_, p: string) => JSON.stringify(resolvePath(p.trim(), ctx, clock) ?? null));
}

const NUM = /^-?\d+(\.\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?/;

export function asNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && NUM.test(v.trim())) return Number(v.trim());
  return null;
}

function asDate(v: unknown): number | null {
  if (typeof v === 'string' && DATE.test(v)) {
    const t = Date.parse(v.length === 10 ? v + 'T00:00:00' : v.replace(/Z$/, ''));
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

function isEmpty(v: unknown): boolean {
  return v == null || v === '' || (Array.isArray(v) && v.length === 0);
}

function cmp(a: unknown, b: unknown): number {
  const na = asNumber(a);
  const nb = asNumber(b);
  if (na != null && nb != null) return na === nb ? 0 : na < nb ? -1 : 1;
  const da = asDate(a);
  const db = asDate(b);
  if (da != null && db != null) return da === db ? 0 : da < db ? -1 : 1;
  const sa = stringify(a);
  const sb = stringify(b);
  return sa === sb ? 0 : sa < sb ? -1 : 1;
}

export function compare(left: unknown, op: string, right: unknown): boolean {
  switch (op) {
    case 'isNull':
      return isEmpty(left);
    case 'isNotNull':
      return !isEmpty(left);
    case 'contains':
      if (Array.isArray(left)) return left.some((x) => cmp(x, right) === 0);
      return left != null && stringify(left).includes(stringify(right));
    case 'eq':
      return (left == null && (right == null || right === '')) || (left != null && cmp(left, right) === 0);
    case 'neq':
      return !compare(left, 'eq', right);
    case 'gt':
      return left != null && cmp(left, right) > 0;
    case 'gte':
      return left != null && cmp(left, right) >= 0;
    case 'lt':
      return left != null && cmp(left, right) < 0;
    case 'lte':
      return left != null && cmp(left, right) <= 0;
    default:
      return false;
  }
}

export function math(left: unknown, op: string, right: unknown): number {
  const a = asNumber(left);
  const b = asNumber(right);
  if (a == null || b == null) throw new Error(`Cannot calculate ${stringify(left) || 'empty'} ${op} ${stringify(right) || 'empty'}: both values must be numbers`);
  // Round like the generated Java code (BigDecimal) to avoid float noise such as 24.000000000000004.
  const r = (v: number) => Number(v.toPrecision(15));
  switch (op) {
    case '+':
      return r(a + b);
    case '-':
      return r(a - b);
    case '*':
      return r(a * b);
    case '/':
      if (b === 0) throw new Error('Division by zero');
      return r(a / b);
    case '%':
      if (b === 0) throw new Error('Division by zero');
      return r(a % b);
    default:
      throw new Error(`Unknown operation ${op}`);
  }
}

export function aggregate(list: unknown, op: string, field?: string): number | null {
  if (!Array.isArray(list)) throw new Error('Summarize list: the value is not a list');
  if (op === 'count') return list.length;
  const values = list
    .map((item) =>
      asNumber(field ? (item && typeof item === 'object' ? resolvePath(field, item as Ctx) : null) : item),
    )
    .filter((n): n is number => n != null);
  if (op === 'sum') return values.reduce((s, n) => s + n, 0);
  if (values.length === 0) return null;
  if (op === 'avg') return values.reduce((s, n) => s + n, 0) / values.length;
  if (op === 'min') return Math.min(...values);
  if (op === 'max') return Math.max(...values);
  throw new Error(`Unknown operation ${op}`);
}
