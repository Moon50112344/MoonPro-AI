import React, { useEffect, useState } from 'react';
import { BarChart3, Download, FileCode2, Play, Trash2, Upload } from 'lucide-react';
import type { UploadedFileRecord } from '../types/moonpro';
import { apiRequest, downloadAuthenticatedFile } from '../utils/api';

interface DatasetAnalysis {
  rowCount: number;
  columnCount: number;
  columns: Array<{
    name: string;
    type: string;
    nonNullCount: number;
    nullCount: number;
    uniqueCount: number;
    min?: number;
    max?: number;
    mean?: number;
    median?: number;
  }>;
  previewRows: Array<Record<string, unknown>>;
  chartSeries?: Array<{ label: string; value: number }>;
}

interface GeneratedAsset {
  id: string;
  fileName: string;
  format: string;
  sizeBytes: number;
  downloadUrl: string;
  createdAt: string;
}

export const DataStudioView: React.FC = () => {
  const [files, setFiles] = useState<UploadedFileRecord[]>([]);
  const [selectedFileId, setSelectedFileId] = useState<string>('');
  const [compareFileId, setCompareFileId] = useState<string>('');
  const [extractedText, setExtractedText] = useState<string>('');
  const [analysis, setAnalysis] = useState<DatasetAnalysis | null>(null);
  const [cleanEmpty, setCleanEmpty] = useState(true);
  const [filterColumn, setFilterColumn] = useState('');
  const [filterQuery, setFilterQuery] = useState('');
  const [sortBy, setSortBy] = useState('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [comparison, setComparison] = useState<{ addedLines: string[]; removedLines: string[]; unchangedCount: number } | null>(null);

  const [pyScript, setPyScript] = useState('print("Rows loaded:", len(dataset))\nif dataset:\n    print("Columns:", list(dataset[0].keys()))');
  const [pyOutput, setPyOutput] = useState<string | null>(null);

  const [genName, setGenName] = useState('moonpro-report');
  const [genFormat, setGenFormat] = useState('pdf');
  const [genContent, setGenContent] = useState('# MoonPro Report\n\nGenerated locally by MoonPro.');
  const [generatedAssets, setGeneratedAssets] = useState<GeneratedAsset[]>([]);
  const [error, setError] = useState<string | null>(null);

  const loadAll = async () => {
    const [fRes, gRes] = await Promise.all([
      apiRequest<{ files: UploadedFileRecord[] }>('/api/files'),
      apiRequest<{ assets: GeneratedAsset[] }>('/api/files/generated/list'),
    ]);
    setFiles(fRes.files);
    setGeneratedAssets(gRes.assets);
    if (!selectedFileId && fRes.files.length > 0) {
      setSelectedFileId(fRes.files[0].id);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleUpload = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setError(null);
    const form = new FormData();
    for (const f of Array.from(list)) form.append('files', f);
    try {
      const res = await apiRequest<{ files: UploadedFileRecord[] }>('/api/files/upload', {
        method: 'POST',
        body: form,
      });
      await loadAll();
      if (res.files[0]) setSelectedFileId(res.files[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    }
  };

  const handleInspectDocument = async () => {
    if (!selectedFileId) return;
    setError(null);
    const res = await apiRequest<{ file: { extractedText: string } }>(`/api/files/${selectedFileId}`);
    setExtractedText(res.file.extractedText || '(No readable text extracted from this file)');
  };

  const handleAnalyzeDataset = async () => {
    if (!selectedFileId) return;
    setError(null);
    try {
      const res = await apiRequest<{ analysis: DatasetAnalysis }>('/api/data/analyze', {
        method: 'POST',
        body: JSON.stringify({
          fileId: selectedFileId,
          cleanEmpty,
          filterColumn: filterColumn || undefined,
          filterQuery: filterQuery || undefined,
          sortBy: sortBy || undefined,
          sortDir,
        }),
      });
      setAnalysis(res.analysis);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dataset analysis failed.');
    }
  };

  const handleRunPython = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ result: { stdout: string; stderr: string; exitCode: number } }>('/api/data/python-sandbox', {
        method: 'POST',
        body: JSON.stringify({ fileId: selectedFileId || undefined, script: pyScript }),
      });
      setPyOutput(
        [
          res.result.stdout ? `STDOUT:\n${res.result.stdout}` : '',
          res.result.stderr ? `STDERR:\n${res.result.stderr}` : '',
          `Exit code: ${res.result.exitCode}`,
        ]
          .filter(Boolean)
          .join('\n\n')
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Python sandbox failed.');
    }
  };

  const handleCompare = async () => {
    if (!selectedFileId || !compareFileId) return;
    const res = await apiRequest<{ comparison: { addedLines: string[]; removedLines: string[]; unchangedCount: number } }>(
      '/api/files/compare',
      {
        method: 'POST',
        body: JSON.stringify({ fileAId: selectedFileId, fileBId: compareFileId }),
      }
    );
    setComparison(res.comparison);
  };

  const handleGenerateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/files/generate', {
        method: 'POST',
        body: JSON.stringify({
          fileName: genName,
          format: genFormat,
          content: genContent,
        }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File generation failed.');
    }
  };

  const handleDeleteUploaded = async (id: string) => {
    await apiRequest(`/api/files/${id}`, { method: 'DELETE' });
    if (selectedFileId === id) setSelectedFileId('');
    await loadAll();
  };

  const maxChartVal = Math.max(1, ...(analysis?.chartSeries || []).map((c) => Math.abs(c.value)));

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-[var(--mp-bg)] text-[var(--mp-text)]">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--mp-border)] pb-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-white">Document Intelligence, Data Analysis & File Generation</h1>
            <p className="text-xs text-slate-400 mt-1">
              Upload PDF, DOCX, XLSX, CSV, JSON, or source code for local parsing, statistical analysis, isolated Python sandbox execution, and exportable file creation.
            </p>
          </div>

          <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold cursor-pointer shrink-0">
            <Upload className="w-4 h-4" />
            <span>Upload Files</span>
            <input type="file" multiple className="hidden" onChange={(e) => void handleUpload(e.target.files)} />
          </label>
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300 mp-alert-enter">
            {error}
          </div>
        )}

        {/* File Selector + Document Comparison */}
        <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <div>
              <label htmlFor="ds-file" className="block text-xs text-slate-300 mb-1">Primary File</label>
              <select
                id="ds-file"
                value={selectedFileId}
                onChange={(e) => setSelectedFileId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
              >
                <option value="">Select uploaded file...</option>
                {files.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.originalName} ({Math.max(1, Math.round(f.sizeBytes / 1024))} KB)
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleInspectDocument}
                disabled={!selectedFileId}
                className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-medium text-white"
              >
                Extract Text
              </button>
              <button
                type="button"
                onClick={handleAnalyzeDataset}
                disabled={!selectedFileId}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-40 text-xs font-semibold text-white"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>Analyze Dataset</span>
              </button>
              {selectedFileId && (
                <button
                  type="button"
                  onClick={() => handleDeleteUploaded(selectedFileId)}
                  aria-label="Delete selected file"
                  className="p-2 rounded-lg bg-slate-800 hover:bg-red-900/40 text-slate-400 hover:text-red-300"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex gap-2">
              <select
                value={compareFileId}
                onChange={(e) => setCompareFileId(e.target.value)}
                aria-label="Second file for comparison"
                className="flex-1 min-w-0 px-2.5 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
              >
                <option value="">Compare with...</option>
                {files.map((f) => (
                  <option key={f.id} value={f.id}>{f.originalName}</option>
                ))}
              </select>
              <button
                type="button"
                onClick={handleCompare}
                disabled={!selectedFileId || !compareFileId}
                className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs text-white"
              >
                Compare
              </button>
            </div>
          </div>

          {extractedText && (
            <pre className="max-h-56 overflow-y-auto p-3 rounded-lg bg-[#0b1120] border border-slate-800 text-xs font-mono text-slate-300 whitespace-pre-wrap">
              {extractedText}
            </pre>
          )}

          {comparison && (
            <div className="rounded-lg border border-slate-800 bg-[#0b1120] p-3 text-xs space-y-1">
              <div className="font-semibold text-slate-200 tabular-nums">
                Comparison: {comparison.unchangedCount} matching lines · {comparison.addedLines.length} added · {comparison.removedLines.length} removed
              </div>
              {comparison.addedLines.slice(0, 5).map((l, i) => (
                <div key={i} className="font-mono text-emerald-400 truncate">+ {l}</div>
              ))}
              {comparison.removedLines.slice(0, 5).map((l, i) => (
                <div key={i} className="font-mono text-red-400 truncate">- {l}</div>
              ))}
            </div>
          )}
        </div>

        {/* Dataset Analysis Results & SVG Chart */}
        {analysis && (
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm font-semibold text-white tabular-nums">
                Dataset Profile: {analysis.rowCount} rows · {analysis.columnCount} columns
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="flex items-center gap-1.5 text-slate-300">
                  <input type="checkbox" checked={cleanEmpty} onChange={(e) => setCleanEmpty(e.target.checked)} />
                  Clean empty rows
                </label>
                <input
                  type="text"
                  value={filterColumn}
                  onChange={(e) => setFilterColumn(e.target.value)}
                  placeholder="Filter col"
                  className="w-24 px-2 py-1 rounded bg-[#0b1120] border border-slate-700 text-white"
                />
                <input
                  type="text"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Contains..."
                  className="w-24 px-2 py-1 rounded bg-[#0b1120] border border-slate-700 text-white"
                />
                <input
                  type="text"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  placeholder="Sort col"
                  className="w-24 px-2 py-1 rounded bg-[#0b1120] border border-slate-700 text-white"
                />
                <select
                  value={sortDir}
                  onChange={(e) => setSortDir(e.target.value as 'asc' | 'desc')}
                  className="px-2 py-1 rounded bg-[#0b1120] border border-slate-700 text-white"
                >
                  <option value="asc">Asc</option>
                  <option value="desc">Desc</option>
                </select>
                <button type="button" onClick={handleAnalyzeDataset} className="px-2.5 py-1 rounded bg-[#3b82f6] text-white">
                  Apply
                </button>
              </div>
            </div>

            {/* Column Statistics Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-2 pr-4">Column</th>
                    <th className="py-2 pr-4">Type</th>
                    <th className="py-2 pr-4 text-right">Non-Null</th>
                    <th className="py-2 pr-4 text-right">Unique</th>
                    <th className="py-2 pr-4 text-right">Min</th>
                    <th className="py-2 pr-4 text-right">Mean</th>
                    <th className="py-2 pr-4 text-right">Median</th>
                    <th className="py-2 text-right">Max</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 tabular-nums font-mono">
                  {analysis.columns.map((c) => (
                    <tr key={c.name}>
                      <td className="py-2 pr-4 font-sans font-medium text-white">{c.name}</td>
                      <td className="py-2 pr-4 text-slate-400">{c.type}</td>
                      <td className="py-2 pr-4 text-right">{c.nonNullCount}</td>
                      <td className="py-2 pr-4 text-right">{c.uniqueCount}</td>
                      <td className="py-2 pr-4 text-right">{c.min ?? '—'}</td>
                      <td className="py-2 pr-4 text-right">{c.mean ?? '—'}</td>
                      <td className="py-2 pr-4 text-right">{c.median ?? '—'}</td>
                      <td className="py-2 text-right">{c.max ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* SVG Bar Chart */}
            {analysis.chartSeries && analysis.chartSeries.length > 0 && (
              <div className="pt-2">
                <h3 className="text-xs font-semibold text-slate-300 mb-3">Aggregated Distribution Chart</h3>
                <div className="space-y-2">
                  {analysis.chartSeries.map((pt) => {
                    const pct = Math.max(2, Math.round((Math.abs(pt.value) / maxChartVal) * 100));
                    return (
                      <div key={pt.label} className="grid grid-cols-12 items-center gap-3 text-xs">
                        <span className="col-span-3 truncate text-slate-300">{pt.label}</span>
                        <div className="col-span-7 h-4 bg-[#0b1120] rounded overflow-hidden">
                          <div className="h-full bg-[#3b82f6] rounded" style={{ width: `${pct}%` }} />
                        </div>
                        <span className="col-span-2 text-right font-mono tabular-nums text-slate-200">{pt.value}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Python Isolated Sandbox + File Generator */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
                <FileCode2 className="w-4 h-4 text-[#60a5fa]" />
                <span>Isolated Python 3 Analysis Sandbox</span>
              </h2>
              <button
                type="button"
                onClick={handleRunPython}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Run in Sandbox</span>
              </button>
            </div>
            <p className="text-[11px] text-slate-400">
              Runs <code className="text-[#60a5fa]">python3 -I</code> inside a temporary isolated directory with a 5s timeout and no host network/secret access. Variable <code className="text-[#60a5fa]">dataset</code> contains the selected file rows.
            </p>
            <textarea
              rows={5}
              value={pyScript}
              onChange={(e) => setPyScript(e.target.value)}
              aria-label="Python sandbox script"
              className="w-full p-3 rounded-lg bg-[#0b1120] border border-slate-700 font-mono text-xs text-slate-100"
            />
            {pyOutput && (
              <pre className="p-3 rounded-lg bg-[#090e1a] border border-slate-800 text-xs font-mono text-emerald-300 whitespace-pre-wrap">
                {pyOutput}
              </pre>
            )}
          </div>

          {/* Downloadable File Generator */}
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
              <Download className="w-4 h-4 text-[#60a5fa]" />
              <span>Generate Downloadable File</span>
            </h2>
            <form onSubmit={handleGenerateFile} className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  value={genName}
                  onChange={(e) => setGenName(e.target.value)}
                  placeholder="Filename"
                  aria-label="Generated filename"
                  className="col-span-2 px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
                />
                <select
                  value={genFormat}
                  onChange={(e) => setGenFormat(e.target.value)}
                  aria-label="Output file format"
                  className="px-2.5 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
                >
                  {['pdf', 'docx', 'xlsx', 'csv', 'json', 'md', 'txt', 'html', 'css', 'js', 'zip'].map((fmt) => (
                    <option key={fmt} value={fmt}>{fmt.toUpperCase()}</option>
                  ))}
                </select>
              </div>
              <textarea
                rows={4}
                value={genContent}
                onChange={(e) => setGenContent(e.target.value)}
                aria-label="Generated file content"
                className="w-full p-3 rounded-lg bg-[#0b1120] border border-slate-700 font-mono text-xs text-slate-100"
              />
              <button
                type="submit"
                className="w-full py-2 px-4 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold"
              >
                Create Artifact
              </button>
            </form>

            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {generatedAssets.map((a) => (
                <div key={a.id} className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-800 text-xs">
                  <span className="text-slate-200 truncate">{a.fileName}</span>
                  <button
                    type="button"
                    onClick={() => void downloadAuthenticatedFile(a.downloadUrl, a.fileName)}
                    className="text-[#60a5fa] hover:underline font-medium shrink-0 ml-2 mp-interactive-btn"
                  >
                    Download ({Math.max(1, Math.round(a.sizeBytes / 1024))} KB)
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
