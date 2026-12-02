import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import * as XLSX from 'xlsx';

const execFileAsync = promisify(execFile);

export interface ColumnProfile {
  name: string;
  type: 'number' | 'string' | 'boolean' | 'mixed';
  nonNullCount: number;
  nullCount: number;
  uniqueCount: number;
  min?: number;
  max?: number;
  mean?: number;
  median?: number;
}

export interface DatasetAnalysisResult {
  rowCount: number;
  columnCount: number;
  columns: ColumnProfile[];
  previewRows: Array<Record<string, unknown>>;
  chartSeries?: Array<{ label: string; value: number }>;
}

export function loadTabularDataset(filePath: string, originalName: string): Array<Record<string, unknown>> {
  const ext = path.extname(originalName).toLowerCase();
  const buffer = fs.readFileSync(filePath);

  if (ext === '.json') {
    const parsed = JSON.parse(buffer.toString('utf8'));
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
    }
    if (parsed && typeof parsed === 'object') {
      const firstArr = Object.values(parsed as Record<string, unknown>).find((v) => Array.isArray(v));
      if (Array.isArray(firstArr)) {
        return firstArr.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
      }
      return [parsed as Record<string, unknown>];
    }
    return [];
  }

  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const firstSheet = workbook.SheetNames[0];
  if (!firstSheet) return [];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[firstSheet], {
    defval: null,
  });
  return rows;
}

export function analyzeDataset(
  rawRows: Array<Record<string, unknown>>,
  options?: {
    cleanEmpty?: boolean;
    filterColumn?: string;
    filterQuery?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    groupBy?: string;
    valueColumn?: string;
  }
): DatasetAnalysisResult {
  let rows = [...rawRows];

  if (options?.cleanEmpty) {
    rows = rows.filter((r) => Object.values(r).some((v) => v !== null && v !== undefined && String(v).trim() !== ''));
  }

  if (options?.filterColumn && options?.filterQuery) {
    const q = options.filterQuery.toLowerCase();
    const col = options.filterColumn;
    rows = rows.filter((r) => String(r[col] ?? '').toLowerCase().includes(q));
  }

  if (options?.sortBy) {
    const col = options.sortBy;
    const dir = options.sortDir === 'desc' ? -1 : 1;
    rows.sort((a, b) => {
      const av = a[col];
      const bv = b[col];
      const an = Number(av);
      const bn = Number(bv);
      if (!Number.isNaN(an) && !Number.isNaN(bn) && av !== '' && bv !== '') {
        return (an - bn) * dir;
      }
      return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
    });
  }

  const colNames = Array.from(
    rows.reduce((set, r) => {
      for (const k of Object.keys(r)) set.add(k);
      return set;
    }, new Set<string>())
  );

  const columns: ColumnProfile[] = colNames.map((name) => {
    const values = rows.map((r) => r[name]);
    const nonNull = values.filter((v) => v !== null && v !== undefined && String(v).trim() !== '');
    const nums = nonNull.map((v) => Number(v)).filter((n) => Number.isFinite(n));
    const uniqueCount = new Set(nonNull.map((v) => String(v))).size;

    let type: ColumnProfile['type'] = 'string';
    if (nonNull.length > 0 && nums.length === nonNull.length) {
      type = 'number';
    } else if (nonNull.length > 0 && nonNull.every((v) => typeof v === 'boolean' || v === 'true' || v === 'false')) {
      type = 'boolean';
    } else if (nums.length > 0 && nums.length < nonNull.length) {
      type = 'mixed';
    }

    const profile: ColumnProfile = {
      name,
      type,
      nonNullCount: nonNull.length,
      nullCount: rows.length - nonNull.length,
      uniqueCount,
    };

    if (nums.length > 0 && (type === 'number' || type === 'mixed')) {
      const sorted = [...nums].sort((a, b) => a - b);
      const sum = sorted.reduce((a, b) => a + b, 0);
      const mid = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
      profile.min = sorted[0];
      profile.max = sorted[sorted.length - 1];
      profile.mean = Math.round((sum / sorted.length) * 1000) / 1000;
      profile.median = Math.round(median * 1000) / 1000;
    }

    return profile;
  });

  // Build chart aggregation if requested or pick best categorical + numeric pair
  let chartSeries: Array<{ label: string; value: number }> | undefined;
  const groupCol = options?.groupBy || columns.find((c) => c.type === 'string' && c.uniqueCount <= 25)?.name;
  const valCol = options?.valueColumn || columns.find((c) => c.type === 'number')?.name;

  if (groupCol) {
    const grouped = new Map<string, number>();
    for (const r of rows) {
      const key = String(r[groupCol] ?? 'Unspecified').slice(0, 40);
      const val = valCol ? Number(r[valCol] ?? 0) : 1;
      grouped.set(key, (grouped.get(key) || 0) + (Number.isFinite(val) ? val : 0));
    }
    chartSeries = Array.from(grouped.entries())
      .slice(0, 15)
      .map(([label, value]) => ({ label, value: Math.round(value * 100) / 100 }));
  }

  return {
    rowCount: rows.length,
    columnCount: colNames.length,
    columns,
    previewRows: rows.slice(0, 50),
    chartSeries,
  };
}

export async function runIsolatedPythonAnalysis(options: {
  script: string;
  datasetRows: Array<Record<string, unknown>>;
}): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const blockedPatterns = [
    /\bimport\s+os\b/,
    /\bimport\s+subprocess\b/,
    /\bimport\s+socket\b/,
    /\bimport\s+urllib\b/,
    /\bimport\s+requests\b/,
    /\bimport\s+http\b/,
    /\b__import__\b/,
    /\bopen\s*\(\s*['"]\//,
  ];
  for (const pat of blockedPatterns) {
    if (pat.test(options.script)) {
      throw new Error('SANDBOX_POLICY_VIOLATION: Restricted system, filesystem, or network modules are blocked in the Python sandbox.');
    }
  }

  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonpro-py-'));
  const dataPath = path.join(sandboxDir, 'dataset.json');
  const scriptPath = path.join(sandboxDir, 'analysis.py');

  try {
    fs.writeFileSync(dataPath, JSON.stringify(options.datasetRows.slice(0, 10000)), 'utf8');
    const wrappedScript = [
      'import json, math, statistics, collections',
      'try:',
      '    import matplotlib',
      '    matplotlib.use("Agg")',
      'except Exception:',
      '    pass',
      'with open("dataset.json", "r", encoding="utf-8") as _f:',
      '    dataset = json.load(_f)',
      options.script,
    ].join('\n');
    fs.writeFileSync(scriptPath, wrappedScript, 'utf8');

    const { stdout, stderr } = await execFileAsync('python3', ['-I', scriptPath], {
      cwd: sandboxDir,
      timeout: 5000,
      maxBuffer: 512 * 1024,
      env: {
        PATH: '/usr/bin:/bin',
        LANG: 'C.UTF-8',
      },
    });
    return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string; code?: number };
    return {
      stdout: (e.stdout || '').trim(),
      stderr: (e.stderr || e.message || 'Python execution failed').trim(),
      exitCode: typeof e.code === 'number' ? e.code : 1,
    };
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
}
