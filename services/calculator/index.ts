export interface CalculatorResult {
  expression: string;
  normalizedExpression: string;
  result: number;
  formattedResult: string;
  unit?: string;
  method: 'math_parser' | 'unit_conversion' | 'percentage' | 'date_calculation';
}

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  π: Math.PI,
  e: Math.E,
  tau: Math.PI * 2,
};

const FUNCTIONS: Record<string, (args: number[]) => number> = {
  sqrt: ([x]) => {
    if (x < 0) throw new Error('Square root requires a non-negative value.');
    return Math.sqrt(x);
  },
  cbrt: ([x]) => Math.cbrt(x),
  abs: ([x]) => Math.abs(x),
  round: ([x, digits = 0]) => {
    const f = 10 ** Math.max(0, Math.min(10, Math.trunc(digits)));
    return Math.round(x * f) / f;
  },
  floor: ([x]) => Math.floor(x),
  ceil: ([x]) => Math.ceil(x),
  sin: ([x]) => Math.sin(x),
  cos: ([x]) => Math.cos(x),
  tan: ([x]) => Math.tan(x),
  asin: ([x]) => Math.asin(x),
  acos: ([x]) => Math.acos(x),
  atan: ([x]) => Math.atan(x),
  log: ([x]) => {
    if (x <= 0) throw new Error('Logarithm requires a positive number.');
    return Math.log10(x);
  },
  log10: ([x]) => {
    if (x <= 0) throw new Error('Logarithm requires a positive number.');
    return Math.log10(x);
  },
  ln: ([x]) => {
    if (x <= 0) throw new Error('Natural logarithm requires a positive number.');
    return Math.log(x);
  },
  exp: ([x]) => Math.exp(x),
  pow: ([a, b]) => Math.pow(a, b),
  min: (args) => Math.min(...args),
  max: (args) => Math.max(...args),
};

interface UnitDef {
  category: 'length' | 'mass' | 'time' | 'data';
  factorToBase: number; // m, g, s, byte
  canonical: string;
}

const UNITS: Record<string, UnitDef> = {
  // Length (base: meter)
  m: { category: 'length', factorToBase: 1, canonical: 'm' },
  meter: { category: 'length', factorToBase: 1, canonical: 'm' },
  meters: { category: 'length', factorToBase: 1, canonical: 'm' },
  km: { category: 'length', factorToBase: 1000, canonical: 'km' },
  kilometer: { category: 'length', factorToBase: 1000, canonical: 'km' },
  kilometers: { category: 'length', factorToBase: 1000, canonical: 'km' },
  cm: { category: 'length', factorToBase: 0.01, canonical: 'cm' },
  mm: { category: 'length', factorToBase: 0.001, canonical: 'mm' },
  mi: { category: 'length', factorToBase: 1609.344, canonical: 'mi' },
  mile: { category: 'length', factorToBase: 1609.344, canonical: 'mi' },
  miles: { category: 'length', factorToBase: 1609.344, canonical: 'mi' },
  ft: { category: 'length', factorToBase: 0.3048, canonical: 'ft' },
  foot: { category: 'length', factorToBase: 0.3048, canonical: 'ft' },
  feet: { category: 'length', factorToBase: 0.3048, canonical: 'ft' },
  in: { category: 'length', factorToBase: 0.0254, canonical: 'in' },
  inch: { category: 'length', factorToBase: 0.0254, canonical: 'in' },
  inches: { category: 'length', factorToBase: 0.0254, canonical: 'in' },
  yd: { category: 'length', factorToBase: 0.9144, canonical: 'yd' },
  yard: { category: 'length', factorToBase: 0.9144, canonical: 'yd' },
  yards: { category: 'length', factorToBase: 0.9144, canonical: 'yd' },

  // Mass (base: gram)
  g: { category: 'mass', factorToBase: 1, canonical: 'g' },
  gram: { category: 'mass', factorToBase: 1, canonical: 'g' },
  grams: { category: 'mass', factorToBase: 1, canonical: 'g' },
  kg: { category: 'mass', factorToBase: 1000, canonical: 'kg' },
  kilogram: { category: 'mass', factorToBase: 1000, canonical: 'kg' },
  kilograms: { category: 'mass', factorToBase: 1000, canonical: 'kg' },
  mg: { category: 'mass', factorToBase: 0.001, canonical: 'mg' },
  lb: { category: 'mass', factorToBase: 453.59237, canonical: 'lb' },
  lbs: { category: 'mass', factorToBase: 453.59237, canonical: 'lb' },
  pound: { category: 'mass', factorToBase: 453.59237, canonical: 'lb' },
  pounds: { category: 'mass', factorToBase: 453.59237, canonical: 'lb' },
  oz: { category: 'mass', factorToBase: 28.349523125, canonical: 'oz' },
  ounce: { category: 'mass', factorToBase: 28.349523125, canonical: 'oz' },
  ounces: { category: 'mass', factorToBase: 28.349523125, canonical: 'oz' },

  // Time (base: second)
  s: { category: 'time', factorToBase: 1, canonical: 's' },
  sec: { category: 'time', factorToBase: 1, canonical: 's' },
  second: { category: 'time', factorToBase: 1, canonical: 's' },
  seconds: { category: 'time', factorToBase: 1, canonical: 's' },
  min: { category: 'time', factorToBase: 60, canonical: 'min' },
  mins: { category: 'time', factorToBase: 60, canonical: 'min' },
  minute: { category: 'time', factorToBase: 60, canonical: 'min' },
  minutes: { category: 'time', factorToBase: 60, canonical: 'min' },
  h: { category: 'time', factorToBase: 3600, canonical: 'h' },
  hr: { category: 'time', factorToBase: 3600, canonical: 'h' },
  hrs: { category: 'time', factorToBase: 3600, canonical: 'h' },
  hour: { category: 'time', factorToBase: 3600, canonical: 'h' },
  hours: { category: 'time', factorToBase: 3600, canonical: 'h' },
  day: { category: 'time', factorToBase: 86400, canonical: 'day' },
  days: { category: 'time', factorToBase: 86400, canonical: 'day' },

  // Data size (base: byte, decimal SI & standard binary common forms -> use 1024 for GB/MB/KB consistency in computing)
  b: { category: 'data', factorToBase: 1, canonical: 'B' },
  byte: { category: 'data', factorToBase: 1, canonical: 'B' },
  bytes: { category: 'data', factorToBase: 1, canonical: 'B' },
  kb: { category: 'data', factorToBase: 1024, canonical: 'KB' },
  mb: { category: 'data', factorToBase: 1024 ** 2, canonical: 'MB' },
  gb: { category: 'data', factorToBase: 1024 ** 3, canonical: 'GB' },
  tb: { category: 'data', factorToBase: 1024 ** 4, canonical: 'TB' },
};

const TEMP_ALIASES: Record<string, 'C' | 'F' | 'K'> = {
  c: 'C',
  celsius: 'C',
  '°c': 'C',
  f: 'F',
  fahrenheit: 'F',
  '°f': 'F',
  k: 'K',
  kelvin: 'K',
};

type Token =
  | { type: 'num'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: 'paren'; value: '(' | ')' }
  | { type: 'comma' }
  | { type: 'percent' };

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < expr.length && /[0-9]/.test(expr[i + 1]))) {
      let numStr = '';
      let dots = 0;
      while (i < expr.length && /[0-9._]/.test(expr[i])) {
        if (expr[i] === '_') {
          i++;
          continue;
        }
        if (expr[i] === '.') dots++;
        if (dots > 1) throw new Error(`Invalid number format near "${numStr}."`);
        numStr += expr[i++];
      }
      if (i < expr.length && (expr[i] === 'e' || expr[i] === 'E') && /[0-9+-]/.test(expr[i + 1] || '')) {
        numStr += expr[i++];
        if (expr[i] === '+' || expr[i] === '-') numStr += expr[i++];
        while (i < expr.length && /[0-9]/.test(expr[i])) numStr += expr[i++];
      }
      const value = Number(numStr);
      if (!Number.isFinite(value)) throw new Error(`Invalid numeric value "${numStr}".`);
      tokens.push({ type: 'num', value });
      continue;
    }

    if (/[a-zA-Zπ]/.test(ch)) {
      let id = '';
      while (i < expr.length && /[a-zA-Z0-9_π]/.test(expr[i])) {
        id += expr[i++];
      }
      tokens.push({ type: 'ident', value: id.toLowerCase() });
      continue;
    }

    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }

    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i++;
      continue;
    }

    if (ch === '%') {
      tokens.push({ type: 'percent' });
      i++;
      continue;
    }

    if ('+-*/^×÷−'.includes(ch)) {
      const normalized = ch === '×' ? '*' : ch === '÷' ? '/' : ch === '−' ? '-' : ch;
      tokens.push({ type: 'op', value: normalized });
      i++;
      continue;
    }

    throw new Error(`Unsupported character "${ch}" in expression.`);
  }

  return tokens;
}

class RecursiveDescentParser {
  private readonly tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    return this.tokens[this.pos++];
  }

  public parse(): number {
    if (this.tokens.length === 0) {
      throw new Error('Expression is empty.');
    }
    const result = this.parseAddSub();
    if (this.pos < this.tokens.length) {
      throw new Error('Unexpected trailing input in mathematical expression.');
    }
    if (!Number.isFinite(result)) {
      throw new Error('Result is not a finite number.');
    }
    return result;
  }

  private parseAddSub(): number {
    let left = this.parseMulDiv();
    while (true) {
      const tok = this.peek();
      if (tok?.type === 'op' && (tok.value === '+' || tok.value === '-')) {
        this.consume();
        const rightTokStart = this.pos;
        const right = this.parseMulDiv();
        // Handle expressions like "200 + 10%" cleanly when single percent term follows +/-
        const isTrailingPercent =
          this.pos > rightTokStart &&
          this.tokens[this.pos - 1]?.type === 'percent' &&
          this.pos - rightTokStart === 2;
        if (isTrailingPercent) {
          left = tok.value === '+' ? left + left * right : left - left * right;
        } else {
          left = tok.value === '+' ? left + right : left - right;
        }
      } else {
        break;
      }
    }
    return left;
  }

  private parseMulDiv(): number {
    let left = this.parsePower();
    while (true) {
      const tok = this.peek();
      if (tok?.type === 'op' && (tok.value === '*' || tok.value === '/')) {
        this.consume();
        const right = this.parsePower();
        if (tok.value === '*') {
          left *= right;
        } else {
          if (right === 0) throw new Error('Division by zero is undefined.');
          left /= right;
        }
      } else {
        break;
      }
    }
    return left;
  }

  private parsePower(): number {
    const base = this.parseUnary();
    const tok = this.peek();
    if (tok?.type === 'op' && tok.value === '^') {
      this.consume();
      const exponent = this.parsePower(); // right-associative
      return Math.pow(base, exponent);
    }
    return base;
  }

  private parseUnary(): number {
    const tok = this.peek();
    if (tok?.type === 'op' && (tok.value === '+' || tok.value === '-')) {
      this.consume();
      const val = this.parseUnary();
      return tok.value === '-' ? -val : val;
    }
    return this.parsePostfix();
  }

  private parsePostfix(): number {
    let val = this.parsePrimary();
    while (this.peek()?.type === 'percent') {
      this.consume();
      val = val / 100;
    }
    return val;
  }

  private parsePrimary(): number {
    const tok = this.peek();
    if (!tok) throw new Error('Unexpected end of mathematical expression.');

    if (tok.type === 'num') {
      this.consume();
      return tok.value;
    }

    if (tok.type === 'paren' && tok.value === '(') {
      this.consume();
      const inner = this.parseAddSub();
      const close = this.peek();
      if (!close || close.type !== 'paren' || close.value !== ')') {
        throw new Error('Missing closing parenthesis ")".');
      }
      this.consume();
      return inner;
    }

    if (tok.type === 'ident') {
      this.consume();
      if (this.peek()?.type === 'paren' && (this.peek() as { type: 'paren'; value: '(' | ')' }).value === '(') {
        const fn = FUNCTIONS[tok.value];
        if (!fn) {
          throw new Error(`Unsupported function "${tok.value}".`);
        }
        this.consume(); // '('
        const args: number[] = [];
        if (!(this.peek()?.type === 'paren' && (this.peek() as { type: 'paren'; value: '(' | ')' }).value === ')')) {
          args.push(this.parseAddSub());
          while (this.peek()?.type === 'comma') {
            this.consume();
            args.push(this.parseAddSub());
          }
        }
        const close = this.peek();
        if (!close || close.type !== 'paren' || close.value !== ')') {
          throw new Error(`Missing closing parenthesis in call to "${tok.value}".`);
        }
        this.consume();
        return fn(args);
      }

      if (tok.value in CONSTANTS) {
        return CONSTANTS[tok.value];
      }
      throw new Error(`Unknown identifier "${tok.value}" in mathematical expression.`);
    }

    throw new Error('Invalid token in mathematical expression.');
  }
}

function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  const rounded = Number(value.toPrecision(12));
  return String(rounded);
}

function tryUnitConversion(raw: string): CalculatorResult | null {
  const clean = raw
    .trim()
    .replace(/^(convert|what\s+is|how\s+many)\s+/i, '')
    .replace(/[?]+$/, '')
    .trim();

  const m = clean.match(/^([-+]?\d+(?:\.\d+)?)\s*(°?[a-zA-Z]+)\s+(?:to|in|into|as)\s+(°?[a-zA-Z]+)$/i);
  if (!m) return null;

  const amount = Number(m[1]);
  const fromKey = m[2].toLowerCase();
  const toKey = m[3].toLowerCase();

  // Temperature conversions
  if (fromKey in TEMP_ALIASES && toKey in TEMP_ALIASES) {
    const f = TEMP_ALIASES[fromKey];
    const t = TEMP_ALIASES[toKey];
    let celsius = amount;
    if (f === 'F') celsius = ((amount - 32) * 5) / 9;
    else if (f === 'K') celsius = amount - 273.15;

    let result = celsius;
    if (t === 'F') result = (celsius * 9) / 5 + 32;
    else if (t === 'K') result = celsius + 273.15;

    const unitLabel = t === 'K' ? 'K' : `°${t}`;
    return {
      expression: raw.trim(),
      normalizedExpression: `${amount} ${f} -> ${t}`,
      result,
      formattedResult: `${formatNumber(result)} ${unitLabel}`,
      unit: unitLabel,
      method: 'unit_conversion',
    };
  }

  const fromUnit = UNITS[fromKey];
  const toUnit = UNITS[toKey];
  if (!fromUnit || !toUnit || fromUnit.category !== toUnit.category) {
    return null;
  }

  const baseVal = amount * fromUnit.factorToBase;
  const converted = baseVal / toUnit.factorToBase;
  return {
    expression: raw.trim(),
    normalizedExpression: `${amount} ${fromUnit.canonical} -> ${toUnit.canonical}`,
    result: converted,
    formattedResult: `${formatNumber(converted)} ${toUnit.canonical}`,
    unit: toUnit.canonical,
    method: 'unit_conversion',
  };
}

export function evaluateCalculation(rawInput: string): CalculatorResult {
  const input = String(rawInput || '').trim();
  if (!input) {
    throw new Error('Calculation expression is required.');
  }
  if (input.length > 500) {
    throw new Error('Calculation expression exceeds 500-character limit.');
  }

  // 1. Unit conversion check
  const unitResult = tryUnitConversion(input);
  if (unitResult) return unitResult;

  // 2. Percentage natural phrase: "15% of 240" or "what is 12.5% of 800"
  const cleanedPhrase = input
    .replace(/^(calculate|compute|evaluate|solve|what\s+is|calc)\s+/i, '')
    .replace(/[?]+$/, '')
    .trim();

  const pctOfMatch = cleanedPhrase.match(/^(.+?)\s*%\s+of\s+(.+)$/i);
  if (pctOfMatch) {
    const pct = evaluateCalculation(pctOfMatch[1]).result;
    const base = evaluateCalculation(pctOfMatch[2]).result;
    const result = (pct / 100) * base;
    return {
      expression: input,
      normalizedExpression: `(${pct} / 100) * ${base}`,
      result,
      formattedResult: formatNumber(result),
      method: 'percentage',
    };
  }

  // 3. Clean safe parser
  const normalized = cleanedPhrase.replace(/\*\*/g, '^');
  const tokens = tokenize(normalized);
  const parser = new RecursiveDescentParser(tokens);
  const result = parser.parse();

  return {
    expression: input,
    normalizedExpression: normalized,
    result,
    formattedResult: formatNumber(result),
    method: normalized.includes('%') ? 'percentage' : 'math_parser',
  };
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function parseIsoOrMonthDate(rawDate: string): Date | null {
  const s = rawDate.trim().toLowerCase();
  if (s === 'today' || s === 'now') {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  }
  if (s === 'tomorrow') {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  }
  if (s === 'yesterday') {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  }
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return dt;
    }
    return null;
  }
  const parsed = Date.parse(rawDate.trim());
  if (!Number.isNaN(parsed)) {
    const d = new Date(parsed);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  }
  return null;
}

function formatUtcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function tryDateCalculation(raw: string): CalculatorResult | null {
  const clean = raw.trim().replace(/[?]+$/, '').trim();
  if (!clean) return null;

  // 1. Days between DATE1 and DATE2
  const diffMatch = clean.match(
    /(?:how\s+many\s+days\s+(?:are\s+)?between|days\s+between|difference\s+between)\s+([a-z0-9,\s-]+?)\s+(?:and|to)\s+([a-z0-9,\s-]+)$/i
  );
  if (diffMatch) {
    const d1 = parseIsoOrMonthDate(diffMatch[1]);
    const d2 = parseIsoOrMonthDate(diffMatch[2]);
    if (d1 && d2) {
      const days = Math.round((d2.getTime() - d1.getTime()) / 86_400_000);
      const absDays = Math.abs(days);
      const weeks = Number((absDays / 7).toFixed(2));
      return {
        expression: raw.trim(),
        normalizedExpression: `${formatUtcDate(d1)} -> ${formatUtcDate(d2)}`,
        result: days,
        formattedResult: `${absDays} days (${weeks} weeks)`,
        unit: 'days',
        method: 'date_calculation',
      };
    }
  }

  // 2. Days until DATE
  const untilMatch = clean.match(/(?:how\s+many\s+days\s+until|days\s+until)\s+([a-z0-9,\s-]+)$/i);
  if (untilMatch) {
    const today = parseIsoOrMonthDate('today')!;
    const target = parseIsoOrMonthDate(untilMatch[1]);
    if (target) {
      const days = Math.round((target.getTime() - today.getTime()) / 86_400_000);
      return {
        expression: raw.trim(),
        normalizedExpression: `${formatUtcDate(today)} -> ${formatUtcDate(target)}`,
        result: days,
        formattedResult: `${days} days (until ${formatUtcDate(target)})`,
        unit: 'days',
        method: 'date_calculation',
      };
    }
  }

  // 3. Add / subtract days/weeks/months/years: "2026-01-15 + 45 days" or "add 14 days to 2026-03-01"
  const exprAddMatch = clean.match(
    /^(\d{4}-\d{1,2}-\d{1,2}|today|tomorrow|yesterday)\s*([+-])\s*(\d+)\s*(day|days|week|weeks|month|months|year|years)$/i
  );
  const phraseAddMatch = clean.match(
    /^(add|subtract)\s+(\d+)\s*(day|days|week|weeks|month|months|year|years)\s+(?:to|from)\s+(\d{4}-\d{1,2}-\d{1,2}|today|tomorrow|yesterday)$/i
  );

  if (exprAddMatch || phraseAddMatch) {
    const baseStr = exprAddMatch ? exprAddMatch[1] : phraseAddMatch![4];
    const sign = exprAddMatch
      ? exprAddMatch[2] === '-'
        ? -1
        : 1
      : phraseAddMatch![1].toLowerCase() === 'subtract'
        ? -1
        : 1;
    const amount = Number(exprAddMatch ? exprAddMatch[3] : phraseAddMatch![2]) * sign;
    const unit = (exprAddMatch ? exprAddMatch[4] : phraseAddMatch![3]).toLowerCase();
    const baseDate = parseIsoOrMonthDate(baseStr);
    if (baseDate) {
      const out = new Date(baseDate.getTime());
      if (unit.startsWith('day')) out.setUTCDate(out.getUTCDate() + amount);
      else if (unit.startsWith('week')) out.setUTCDate(out.getUTCDate() + amount * 7);
      else if (unit.startsWith('month')) out.setUTCMonth(out.getUTCMonth() + amount);
      else if (unit.startsWith('year')) out.setUTCFullYear(out.getUTCFullYear() + amount);

      const formatted = formatUtcDate(out);
      const dayName = WEEKDAYS[out.getUTCDay()];
      return {
        expression: raw.trim(),
        normalizedExpression: `${formatUtcDate(baseDate)} ${sign >= 0 ? '+' : '-'} ${Math.abs(amount)} ${unit}`,
        result: out.getTime(),
        formattedResult: `${formatted} (${dayName})`,
        unit: 'date',
        method: 'date_calculation',
      };
    }
  }

  // 4. Day of the week query: "what day of the week is 2026-07-04"
  const weekdayMatch = clean.match(/(?:what\s+day\s+(?:of\s+the\s+week\s+)?(?:is|was|will\s+be))\s+(\d{4}-\d{1,2}-\d{1,2}|today|tomorrow|yesterday)/i);
  if (weekdayMatch) {
    const dt = parseIsoOrMonthDate(weekdayMatch[1]);
    if (dt) {
      const dayName = WEEKDAYS[dt.getUTCDay()];
      return {
        expression: raw.trim(),
        normalizedExpression: formatUtcDate(dt),
        result: dt.getUTCDay(),
        formattedResult: `${dayName}, ${formatUtcDate(dt)}`,
        unit: 'weekday',
        method: 'date_calculation',
      };
    }
  }

  return null;
}

export function evaluateDateCalculation(rawInput: string): CalculatorResult {
  const res = tryDateCalculation(rawInput);
  if (!res) {
    throw new Error(
      'Unable to parse date calculation. Try formats like "days between 2026-01-01 and 2026-12-31", "2026-03-01 + 45 days", or "what day of the week is 2026-07-04".'
    );
  }
  return res;
}

export function tryDetectAndCalculateFromPrompt(prompt: string): CalculatorResult | null {
  const text = prompt.trim();
  if (!text || text.length > 260) return null;

  // Date calculation check
  const dateCheck = tryDateCalculation(text);
  if (dateCheck) return dateCheck;

  // Unit conversion pattern inside short prompt
  const unitCheck = tryUnitConversion(text);
  if (unitCheck) return unitCheck;

  // Percentage phrase
  const stripped = text
    .replace(/^(please\s+)?(calculate|compute|evaluate|solve|what\s+is|whats|what's|calc)\s+/i, '')
    .replace(/[?=.\s]+$/, '')
    .trim();

  if (/^.+%\s+of\s+.+$/i.test(stripped)) {
    try {
      return evaluateCalculation(stripped);
    } catch {
      return null;
    }
  }

  // Require at least one mathematical operator or known math function with digits so regular words aren't hijacked
  const hasMathSyntax =
    /[+\-*/^%×÷−]/.test(stripped) ||
    /\b(sqrt|cbrt|abs|round|floor|ceil|sin|cos|tan|log|log10|ln|exp|pow)\s*\(/i.test(stripped);

  if (!hasMathSyntax || !/\d/.test(stripped)) {
    return null;
  }

  try {
    return evaluateCalculation(stripped);
  } catch {
    return null;
  }
}
