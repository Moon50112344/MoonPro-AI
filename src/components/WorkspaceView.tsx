import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FilePlus,
  Redo2,
  Replace,
  Save,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { WorkspaceFileRecord } from '../types/moonpro';
import { apiRequest, ApiError } from '../utils/api';
import { copyTextSafely } from '../utils/clipboard';
import { renderSafeMarkdown } from '../utils/markdown';

export const WorkspaceView: React.FC = () => {
  const [files, setFiles] = useState<WorkspaceFileRecord[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const [newFileName, setNewFileName] = useState('');
  const [newMode, setNewMode] = useState<'code' | 'document'>('code');
  const [searchTerm, setSearchTerm] = useState('');
  const [replaceTerm, setReplaceTerm] = useState('');
  const [showPreview, setShowPreview] = useState(true);
  const [copied, setCopied] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [aiInstruction, setAiInstruction] = useState('');
  const [aiProposal, setAiProposal] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);

  const loadFiles = async () => {
    const res = await apiRequest<{ files: WorkspaceFileRecord[] }>('/api/workspace');
    setFiles(res.files);
    if (!activeId && res.files.length > 0) {
      setActiveId(res.files[0].id);
      setContent(res.files[0].content);
    }
  };

  useEffect(() => {
    void loadFiles();
  }, []);

  const activeFile = files.find((f) => f.id === activeId) || null;

  const selectFile = (f: WorkspaceFileRecord) => {
    setActiveId(f.id);
    setContent(f.content);
    setUndoStack([]);
    setRedoStack([]);
    setAiProposal(null);
    setAiError(null);
  };

  const updateContent = (next: string) => {
    setUndoStack((prev) => [...prev.slice(-30), content]);
    setRedoStack([]);
    setContent(next);
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setRedoStack((r) => [...r, content]);
    setUndoStack((u) => u.slice(0, -1));
    setContent(prev);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u, content]);
    setRedoStack((r) => r.slice(0, -1));
    setContent(next);
  };

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFileName.trim()) return;
    const ext = newFileName.split('.').pop()?.toLowerCase() || 'txt';
    const lang = ext === 'md' ? 'markdown' : ext === 'py' ? 'python' : ext === 'ts' ? 'typescript' : ext;
    const res = await apiRequest<{ file: WorkspaceFileRecord }>('/api/workspace', {
      method: 'POST',
      body: JSON.stringify({
        name: newFileName.trim(),
        language: lang,
        mode: newMode,
        content: newMode === 'document' ? `# ${newFileName.trim()}\n\n` : `// ${newFileName.trim()}\n`,
      }),
    });
    setNewFileName('');
    await loadFiles();
    selectFile(res.file);
  };

  const handleSave = async (saveSnapshot = false) => {
    if (!activeFile) return;
    await apiRequest(`/api/workspace/${activeFile.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ content, saveSnapshot }),
    });
    setSaveNote(saveSnapshot ? 'Snapshot saved.' : 'Saved.');
    setTimeout(() => setSaveNote(null), 1800);
    await loadFiles();
  };

  const handleDelete = async (id: string) => {
    await apiRequest(`/api/workspace/${id}`, { method: 'DELETE' });
    if (activeId === id) {
      setActiveId(null);
      setContent('');
    }
    await loadFiles();
  };

  const handleReplaceAll = () => {
    if (!searchTerm) return;
    updateContent(content.split(searchTerm).join(replaceTerm));
  };

  const handleDownload = () => {
    if (!activeFile) return;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeFile.name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAiAssist = async (action: 'explain' | 'refactor' | 'edit' | 'summarize') => {
    if (!activeFile) return;
    setAiBusy(true);
    setAiError(null);
    setAiProposal(null);
    try {
      const res = await apiRequest<{ proposal: string }>(`/api/workspace/${activeFile.id}/assist`, {
        method: 'POST',
        body: JSON.stringify({ action, instruction: aiInstruction }),
      });
      setAiProposal(res.proposal);
    } catch (err) {
      setAiError(err instanceof ApiError ? `${err.message} ${err.remediation || ''}` : 'Local model unavailable.');
    } finally {
      setAiBusy(false);
    }
  };

  const applyProposalIfFenced = () => {
    if (!aiProposal) return;
    const match = aiProposal.match(/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/);
    updateContent(match ? match[1] : aiProposal);
    setAiProposal(null);
  };

  return (
    <div className="flex-1 flex flex-col lg:flex-row h-full min-w-0 bg-[var(--mp-bg)] text-[var(--mp-text)] overflow-hidden">
      {/* File Explorer */}
      <div className="w-full lg:w-64 border-b lg:border-b-0 lg:border-r border-[var(--mp-border)] bg-[#0d1424] p-3 flex flex-col gap-3 shrink-0">
        <form onSubmit={handleCreateFile} className="space-y-2">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
              placeholder="app.ts or spec.md"
              aria-label="New workspace filename"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
            />
            <button
              type="submit"
              aria-label="Create workspace file"
              className="p-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white"
            >
              <FilePlus className="w-4 h-4" />
            </button>
          </div>
          <div className="flex gap-1 text-[11px]">
            <button
              type="button"
              onClick={() => setNewMode('code')}
              className={`flex-1 py-1 rounded ${newMode === 'code' ? 'bg-slate-800 text-white' : 'text-slate-400'}`}
            >
              Code
            </button>
            <button
              type="button"
              onClick={() => setNewMode('document')}
              className={`flex-1 py-1 rounded ${newMode === 'document' ? 'bg-slate-800 text-white' : 'text-slate-400'}`}
            >
              Document
            </button>
          </div>
        </form>

        <div className="flex-1 overflow-y-auto space-y-1 max-h-40 lg:max-h-none">
          {files.map((f) => (
            <div
              key={f.id}
              className={`flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-lg text-xs ${
                activeId === f.id ? 'bg-[#3b82f6]/15 text-[#60a5fa]' : 'text-slate-300 hover:bg-slate-800/50'
              }`}
            >
              <button type="button" onClick={() => selectFile(f)} className="flex-1 text-left truncate">
                {f.name}
              </button>
              <button
                type="button"
                onClick={() => handleDelete(f.id)}
                aria-label={`Delete ${f.name}`}
                className="p-1 text-slate-500 hover:text-red-300"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
          {files.length === 0 && <p className="text-xs text-slate-500 px-2 py-4">No workspace files yet.</p>}
        </div>
      </div>

      {/* Main Editor + Preview */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {activeFile ? (
          <>
            {/* Toolbar */}
            <div className="px-4 py-2.5 border-b border-[var(--mp-border)] flex flex-wrap items-center justify-between gap-2 bg-[#111827]/70">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-white">{activeFile.name}</span>
                <span className="text-xs font-mono text-slate-400">{activeFile.mode}</span>
                {saveNote && <span className="text-xs text-emerald-400">{saveNote}</span>}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" onClick={handleUndo} disabled={undoStack.length === 0} aria-label="Undo" className="p-1.5 rounded bg-slate-800 disabled:opacity-40 text-slate-200">
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
                <button type="button" onClick={handleRedo} disabled={redoStack.length === 0} aria-label="Redo" className="p-1.5 rounded bg-slate-800 disabled:opacity-40 text-slate-200">
                  <Redo2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void copyTextSafely(content);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1200);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 text-xs text-slate-200"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 text-xs text-slate-200"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowPreview((p) => !p)}
                  className="px-2.5 py-1 rounded bg-slate-800 text-xs text-slate-200"
                >
                  {showPreview ? 'Hide Preview' : 'Preview'}
                </button>
                <button
                  type="button"
                  onClick={() => handleSave(true)}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded bg-[#3b82f6] hover:bg-[#2563eb] text-xs font-semibold text-white mp-interactive-btn"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Snapshot</span>
                </button>
              </div>
            </div>

            {/* Search & Replace Bar */}
            <div className="px-4 py-2 border-b border-[var(--mp-border)] flex flex-wrap items-center gap-2 bg-[#0b1120] text-xs">
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Find..."
                className="px-2.5 py-1 rounded bg-[#111827] border border-slate-800 text-slate-200"
              />
              <input
                type="text"
                value={replaceTerm}
                onChange={(e) => setReplaceTerm(e.target.value)}
                placeholder="Replace with..."
                className="px-2.5 py-1 rounded bg-[#111827] border border-slate-800 text-slate-200"
              />
              <button
                type="button"
                onClick={handleReplaceAll}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                <Replace className="w-3.5 h-3.5" />
                <span>Replace All</span>
              </button>
            </div>

            {/* Editor + Preview Split */}
            <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 min-h-0 overflow-hidden">
              <textarea
                value={content}
                onChange={(e) => updateContent(e.target.value)}
                aria-label="Workspace editor"
                className="w-full h-full p-4 bg-[#090e1a] text-slate-100 font-mono text-xs leading-relaxed resize-none focus:outline-none border-b lg:border-b-0 lg:border-r border-slate-800"
              />

              {showPreview && (
                <div className="overflow-y-auto p-4 bg-[#0d1424]">
                  {activeFile.mode === 'document' || activeFile.name.endsWith('.md') ? (
                    <div
                      className="moonpro-prose text-sm text-slate-100"
                      dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(content) }}
                    />
                  ) : (
                    <pre className="text-xs font-mono text-slate-300 whitespace-pre-wrap">{content}</pre>
                  )}

                  {activeFile.versionHistory.length > 0 && (
                    <div className="mt-6 pt-4 border-t border-slate-800">
                      <h4 className="text-xs font-semibold text-slate-300 mb-2">Version Snapshots</h4>
                      <div className="space-y-1">
                        {activeFile.versionHistory.map((v, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => updateContent(v.content)}
                            className="w-full text-left px-2.5 py-1.5 rounded bg-[#0b1120] hover:bg-slate-800 text-[11px] text-slate-400 font-mono"
                          >
                            Restore snapshot from {new Date(v.savedAt).toLocaleString()}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Non-destructive AI Workspace Assist Bar */}
            <div className="border-t border-[var(--mp-border)] bg-[#111827] p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={aiInstruction}
                  onChange={(e) => setAiInstruction(e.target.value)}
                  placeholder="Instruction for local AI (e.g., Add input validation or summarize section)..."
                  className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
                />
                <button
                  type="button"
                  disabled={aiBusy}
                  onClick={() => handleAiAssist('explain')}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#60a5fa]" />
                  <span>Explain</span>
                </button>
                <button
                  type="button"
                  disabled={aiBusy}
                  onClick={() => handleAiAssist('refactor')}
                  className="px-3 py-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-xs font-medium text-white"
                >
                  Propose Edit
                </button>
              </div>

              {aiError && <p className="text-xs text-amber-300 mp-alert-enter">{aiError}</p>}
              {aiProposal && (
                <div className="rounded-lg border border-[#3b82f6]/40 bg-[#0b1120] p-3 space-y-2 mp-panel-enter">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#60a5fa]">Proposed AI Output (Review before applying)</span>
                    <div className="flex gap-2">
                      <button type="button" onClick={applyProposalIfFenced} className="px-2.5 py-1 rounded bg-[#3b82f6] text-white font-medium">
                        Apply to Editor
                      </button>
                      <button type="button" onClick={() => setAiProposal(null)} className="px-2.5 py-1 rounded bg-slate-800 text-slate-300">
                        Dismiss
                      </button>
                    </div>
                  </div>
                  <div className="max-h-40 overflow-y-auto moonpro-prose text-xs" dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(aiProposal) }} />
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center p-8 text-sm text-slate-400">
            Create or select a file in the Workspace explorer to start editing code or Markdown documents.
          </div>
        )}
      </div>
    </div>
  );
};
