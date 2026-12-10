import React, { useEffect, useState } from 'react';
import {
  Archive,
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Loader2,
  X,
} from 'lucide-react';
import type { GeneratedAssetRecord, GeneratedFilePreview } from '../types/moonpro';
import { apiRequest, downloadAuthenticatedFile } from '../utils/api';
import { copyTextSafely } from '../utils/clipboard';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const CODE_EXTS = new Set(['py', 'js', 'ts', 'html', 'css', 'java', 'kt', 'c', 'cpp', 'php', 'sql', 'sh', 'cmd', 'bat', 'json', 'xml', 'yaml', 'yml']);

function pickFileIcon(format: string) {
  const fmt = format.toLowerCase();
  if (fmt === 'zip') return Archive;
  if (fmt === 'xlsx' || fmt === 'csv') return FileSpreadsheet;
  if (CODE_EXTS.has(fmt)) return Code2;
  return FileText;
}

interface GeneratedFileCardProps {
  file: GeneratedAssetRecord;
  onPreview: (file: GeneratedAssetRecord) => void;
}

export const GeneratedFileCard: React.FC<GeneratedFileCardProps> = ({ file, onPreview }) => {
  const [downloading, setDownloading] = useState(false);
  const Icon = pickFileIcon(file.format);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadAuthenticatedFile(file.downloadUrl, file.fileName);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      data-testid="generated-file-card"
      className="rounded-xl border border-slate-700/80 bg-[#0b1120] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 mp-chip-enter"
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-9 h-9 rounded-lg bg-[#172136] border border-[#3b82f6]/30 flex items-center justify-center shrink-0">
          <Icon className="w-4 h-4 text-[#60a5fa]" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-semibold text-white truncate">{file.fileName}</span>
            <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono text-[10px] uppercase text-slate-300 shrink-0">
              {file.format}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
            <span className="font-mono tabular-nums">{formatBytes(file.sizeBytes)}</span>
            <span>·</span>
            <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
              <Check className="w-3 h-3" aria-hidden="true" />
              <span>Generated</span>
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => onPreview(file)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 mp-interactive-btn"
        >
          <Eye className="w-3.5 h-3.5 text-[#60a5fa]" aria-hidden="true" />
          <span>Preview</span>
        </button>
        <button
          type="button"
          disabled={downloading}
          onClick={() => void handleDownload()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-60 text-xs font-semibold text-white mp-interactive-btn"
        >
          {downloading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          <span>Download</span>
        </button>
      </div>
    </div>
  );
};

interface GeneratedFilePreviewModalProps {
  file: GeneratedAssetRecord | null;
  onClose: () => void;
}

export const GeneratedFilePreviewModal: React.FC<GeneratedFilePreviewModalProps> = ({ file, onClose }) => {
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<GeneratedFilePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!file) {
      setPreview(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    const previewUrl = file.previewUrl || `/api/files/generated/${file.id}/preview`;
    void apiRequest<{ preview: GeneratedFilePreview }>(previewUrl)
      .then((res) => {
        if (!cancelled) setPreview(res.preview);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load preview.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      cancelled = true;
      document.removeEventListener('keydown', onKey);
    };
  }, [file, onClose]);

  if (!file) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Preview ${file.fileName}`}
        className="w-full max-w-3xl max-h-[85vh] rounded-2xl border border-slate-700 bg-[#0d1424] shadow-2xl flex flex-col overflow-hidden mp-modal-enter"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-slate-800 bg-[#090e1a] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-display text-sm font-bold text-white truncate">{file.fileName}</h3>
            <p className="text-[11px] font-mono text-slate-400">
              {file.format.toUpperCase()} · {formatBytes(file.sizeBytes)}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {preview?.textContent && (
              <button
                type="button"
                onClick={() => {
                  void copyTextSafely(preview.textContent || '');
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void downloadAuthenticatedFile(file.downloadUrl, file.fileName)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-xs font-semibold text-white"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto flex-1 text-xs text-slate-200">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-[#60a5fa]" />
              <span>Loading file preview...</span>
            </div>
          ) : error ? (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-red-200">{error}</div>
          ) : preview?.previewKind === 'archive' && preview.archiveEntries ? (
            <div className="space-y-2">
              <div className="text-slate-400 font-medium">Archive Contents ({preview.archiveEntries.length} entries):</div>
              <div className="rounded-lg border border-slate-800 bg-[#090e1a] divide-y divide-slate-800/70">
                {preview.archiveEntries.map((entry) => (
                  <div key={entry.path} className="px-3 py-2 flex items-center justify-between gap-3 font-mono text-[11px]">
                    <span className="text-slate-200 truncate">{entry.path}</span>
                    <span className="text-slate-400 shrink-0 tabular-nums">
                      {entry.isDir ? 'folder' : formatBytes(entry.uncompressedSize)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : preview?.previewKind === 'table' && preview.sheetPreview ? (
            <div className="space-y-2">
              <div className="text-slate-400 font-medium">Sheet: {preview.sheetPreview.sheetName}</div>
              <div className="overflow-x-auto rounded-lg border border-slate-800">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-[#090e1a] text-slate-300">
                    <tr>
                      {Object.keys(preview.sheetPreview.rows[0] || { Value: '' }).map((col) => (
                        <th key={col} className="px-3 py-2 border-b border-slate-800 font-semibold">{col}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {preview.sheetPreview.rows.map((row, idx) => (
                      <tr key={idx}>
                        {Object.values(row).map((val, cIdx) => (
                          <td key={cIdx} className="px-3 py-2 text-slate-200">{String(val ?? '')}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : preview?.textContent ? (
            <pre className="rounded-lg border border-slate-800 bg-[#090e1a] p-4 font-mono text-xs text-slate-200 whitespace-pre-wrap overflow-x-auto leading-relaxed">
              {preview.textContent}
            </pre>
          ) : (
            <p className="text-slate-400">Preview is not available for this binary file format. Use Download to save it locally.</p>
          )}
        </div>
      </div>
    </div>
  );
};
