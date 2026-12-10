import React, { useEffect, useState } from 'react';
import { Cpu, Download, RefreshCw, Save, Shield, Wrench } from 'lucide-react';
import type { BootstrapStage, CapabilitySnapshot, ToolStatusEntry } from '../types/moonpro';
import { apiRequest } from '../utils/api';
import { MoonStudioLogo, MoonStudioWordmark } from './BrandMark';

type EditablePromptVersion = 'moonpro-1.0.0' | 'moonpro-1.0.1';

interface EditablePromptMeta {
  aiVersion?: EditablePromptVersion;
  displayName?: string;
  relativePath?: string;
  content: string;
  versionHash: string;
  loadedAt: string;
  reloadCount: number;
  byteLength: number;
  lineCount: number;
  updatedAt?: string | null;
}

interface AdminOverview {
  snapshot: CapabilitySnapshot;
  tools?: ToolStatusEntry[];
  prompt: EditablePromptMeta;
  prompts?: Record<EditablePromptVersion, EditablePromptMeta>;
  users: Array<{
    id: string;
    email: string;
    username: string;
    display_name: string;
    role: 'user' | 'admin';
    is_active: number;
    created_at: string;
  }>;
  auditLogs: Array<{
    id: string;
    admin_username: string;
    action: string;
    target_type: string;
    target_id: string | null;
    created_at: string;
  }>;
  serverLogs: Array<Record<string, unknown>>;
  storage?: {
    uploadsBytes?: number;
    generatedFilesBytes?: number;
    backupsBytes?: number;
    databaseBytes: number;
    buckets?: Array<{
      label: string;
      relativePath: string;
      fileCount: number;
      totalBytes: number;
    }>;
  };
  backups?: Array<{
    fileName: string;
    sizeBytes: number;
    createdAt: string;
    verified?: boolean;
    integrityOk?: boolean;
  }>;
}

interface AdminViewProps {
  onCapabilityChanged: () => Promise<void>;
}

const ACTIVE_BOOTSTRAP_STAGES: BootstrapStage[] = [
  'idle',
  'checking_local_models',
  'preparing_installation',
  'downloading_model',
  'verifying_model',
  'initializing_engine',
  'testing_model',
];

const PROMPT_TARGETS: Array<{
  id: EditablePromptVersion;
  label: string;
  relativePath: string;
}> = [
  { id: 'moonpro-1.0.0', label: 'MoonPro 1.0.0', relativePath: 'ai/prompt.txt' },
  { id: 'moonpro-1.0.1', label: 'MoonPro 1.0.1', relativePath: 'ai/prompt-1.0.1.txt' },
];

function formatMb(bytes: number): string {
  const safe = Number.isFinite(bytes) ? bytes : 0;
  return (safe / (1024 * 1024)).toFixed(1);
}

export const AdminView: React.FC<AdminViewProps> = ({ onCapabilityChanged }) => {
  const [data, setData] = useState<AdminOverview | null>(null);
  const [activePromptVersion, setActivePromptVersion] = useState<EditablePromptVersion>('moonpro-1.0.0');
  const [promptDrafts, setPromptDrafts] = useState<Record<EditablePromptVersion, string>>({
    'moonpro-1.0.0': '',
    'moonpro-1.0.1': '',
  });
  const [promptDirty, setPromptDirty] = useState<Record<EditablePromptVersion, boolean>>({
    'moonpro-1.0.0': false,
    'moonpro-1.0.1': false,
  });
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [reloadingPrompt, setReloadingPrompt] = useState(false);
  const [customModelUrlInput, setCustomModelUrlInput] = useState('');
  const [customUrlDirty, setCustomUrlDirty] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [installingToolId, setInstallingToolId] = useState<string | null>(null);
  const [checkingToolId, setCheckingToolId] = useState<string | null>(null);
  const [creatingBackup, setCreatingBackup] = useState(false);

  const [regName, setRegName] = useState('');
  const [regProvider, setRegProvider] = useState('llamacpp');
  const [regModality, setRegModality] = useState('text');
  const [regEndpoint, setRegEndpoint] = useState('http://127.0.0.1:18080');

  const syncPromptDraftsFromOverview = (res: AdminOverview, forceVersion?: EditablePromptVersion) => {
    const p100 = res.prompts?.['moonpro-1.0.0']?.content ?? res.prompt?.content ?? '';
    const p101 = res.prompts?.['moonpro-1.0.1']?.content ?? '';
    setPromptDrafts((prev) => ({
      'moonpro-1.0.0':
        forceVersion === 'moonpro-1.0.0' || !promptDirty['moonpro-1.0.0'] || !prev['moonpro-1.0.0']
          ? p100
          : prev['moonpro-1.0.0'],
      'moonpro-1.0.1':
        forceVersion === 'moonpro-1.0.1' || !promptDirty['moonpro-1.0.1'] || !prev['moonpro-1.0.1']
          ? p101
          : prev['moonpro-1.0.1'],
    }));
  };

  const loadOverview = async () => {
    try {
      const res = await apiRequest<AdminOverview>('/api/admin/overview');
      setData(res);
      syncPromptDraftsFromOverview(res);
      if (!customUrlDirty && res.snapshot.modelBootstrap) {
        setCustomModelUrlInput(res.snapshot.modelBootstrap.customModelUrl || '');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load admin console.');
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  const bootstrapStage = data?.snapshot.modelBootstrap?.stage;
  useEffect(() => {
    if (!bootstrapStage || !ACTIVE_BOOTSTRAP_STAGES.includes(bootstrapStage)) {
      return;
    }
    const timer = setInterval(() => {
      void loadOverview();
    }, 2500);
    return () => clearInterval(timer);
  }, [bootstrapStage]);

  const handleSavePrompt = async () => {
    setError(null);
    setSavingPrompt(true);
    const target = PROMPT_TARGETS.find((t) => t.id === activePromptVersion)!;
    try {
      const updated = await apiRequest<{ prompt: EditablePromptMeta; prompts?: Record<EditablePromptVersion, EditablePromptMeta> }>(
        '/api/admin/prompt',
        {
          method: 'PUT',
          body: JSON.stringify({
            aiVersion: activePromptVersion,
            content: promptDrafts[activePromptVersion],
          }),
        }
      );
      setPromptDirty((prev) => ({ ...prev, [activePromptVersion]: false }));
      setPromptDrafts((prev) => ({
        ...prev,
        [activePromptVersion]: updated.prompt.content,
      }));
      setNotice(`Saved ${target.relativePath} and applied to ${target.label}.`);
      setTimeout(() => setNotice(null), 3000);
      const res = await apiRequest<AdminOverview>('/api/admin/overview');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Prompt update failed.');
    } finally {
      setSavingPrompt(false);
    }
  };

  const handleReloadPrompt = async () => {
    setError(null);
    setReloadingPrompt(true);
    const target = PROMPT_TARGETS.find((t) => t.id === activePromptVersion)!;
    try {
      const reloaded = await apiRequest<{ prompt: EditablePromptMeta; prompts?: Record<EditablePromptVersion, EditablePromptMeta> }>(
        '/api/admin/prompt/reload',
        {
          method: 'POST',
          body: JSON.stringify({ aiVersion: activePromptVersion }),
        }
      );
      setPromptDirty((prev) => ({ ...prev, [activePromptVersion]: false }));
      setPromptDrafts((prev) => ({
        ...prev,
        [activePromptVersion]: reloaded.prompt.content,
      }));
      const res = await apiRequest<AdminOverview>('/api/admin/overview');
      setData(res);
      setNotice(`Reloaded ${target.relativePath} from disk.`);
      setTimeout(() => setNotice(null), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Prompt reload failed.');
    } finally {
      setReloadingPrompt(false);
    }
  };

  const handleSaveCustomModelUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/models/bootstrap/config', {
        method: 'PATCH',
        body: JSON.stringify({ customModelUrl: customModelUrlInput.trim() }),
      });
      setCustomUrlDirty(false);
      setNotice(
        customModelUrlInput.trim()
          ? 'Custom model source URL saved.'
          : 'Cleared custom URL — default Qwen3-0.6B-Q8_0.gguf source active.'
      );
      setTimeout(() => setNotice(null), 3000);
      await loadOverview();
      await onCapabilityChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update custom model URL.');
    }
  };

  const handleRetryBootstrap = async () => {
    setError(null);
    try {
      await apiRequest('/api/admin/models/bootstrap/retry', { method: 'POST' });
      setNotice('Automatic model bootstrap initiated.');
      setTimeout(() => setNotice(null), 2500);
      await loadOverview();
      await onCapabilityChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start model bootstrap.');
    }
  };

  const handleVersionStatus = async (versionId: string, status: string) => {
    await apiRequest(`/api/admin/versions/${versionId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await loadOverview();
    await onCapabilityChanged();
  };

  const handleToggleCapability = async (capId: string, currentlyDisabled: boolean) => {
    await apiRequest(`/api/admin/capabilities/${capId}`, {
      method: 'PATCH',
      body: JSON.stringify({ adminDisabled: !currentlyDisabled }),
    });
    await loadOverview();
    await onCapabilityChanged();
  };

  const handleHealthCheckTool = async (toolId: string) => {
    setError(null);
    setCheckingToolId(toolId);
    try {
      await apiRequest(`/api/admin/tools/${toolId}/health`, { method: 'POST' });
      setNotice('Tool health check updated.');
      setTimeout(() => setNotice(null), 2000);
      await loadOverview();
      await onCapabilityChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Health check failed.');
    } finally {
      setCheckingToolId(null);
    }
  };

  const handleInstallTool = async (toolId: string) => {
    setError(null);
    setInstallingToolId(toolId);
    try {
      await apiRequest(`/api/admin/tools/${toolId}/install`, { method: 'POST' });
      setNotice('Tool dependencies verified and installed.');
      setTimeout(() => setNotice(null), 3000);
      await loadOverview();
      await onCapabilityChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tool installation failed.');
    } finally {
      setInstallingToolId(null);
    }
  };

  const handleToggleTool = async (toolId: string, currentlyEnabled: boolean) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/tools/${toolId}/toggle`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !currentlyEnabled }),
      });
      await loadOverview();
      await onCapabilityChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to toggle tool.');
    }
  };

  const handleToggleUserActive = async (userId: string, currentlyActive: boolean) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !currentlyActive }),
      });
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update user.');
    }
  };

  const handleRegisterModel = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/models/register', {
        method: 'POST',
        body: JSON.stringify({
          name: regName,
          provider: regProvider,
          modality: regModality,
          endpointUrl: regEndpoint,
        }),
      });
      setRegName('');
      await loadOverview();
      await onCapabilityChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register local model.');
    }
  };

  const handleCreateBackup = async () => {
    setError(null);
    setCreatingBackup(true);
    try {
      await apiRequest('/api/admin/backups', { method: 'POST' });
      setNotice('Verified SQLite database backup created.');
      setTimeout(() => setNotice(null), 2500);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup creation failed.');
    } finally {
      setCreatingBackup(false);
    }
  };

  if (!data) {
    return (
      <div className="flex-1 p-8 text-sm text-slate-400">
        {error ? <p className="text-red-400">{error}</p> : 'Loading Administrator Console...'}
      </div>
    );
  }

  const hw = data.snapshot.hardware;
  const bootstrap = data.snapshot.modelBootstrap;
  const isBootstrapActive = Boolean(bootstrap && ACTIVE_BOOTSTRAP_STAGES.includes(bootstrap.stage));

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-[var(--mp-bg)] text-[var(--mp-text)]">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--mp-border)] pb-4">
          <div className="flex items-center gap-3">
            <MoonStudioLogo size="sm" />
            <div>
              <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
                <Shield className="w-5 h-5 text-[#60a5fa] shrink-0" />
                <span>
                  <MoonStudioWordmark /> Administration
                </span>
              </h1>
              <p className="text-xs text-slate-400 mt-0.5">
                Manage local AI installation, MoonPro 1.0.0 & 1.0.1 system prompts, local models, version entitlements, capabilities, and users.
              </p>
            </div>
          </div>
          {notice && <span className="text-xs text-emerald-400 mp-alert-enter">{notice}</span>}
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300 mp-alert-enter">
            {error}
          </div>
        )}

        {/* Hardware & Storage Telemetry */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-4 mp-card-hover">
            <div className="text-xs text-slate-400">CPU</div>
            <div className="mt-1 text-sm font-semibold text-white tabular-nums">{hw.cpuCores} Cores ({hw.arch})</div>
            <div className="text-[11px] text-slate-400 truncate mt-0.5">{hw.cpuModel}</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-4 mp-card-hover">
            <div className="text-xs text-slate-400">Memory (RAM)</div>
            <div className="mt-1 text-sm font-semibold text-white tabular-nums">
              {hw.freeRamMb} MB free / {hw.totalRamMb} MB
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">{hw.usedRamPercent}% in use</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-4 mp-card-hover">
            <div className="text-xs text-slate-400">Accelerator / GPU</div>
            <div className="mt-1 text-sm font-semibold text-white">
              {hw.gpu.available ? hw.gpu.name : 'CPU-Only Host'}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">{hw.gpu.details}</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-4 mp-card-hover">
            <div className="text-xs text-slate-400">Disk & Toolchains</div>
            <div className="mt-1 text-sm font-semibold text-white tabular-nums">
              {hw.diskAvailableMb ? `${Math.round(hw.diskAvailableMb / 1024)} GB free` : 'Unknown'}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
              ffmpeg {hw.binaries.ffmpeg ? 'ready' : 'missing'} · OCR {hw.binaries.tesseract ? 'ready' : 'missing'} · Python {hw.binaries.python3 ? 'ready' : 'missing'} · llama.cpp {hw.binaries.llamaServer ? 'ready' : 'offline'}
            </div>
          </div>
        </div>

        {/* Automatic Local AI Model Bootstrap */}
        {bootstrap && (
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-[#60a5fa]" />
                  <span>Automatic Local AI Model Installation & Inference Engine</span>
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Default repository: <code className="text-[#60a5fa]">{bootstrap.defaultModelRepository}</code>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`px-2.5 py-1 rounded-md text-xs font-mono ${
                    bootstrap.stage === 'ready'
                      ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                      : isBootstrapActive
                        ? 'bg-[#3b82f6]/15 text-[#60a5fa] border border-[#3b82f6]/30'
                        : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                  }`}
                >
                  {bootstrap.stageLabel}
                </span>
                <button
                  type="button"
                  onClick={handleRetryBootstrap}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-xs font-semibold text-white mp-interactive-btn"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isBootstrapActive ? 'animate-spin' : ''}`} />
                  <span>{isBootstrapActive ? 'Running...' : 'Retry / Verify Model'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded-lg border border-slate-800 bg-[#0b1120] p-3">
                <div className="text-slate-400">Active Model</div>
                <div className="mt-1 font-semibold text-white truncate">
                  {bootstrap.activeModelName || 'Qwen3-0.6B-Q8_0 (Default)'}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-400 truncate">
                  {bootstrap.modelPath || 'ai/models/Qwen3-0.6B-Q8_0.gguf'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0b1120] p-3">
                <div className="text-slate-400">Inference Engine</div>
                <div className={`mt-1 font-semibold ${bootstrap.engineOnline ? 'text-emerald-400' : 'text-amber-300'}`}>
                  {bootstrap.engineOnline ? 'Online (127.0.0.1 loopback verified)' : 'Not Verified / Offline'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400">
                  {bootstrap.lastTestedAt ? `Tested ${new Date(bootstrap.lastTestedAt).toLocaleTimeString()}` : 'Pending health test'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0b1120] p-3">
                <div className="text-slate-400">Download & Source Mode</div>
                <div className="mt-1 font-semibold text-white">
                  {bootstrap.usingDefaultUrl ? 'Default Qwen3-0.6B-Q8_0.gguf' : 'Custom Admin GGUF URL'}
                </div>
                <div className="mt-0.5 font-mono tabular-nums text-[11px] text-slate-400">
                  {bootstrap.totalBytes > 0
                    ? `${formatMb(bootstrap.downloadedBytes)} / ${formatMb(bootstrap.totalBytes)} MB (${bootstrap.progressPercent}%)`
                    : `${bootstrap.progressPercent}%`}
                </div>
              </div>
            </div>

            {(isBootstrapActive || bootstrap.stage === 'downloading_model') && (
              <div className="space-y-1">
                <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full mp-progress-fill mp-progress-active"
                    style={{ width: `${Math.max(4, bootstrap.progressPercent)}%` }}
                  />
                </div>
              </div>
            )}

            {bootstrap.errorMessage && (
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
                <div className="font-semibold">{bootstrap.errorMessage}</div>
                {bootstrap.remediation && <div className="mt-1 text-amber-300/90">{bootstrap.remediation}</div>}
              </div>
            )}

            <form onSubmit={handleSaveCustomModelUrl} className="flex flex-col sm:flex-row gap-2 text-xs">
              <input
                type="text"
                value={customModelUrlInput}
                onChange={(e) => {
                  setCustomModelUrlInput(e.target.value);
                  setCustomUrlDirty(true);
                }}
                placeholder="Optional custom GGUF URL (leave empty to automatically use default Qwen3-0.6B-Q8_0.gguf)"
                aria-label="Custom GGUF model URL"
                className="flex-1 px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-white font-mono"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-medium shrink-0 mp-interactive-btn"
              >
                <Download className="w-3.5 h-3.5 text-[#60a5fa]" />
                <span>Save Model Source</span>
              </button>
            </form>
          </div>
        )}

        {/* System Prompt Management (ai/prompt.txt & ai/prompt-1.0.1.txt) */}
        {(() => {
          const activeTarget = PROMPT_TARGETS.find((t) => t.id === activePromptVersion)!;
          const activePromptMeta =
            data.prompts?.[activePromptVersion] ||
            (activePromptVersion === 'moonpro-1.0.0' ? data.prompt : undefined);
          const currentDraft = promptDrafts[activePromptVersion] ?? '';
          const draftBytes = new TextEncoder().encode(currentDraft).length;
          const draftLines = currentDraft ? currentDraft.split('\n').length : 0;
          const isDirty = promptDirty[activePromptVersion];

          return (
            <div id="admin-prompt-editor" className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-3.5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-base font-semibold text-white">
                      System Prompts ({activeTarget.relativePath})
                    </h2>
                    {isDirty && (
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[11px] font-medium text-amber-300">
                        Unsaved changes
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400">
                    Changes saved here write directly to <code className="text-[#60a5fa]">{activeTarget.relativePath}</code>, and direct file edits on disk auto-reload automatically.
                  </p>
                  {activePromptMeta && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 font-mono tabular-nums">
                      <span>Version: {activeTarget.label}</span>
                      <span>Hash: {activePromptMeta.versionHash}</span>
                      <span>{draftLines} lines</span>
                      <span>{draftBytes} B</span>
                      <span>Reloads: {activePromptMeta.reloadCount}</span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="tablist"
                    aria-label="Select AI version prompt file"
                    className="inline-flex rounded-lg border border-slate-700 bg-[#0b1120] p-1 gap-1"
                  >
                    {PROMPT_TARGETS.map((target) => {
                      const selected = activePromptVersion === target.id;
                      const dirty = promptDirty[target.id];
                      return (
                        <button
                          key={target.id}
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          onClick={() => setActivePromptVersion(target.id)}
                          className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors flex items-center gap-1.5 ${
                            selected
                              ? 'bg-[#3b82f6] text-white'
                              : 'text-slate-300 hover:text-white hover:bg-slate-800'
                          }`}
                        >
                          <span>{target.label}</span>
                          {dirty && (
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${selected ? 'bg-white' : 'bg-amber-400'}`}
                              aria-label="Unsaved changes"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    disabled={reloadingPrompt}
                    onClick={() => void handleReloadPrompt()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-xs text-white mp-interactive-btn"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${reloadingPrompt ? 'animate-spin' : ''}`} />
                    <span>Reload Disk</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingPrompt}
                    onClick={() => void handleSavePrompt()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-50 text-xs font-semibold text-white mp-interactive-btn"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingPrompt ? 'Saving...' : 'Save & Apply'}</span>
                  </button>
                </div>
              </div>

              <textarea
                rows={11}
                value={currentDraft}
                onChange={(e) => {
                  const val = e.target.value;
                  setPromptDrafts((prev) => ({ ...prev, [activePromptVersion]: val }));
                  setPromptDirty((prev) => ({ ...prev, [activePromptVersion]: true }));
                }}
                aria-label={`System prompt ${activeTarget.relativePath} content`}
                className="w-full p-3 rounded-lg bg-[#0b1120] border border-slate-700 focus:border-[#3b82f6] focus:outline-none font-mono text-xs text-slate-200 leading-relaxed"
              />
            </div>
          );
        })()}

        {/* Version Entitlements & Capability Overrides */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-3">
            <h2 className="font-display text-base font-semibold text-white">Product Version Entitlements</h2>
            <div className="space-y-2.5">
              {data.snapshot.versions.map((v) => (
                <div key={v.versionId} className="p-3 rounded-lg bg-[#0b1120] border border-slate-800 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="font-semibold text-white">{v.displayName}</div>
                    <div className="text-slate-400 font-mono">{v.badgeLabel}</div>
                  </div>
                  <select
                    value={v.status}
                    onChange={(e) => handleVersionStatus(v.versionId, e.target.value)}
                    aria-label={`Set status for ${v.displayName}`}
                    className="px-2.5 py-1.5 rounded bg-[#111827] border border-slate-700 text-white"
                  >
                    <option value="available">Available</option>
                    <option value="locked">Locked</option>
                    <option value="coming_soon">Coming soon</option>
                    <option value="disabled_by_admin">Disabled</option>
                  </select>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-3">
            <h2 className="font-display text-base font-semibold text-white">Register Local Model Adapter</h2>
            <form onSubmit={handleRegisterModel} className="space-y-2.5 text-xs">
              <input
                type="text"
                required
                value={regName}
                onChange={(e) => setRegName(e.target.value)}
                placeholder="Model name (e.g., qwen3-0.6b-q8_0)"
                className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-white"
              />
              <div className="grid grid-cols-2 gap-2">
                <select value={regProvider} onChange={(e) => setRegProvider(e.target.value)} className="px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-white">
                  <option value="llamacpp">llama.cpp</option>
                  <option value="ollama">Ollama</option>
                  <option value="vision">Vision Engine</option>
                </select>
                <select value={regModality} onChange={(e) => setRegModality(e.target.value)} className="px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-white">
                  <option value="text">Text</option>
                  <option value="vision">Vision</option>
                  <option value="embedding">Embedding</option>
                </select>
              </div>
              <input
                type="text"
                value={regEndpoint}
                onChange={(e) => setRegEndpoint(e.target.value)}
                placeholder="http://127.0.0.1:18080"
                className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-white font-mono"
              />
              <button type="submit" className="w-full py-2 rounded-lg bg-[#3b82f6] text-white font-semibold mp-interactive-btn">
                Register Private Endpoint
              </button>
            </form>
          </div>
        </div>

        {/* Tool Ecosystem & Dependency Manager */}
        {data.tools && data.tools.length > 0 && (
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
                  <Wrench className="w-4 h-4 text-[#60a5fa]" />
                  <span>AI Tool Ecosystem & Dependency Manager</span>
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Inspect verified packages, run live health checks, install OS dependencies, or toggle user tool access.
                </p>
              </div>
              <span className="font-mono text-xs text-slate-400">
                {data.tools.filter((t) => t.runtimeStatus === 'available').length} / {data.tools.length} active
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              {data.tools.map((tool) => {
                const isDisabled = tool.runtimeStatus === 'disabled';
                const isAvailable = tool.runtimeStatus === 'available';
                const canInstall = tool.canAdminInstall && tool.installStatus !== 'installed';
                return (
                  <div key={tool.id} className="rounded-lg border border-slate-800 bg-[#0b1120] p-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-semibold text-white truncate">{tool.displayName}</div>
                        <div className="font-mono text-[10px] text-slate-400 mt-0.5 truncate">
                          {tool.installationSource}
                        </div>
                      </div>
                      <span
                        className={`font-mono text-[11px] px-2 py-0.5 rounded shrink-0 ${
                          isAvailable
                            ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                            : isDisabled
                              ? 'bg-slate-800 text-slate-400 border border-slate-700'
                              : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                        }`}
                      >
                        {tool.runtimeStatus}
                      </span>
                    </div>

                    <p className="text-[11px] text-slate-300 leading-snug">{tool.reason || tool.adminDescription}</p>
                    {tool.errorMessage && <p className="text-[11px] text-red-300">{tool.errorMessage}</p>}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
                      <span className="font-mono text-[10px] text-slate-500">
                        {tool.lastHealthCheck ? `Checked ${new Date(tool.lastHealthCheck).toLocaleTimeString()}` : ''}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={checkingToolId === tool.id}
                          onClick={() => void handleHealthCheckTool(tool.id)}
                          className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 mp-interactive-btn"
                        >
                          {checkingToolId === tool.id ? 'Checking...' : 'Health Check'}
                        </button>
                        {canInstall && (
                          <button
                            type="button"
                            disabled={installingToolId === tool.id}
                            onClick={() => void handleInstallTool(tool.id)}
                            className="px-2.5 py-1 rounded bg-[#3b82f6] hover:bg-[#2563eb] text-white font-medium mp-interactive-btn"
                          >
                            {installingToolId === tool.id ? 'Installing...' : 'Install'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleToggleTool(tool.id, !isDisabled)}
                          className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 mp-interactive-btn"
                        >
                          {isDisabled ? 'Enable' : 'Disable'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Capability Matrix & Users */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-3">
            <h2 className="font-display text-base font-semibold text-white">Capability Registry Controls</h2>
            <div className="space-y-1.5 max-h-72 overflow-y-auto text-xs">
              {data.snapshot.capabilities.map((c) => {
                const disabled = c.status === 'disabled_by_admin';
                return (
                  <div key={c.id} className="p-2.5 rounded-lg bg-[#0b1120] border border-slate-800 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-white truncate">{c.name}</div>
                      <div className="font-mono text-[11px] text-slate-400">{c.status}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleCapability(c.id, disabled)}
                      className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 shrink-0 mp-interactive-btn"
                    >
                      {disabled ? 'Enable' : 'Disable'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-3">
            <h2 className="font-display text-base font-semibold text-white">Users & Audit Trail</h2>
            <div className="space-y-1.5 max-h-36 overflow-y-auto text-xs">
              {data.users.map((u) => (
                <div key={u.id} className="p-2.5 rounded-lg bg-[#0b1120] border border-slate-800 flex items-center justify-between">
                  <div>
                    <span className="font-semibold text-white">{u.username}</span>
                    <span className="ml-2 text-slate-400">{u.email} · {u.role}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleUserActive(u.id, Boolean(u.is_active))}
                    className="px-2 py-1 rounded bg-slate-800 text-slate-200 mp-interactive-btn"
                  >
                    {u.is_active ? 'Disable' : 'Activate'}
                  </button>
                </div>
              ))}
            </div>

            <div className="pt-2 border-t border-slate-800">
              <div className="text-xs font-semibold text-slate-300 mb-1.5">Recent Admin Actions</div>
              <div className="space-y-1 max-h-32 overflow-y-auto font-mono text-[11px] text-slate-400">
                {data.auditLogs.map((log) => (
                  <div key={log.id}>
                    {log.created_at} · {log.admin_username} · {log.action} ({log.target_type})
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Persistent Storage & Verified SQLite Backups */}
        {data.storage && (() => {
          const findBucketBytes = (label: string, fallback?: number) => {
            const found = data.storage?.buckets?.find((b) => b.label === label);
            return found ? found.totalBytes : fallback ?? 0;
          };
          const uploadsBytes = findBucketBytes('Uploads', data.storage.uploadsBytes);
          const generatedFilesBytes = findBucketBytes('Generated Files', data.storage.generatedFilesBytes);
          const backupsBytes = findBucketBytes('Database Backups', data.storage.backupsBytes);

          return (
            <div className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">Persistent Storage & Verified Backups</h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    SQLite WAL database ({formatMb(data.storage.databaseBytes)} MB) · Uploads ({formatMb(uploadsBytes)} MB) · Generated Files ({formatMb(generatedFilesBytes)} MB) · Backups ({formatMb(backupsBytes)} MB)
                  </p>
                </div>
                <button
                  type="button"
                  disabled={creatingBackup}
                  onClick={() => void handleCreateBackup()}
                  className="px-3.5 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-50 text-xs font-semibold text-white mp-interactive-btn"
                >
                  {creatingBackup ? 'Creating Backup...' : 'Create Backup Now'}
                </button>
              </div>
              {data.backups && data.backups.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                  {data.backups.slice(0, 6).map((b) => {
                    const isVerified = b.verified ?? b.integrityOk ?? true;
                    return (
                      <div key={b.fileName} className="p-2.5 rounded-lg bg-[#0b1120] border border-slate-800 font-mono text-[11px] flex items-center justify-between gap-2">
                        <span className="truncate text-slate-200">{b.fileName}</span>
                        <span className={isVerified ? 'text-emerald-400 shrink-0' : 'text-red-400 shrink-0'}>
                          {isVerified ? `${formatMb(b.sizeBytes)} MB` : 'Corrupt'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
};
