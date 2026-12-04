import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  Check,
  Copy,
  Download,
  KeyRound,
  Plus,
  ShieldAlert,
  Sliders,
  Trash2,
  UserX,
  X,
} from 'lucide-react';
import type {
  AiMode,
  ApiKeyQuota,
  ApiKeyRecord,
  CapabilitySnapshot,
  MemoryRecord,
  UserProfile,
  UserSettings,
} from '../types/moonpro';
import { apiRequest, downloadAuthenticatedFile } from '../utils/api';
import { copyTextSafely } from '../utils/clipboard';
import { ModelSelector } from './ModelSelector';

interface SettingsViewProps {
  user: UserProfile;
  settings: UserSettings | null;
  snapshot: CapabilitySnapshot | null;
  onSettingsUpdated: () => Promise<void>;
  onAccountDeleted: () => void;
}

type SettingsTab = 'general' | 'memory' | 'developer' | 'account';

function formatDateLabel(raw: string | null | undefined, emptyLabel = 'Never used'): string {
  if (!raw) return emptyLabel;
  const parsed = new Date(raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  settings,
  snapshot,
  onSettingsUpdated,
  onAccountDeleted,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');

  const [theme, setTheme] = useState<'dark' | 'light'>(settings?.theme || 'dark');
  const [language, setLanguage] = useState(settings?.language || 'en');
  const [preferredModelId, setPreferredModelId] = useState(settings?.preferredModelId || '');
  const [aiVersion, setAiVersion] = useState(settings?.aiVersion || 'moonpro-1.0.0');
  const [aiMode, setAiMode] = useState<AiMode>(settings?.aiMode === 'thinking' ? 'thinking' : 'fast');
  const [memoryEnabled, setMemoryEnabled] = useState(settings?.memoryEnabled ?? true);
  const [memoryPrivacyMode, setMemoryPrivacyMode] = useState(settings?.memoryPrivacyMode || 'standard');
  const [voiceInputEnabled, setVoiceInputEnabled] = useState(settings?.voiceInputEnabled ?? true);
  const [voiceTtsEnabled, setVoiceTtsEnabled] = useState(settings?.voiceTtsEnabled ?? false);
  const [conversationPrivacy, setConversationPrivacy] = useState(settings?.conversationPrivacy || 'private');
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [memQuery, setMemQuery] = useState('');
  const [newMemContent, setNewMemContent] = useState('');
  const [newMemCategory, setNewMemCategory] = useState('preference');

  // Developer API Keys state
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [quota, setQuota] = useState<ApiKeyQuota>({ used: 0, max: 20, remaining: 20 });
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [apiKeyError, setApiKeyError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Custom MoonPro Modals for API Keys (never native browser prompt/alert/confirm)
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [creatingKey, setCreatingKey] = useState(false);

  const [secretModalKey, setSecretModalKey] = useState<{ name: string; rawKey: string } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  const [confirmAction, setConfirmAction] = useState<{
    type: 'revoke' | 'delete';
    key: ApiKeyRecord;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const [deletePassword, setDeletePassword] = useState('');
  const [accountError, setAccountError] = useState<string | null>(null);

  const loadMemories = async () => {
    const mRes = await apiRequest<{ memories: MemoryRecord[] }>(`/api/memories?q=${encodeURIComponent(memQuery)}`);
    setMemories(mRes.memories);
  };

  const loadApiKeys = async () => {
    const kRes = await apiRequest<{ apiKeys: ApiKeyRecord[]; quota: ApiKeyQuota }>(
      `/api/settings/api-keys${includeDeleted ? '?includeDeleted=1' : ''}`
    );
    setApiKeys(kRes.apiKeys);
    setQuota(kRes.quota);
  };

  useEffect(() => {
    void loadMemories();
  }, [memQuery]);

  useEffect(() => {
    void loadApiKeys();
  }, [includeDeleted]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        theme,
        language,
        preferredModelId: preferredModelId || null,
        aiVersion,
        aiMode,
        memoryEnabled,
        memoryPrivacyMode,
        voiceInputEnabled,
        voiceTtsEnabled,
        conversationPrivacy,
      }),
    });
    setSaveNotice('Settings saved.');
    setTimeout(() => setSaveNotice(null), 2000);
    await onSettingsUpdated();
  };

  const handleCreateMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemContent.trim()) return;
    await apiRequest('/api/memories', {
      method: 'POST',
      body: JSON.stringify({ content: newMemContent.trim(), category: newMemCategory }),
    });
    setNewMemContent('');
    await loadMemories();
  };

  const handleToggleMemory = async (m: MemoryRecord) => {
    await apiRequest(`/api/memories/${m.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: !m.isActive }),
    });
    await loadMemories();
  };

  const handleDeleteMemory = async (id: string) => {
    await apiRequest(`/api/memories/${id}`, { method: 'DELETE' });
    await loadMemories();
  };

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setApiKeyError(null);
    setCreatingKey(true);
    try {
      const label = newKeyName.trim() || 'Developer Key';
      const res = await apiRequest<{ apiKey: { id: string; name: string; rawKey: string }; quota: ApiKeyQuota }>(
        '/api/settings/api-keys',
        {
          method: 'POST',
          body: JSON.stringify({ name: label }),
        }
      );
      setNewKeyName('');
      setCreateModalOpen(false);
      setCopiedSecret(false);
      setSecretModalKey({ name: res.apiKey.name, rawKey: res.apiKey.rawKey });
      setQuota(res.quota);
      await loadApiKeys();
    } catch (err) {
      setApiKeyError(err instanceof Error ? err.message : 'Unable to create API key.');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleExecuteConfirmAction = async () => {
    if (!confirmAction) return;
    setConfirmBusy(true);
    setApiKeyError(null);
    try {
      if (confirmAction.type === 'revoke') {
        await apiRequest(`/api/settings/api-keys/${confirmAction.key.id}/revoke`, { method: 'POST' });
      } else {
        await apiRequest(`/api/settings/api-keys/${confirmAction.key.id}`, { method: 'DELETE' });
      }
      setConfirmAction(null);
      await loadApiKeys();
    } catch (err) {
      setApiKeyError(err instanceof Error ? err.message : 'API key action failed.');
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountError(null);
    try {
      await apiRequest('/api/settings/account', {
        method: 'DELETE',
        body: JSON.stringify({ password: deletePassword }),
      });
      onAccountDeleted();
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Unable to delete account.');
    }
  };

  const isLimitReached = quota.used >= quota.max;
  const quotaPct = Math.min(100, Math.round((quota.used / Math.max(1, quota.max)) * 100));

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-[var(--mp-bg)] text-[var(--mp-text)]">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="border-b border-[var(--mp-border)] pb-4">
          <h1 className="font-display text-2xl font-bold text-white">Settings & Developer Workspace</h1>
          <p className="text-xs text-slate-400 mt-1">
            Signed in as {user.displayName} ({user.email}) · Role: {user.role}
          </p>
        </div>

        {/* Clean Tab Bar */}
        <div role="tablist" aria-label="Settings sections" className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
          {[
            { id: 'general', label: 'General', icon: Sliders },
            { id: 'memory', label: 'Memory', icon: Brain },
            { id: 'developer', label: 'Developer · API Keys', icon: KeyRound },
            { id: 'account', label: 'Account', icon: UserX },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                data-testid={`settings-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id as SettingsTab)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors mp-interactive-btn ${
                  active
                    ? 'bg-[#3b82f6] text-white'
                    : 'bg-[#111827] border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* General Preferences */}
        {activeTab === 'general' && (
          <form onSubmit={handleSaveSettings} className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-5 mp-view-enter">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-white">Appearance, Model & Privacy Preferences</h2>
              {saveNotice && <span className="text-xs text-emerald-400">{saveNotice}</span>}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              <div>
                <label htmlFor="set-theme" className="block text-slate-300 mb-1">Appearance Theme</label>
                <select
                  id="set-theme"
                  value={theme}
                  onChange={(e) => setTheme(e.target.value as 'dark' | 'light')}
                  className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-white"
                >
                  <option value="dark">Dark Navy (Default)</option>
                  <option value="light">Light Slate</option>
                </select>
              </div>

              <div>
                <label htmlFor="set-lang" className="block text-slate-300 mb-1">Interface Language</label>
                <select
                  id="set-lang"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-white"
                >
                  <option value="en">English</option>
                  <option value="vi">Tiếng Việt</option>
                  <option value="fr">Français</option>
                  <option value="de">Deutsch</option>
                  <option value="ja">日本語</option>
                </select>
              </div>

              <div>
                <label htmlFor="set-ai-version" className="block text-slate-300 mb-1">Default AI Version</label>
                <ModelSelector
                  id="set-ai-version"
                  ariaLabel="Default AI Version"
                  aiVersions={snapshot?.aiVersions}
                  selectedAiVersion={aiVersion}
                  onSelectAiVersion={setAiVersion}
                  models={(snapshot?.models || []).filter((m) => m.modality === 'text' || m.modality === 'vision')}
                  bootstrap={snapshot?.modelBootstrap}
                  fullWidth
                />
              </div>

              <div>
                <label htmlFor="set-model" className="block text-slate-300 mb-1">Preferred Local Engine</label>
                <ModelSelector
                  id="set-model"
                  ariaLabel="Preferred Local Engine"
                  models={(snapshot?.models || []).filter((m) => m.modality === 'text' || m.modality === 'vision')}
                  selectedModelId={preferredModelId}
                  onSelectModelId={setPreferredModelId}
                  bootstrap={snapshot?.modelBootstrap}
                  allowAutoOption
                  autoLabel="Auto-select best available"
                  fullWidth
                />
              </div>

              <div>
                <label htmlFor="set-privacy" className="block text-slate-300 mb-1">Conversation Privacy</label>
                <select
                  id="set-privacy"
                  value={conversationPrivacy}
                  onChange={(e) => setConversationPrivacy(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-white"
                >
                  <option value="private">Private (Never train or share)</option>
                  <option value="ephemeral">Ephemeral session preference</option>
                </select>
              </div>

              <div>
                <label htmlFor="set-mem-priv" className="block text-slate-300 mb-1">Memory Privacy Mode</label>
                <select
                  id="set-mem-priv"
                  value={memoryPrivacyMode}
                  onChange={(e) => setMemoryPrivacyMode(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-white"
                >
                  <option value="standard">Standard User-Controlled</option>
                  <option value="strict">Strict (Manual memories only)</option>
                </select>
              </div>

              <div>
                <span className="block text-slate-300 mb-1">Default AI Response Mode</span>
                <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-[#0b1120] border border-slate-700 p-1">
                  {(['fast', 'thinking'] as const).map((modeOption) => (
                    <button
                      key={modeOption}
                      type="button"
                      onClick={() => setAiMode(modeOption)}
                      className={`px-2.5 py-1.5 rounded-md text-xs font-medium capitalize transition-colors ${
                        aiMode === modeOption
                          ? 'bg-[#3b82f6] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {modeOption === 'fast' ? 'Fast' : 'Thinking'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col justify-end gap-2">
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={memoryEnabled} onChange={(e) => setMemoryEnabled(e.target.checked)} />
                  <span>Enable Persistent Memory</span>
                </label>
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={voiceInputEnabled} onChange={(e) => setVoiceInputEnabled(e.target.checked)} />
                  <span>Voice Input Enabled</span>
                </label>
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={voiceTtsEnabled} onChange={(e) => setVoiceTtsEnabled(e.target.checked)} />
                  <span>Spoken TTS Responses</span>
                </label>
              </div>
            </div>

            <button type="submit" className="px-4 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold mp-interactive-btn">
              Save Preferences
            </button>
          </form>
        )}

        {/* Persistent Memory Manager */}
        {activeTab === 'memory' && (
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-4 mp-view-enter">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="font-display text-lg font-semibold text-white flex items-center gap-2">
                <Brain className="w-4 h-4 text-[#60a5fa]" />
                <span>Persistent Memory</span>
              </h2>
              <input
                type="search"
                value={memQuery}
                onChange={(e) => setMemQuery(e.target.value)}
                placeholder="Search memories..."
                className="px-3 py-1.5 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
              />
            </div>

            <form onSubmit={handleCreateMemory} className="flex flex-col sm:flex-row gap-2">
              <select
                value={newMemCategory}
                onChange={(e) => setNewMemCategory(e.target.value)}
                className="px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
              >
                <option value="preference">Preference</option>
                <option value="context">Context</option>
                <option value="coding">Coding Style</option>
              </select>
              <input
                type="text"
                value={newMemContent}
                onChange={(e) => setNewMemContent(e.target.value)}
                placeholder="Add memory note (e.g., Prefer TypeScript strict mode and concise explanations)..."
                className="flex-1 px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
              />
              <button type="submit" className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg bg-[#3b82f6] text-white text-xs font-semibold">
                <Plus className="w-3.5 h-3.5" />
                <span>Add Memory</span>
              </button>
            </form>

            <div className="space-y-2 max-h-72 overflow-y-auto">
              {memories.length === 0 ? (
                <p className="text-xs text-slate-500">No memories stored.</p>
              ) : (
                memories.map((m) => (
                  <div key={m.id} className="p-3 rounded-lg bg-[#0b1120] border border-slate-800 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <span className="font-mono text-[10px] text-[#60a5fa] mr-2">{m.category}</span>
                      <span className={m.isActive ? 'text-slate-200' : 'text-slate-500 line-through'}>{m.content}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button type="button" onClick={() => handleToggleMemory(m)} className="text-slate-400 hover:text-white">
                        {m.isActive ? 'Disable' : 'Enable'}
                      </button>
                      <button type="button" onClick={() => handleDeleteMemory(m.id)} aria-label="Delete memory" className="text-slate-400 hover:text-red-300">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Developer -> Persistent API Keys */}
        {activeTab === 'developer' && (
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-5 mp-view-enter">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-white flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-[#60a5fa]" />
                  <span>API Keys</span>
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Persistent developer tokens for <code className="text-slate-300">/api/v1</code> stored securely with SHA-256 hashing. Keys survive server restarts.
                </p>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div
                  data-testid="api-keys-counter"
                  className="px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0b1120] text-xs font-mono tabular-nums text-slate-200"
                >
                  {quota.used} / {quota.max} keys used
                </div>
                <button
                  type="button"
                  disabled={isLimitReached}
                  onClick={() => {
                    setApiKeyError(null);
                    setNewKeyName('');
                    setCreateModalOpen(true);
                  }}
                  data-testid="open-create-apikey-modal"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed text-white text-xs font-semibold mp-interactive-btn"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Create API Key</span>
                </button>
              </div>
            </div>

            {/* Quota progress bar */}
            <div className="space-y-1.5">
              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    isLimitReached ? 'bg-amber-500' : 'bg-[#3b82f6]'
                  }`}
                  style={{ width: `${quotaPct}%` }}
                />
              </div>
              {isLimitReached && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 flex items-center gap-2 mp-alert-enter"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
                  <span>You have reached the maximum of 20 API keys. Delete an unused or revoked key to create a new one.</span>
                </div>
              )}
            </div>

            {apiKeyError && (
              <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200 mp-alert-enter">
                {apiKeyError}
              </div>
            )}

            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>{apiKeys.length === 0 ? 'No API keys created yet.' : `${apiKeys.length} key record(s) displayed`}</span>
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
                <input
                  type="checkbox"
                  checked={includeDeleted}
                  onChange={(e) => setIncludeDeleted(e.target.checked)}
                />
                <span>Show deleted keys</span>
              </label>
            </div>

            <div className="space-y-2.5">
              {apiKeys.map((k) => {
                const isActive = k.status === 'active';
                const isRevoked = k.status === 'revoked';
                const isDeleted = k.status === 'deleted';
                return (
                  <div
                    key={k.id}
                    data-testid={`api-key-row-${k.id}`}
                    className="p-3.5 rounded-xl bg-[#0b1120] border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-white">{k.name}</span>
                        <span className="font-mono text-slate-400 bg-slate-900 px-2 py-0.5 rounded border border-slate-800">
                          {k.keyPrefix}••••••••
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${
                            isActive
                              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                              : isRevoked
                                ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                : 'bg-slate-800 text-slate-400 border border-slate-700'
                          }`}
                        >
                          {k.status}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400 font-mono">
                        <span>ID: {k.id.slice(0, 12)}...</span>
                        <span>Created: {formatDateLabel(k.createdAt, 'Unknown')}</span>
                        <span>Last used: {formatDateLabel(k.lastUsedAt, 'Never used')}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          void copyTextSafely(k.id);
                          setCopiedId(k.id);
                          setTimeout(() => setCopiedId(null), 1500);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 mp-interactive-btn"
                      >
                        {copiedId === k.id ? (
                          <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3 h-3" aria-hidden="true" />
                        )}
                        <span>{copiedId === k.id ? 'Copied ID' : 'Copy ID'}</span>
                      </button>

                      {isActive && (
                        <button
                          type="button"
                          onClick={() => setConfirmAction({ type: 'revoke', key: k })}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-medium mp-interactive-btn"
                        >
                          Revoke
                        </button>
                      )}

                      {!isDeleted && (
                        <button
                          type="button"
                          onClick={() => setConfirmAction({ type: 'delete', key: k })}
                          className="px-2.5 py-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 font-medium mp-interactive-btn"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="p-3 rounded-lg bg-[#090e1a] border border-slate-800 text-[11px] font-mono text-slate-400 overflow-x-auto">
              Authorization: Bearer &lt;mp_live_...&gt; · Endpoints: GET /api/v1/health · GET /api/v1/models · POST /api/v1/chat · GET/POST /api/v1/conversations · POST /api/v1/files/upload
            </div>
          </div>
        )}

        {/* Account Export & Deletion */}
        {activeTab === 'account' && (
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-4 mp-view-enter">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-white">Account Data Export & Deletion</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Download all conversations, projects, and memories as JSON, or permanently delete your account.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void downloadAuthenticatedFile('/api/settings/export-data', 'moonpro-account-export.json')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-white mp-interactive-btn"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export Data</span>
                </button>
                <form onSubmit={handleDeleteAccount} className="flex items-center gap-2">
                  <input
                    type="password"
                    value={deletePassword}
                    onChange={(e) => setDeletePassword(e.target.value)}
                    placeholder="Confirm password"
                    aria-label="Password to confirm account deletion"
                    className="px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white w-36"
                  />
                  <button type="submit" className="px-3 py-1.5 rounded-lg bg-red-600/80 hover:bg-red-600 text-white text-xs font-medium">
                    Delete Account
                  </button>
                </form>
              </div>
            </div>
            {accountError && <p className="text-xs text-red-400">{accountError}</p>}
          </div>
        )}
      </div>

      {/* Custom Create API Key Modal */}
      {createModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !creatingKey && setCreateModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Create API Key"
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-[#0d1424] p-5 space-y-4 shadow-2xl mp-modal-enter"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-white flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#60a5fa]" aria-hidden="true" />
                <span>Create API Key</span>
              </h3>
              <button
                type="button"
                onClick={() => setCreateModalOpen(false)}
                aria-label="Close create API key dialog"
                className="p-1 rounded text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateApiKey} className="space-y-4 text-xs">
              <div>
                <label htmlFor="api-key-label-input" className="block text-slate-300 font-medium mb-1.5">
                  Key Name / Purpose
                </label>
                <input
                  id="api-key-label-input"
                  type="text"
                  autoFocus
                  required
                  maxLength={80}
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="e.g., Local CLI Integration"
                  className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-white focus:outline-none focus:border-[#3b82f6]"
                />
                <p className="mt-1.5 text-[11px] text-slate-400">
                  Using {quota.used} of {quota.max} keys. Your secret key will be displayed once immediately after creation.
                </p>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCreateModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingKey || !newKeyName.trim()}
                  className="px-4 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-50 text-white font-semibold mp-interactive-btn"
                >
                  {creatingKey ? 'Creating...' : 'Create Key'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Custom One-Time Secret Display Modal */}
      {secretModalKey && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Save your API key"
            className="w-full max-w-lg rounded-2xl border border-emerald-500/40 bg-[#0d1424] p-5 space-y-4 shadow-2xl mp-modal-enter"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-emerald-300">
                API Key Created — Save Now
              </h3>
              <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-[10px] font-mono text-emerald-300">
                Shown Once
              </span>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              Copy and store the secret key for <strong className="text-white">{secretModalKey.name}</strong> now. For your security, MoonPro stores only a cryptographic hash and cannot display this key again once you close this dialog.
            </p>

            <div className="rounded-xl border border-slate-700 bg-[#090e1a] p-3 flex items-center justify-between gap-3">
              <code data-testid="one-time-raw-apikey" className="font-mono text-xs text-white break-all">
                {secretModalKey.rawKey}
              </code>
              <button
                type="button"
                onClick={() => {
                  void copyTextSafely(secretModalKey.rawKey);
                  setCopiedSecret(true);
                  setTimeout(() => setCopiedSecret(false), 1800);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white shrink-0"
              >
                {copiedSecret ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedSecret ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setSecretModalKey(null)}
                className="px-4 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-xs font-semibold text-white mp-interactive-btn"
              >
                I Have Saved This Key
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Custom Revoke / Delete Confirmation Modal */}
      {confirmAction && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !confirmBusy && setConfirmAction(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={confirmAction.type === 'revoke' ? 'Revoke API Key' : 'Delete API Key'}
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-[#0d1424] p-5 space-y-4 shadow-2xl mp-modal-enter"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 text-amber-300">
              <ShieldAlert className="w-5 h-5 shrink-0" aria-hidden="true" />
              <h3 className="font-display text-base font-bold text-white">
                {confirmAction.type === 'revoke' ? 'Revoke API Key?' : 'Delete API Key?'}
              </h3>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              {confirmAction.type === 'revoke' ? (
                <>
                  Revoking <strong className="text-white">{confirmAction.key.name}</strong> ({confirmAction.key.keyPrefix}...) will immediately block any client using it. Its record stays visible in your list until deleted.
                </>
              ) : (
                <>
                  Deleting <strong className="text-white">{confirmAction.key.name}</strong> ({confirmAction.key.keyPrefix}...) permanently deactivates it and frees up 1 slot in your 20-key quota.
                </>
              )}
            </p>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setConfirmAction(null)}
                className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => void handleExecuteConfirmAction()}
                data-testid="confirm-apikey-action"
                className={`px-4 py-2 rounded-lg text-xs font-semibold text-white mp-interactive-btn ${
                  confirmAction.type === 'revoke'
                    ? 'bg-amber-600 hover:bg-amber-500'
                    : 'bg-red-600 hover:bg-red-500'
                }`}
              >
                {confirmBusy
                  ? 'Processing...'
                  : confirmAction.type === 'revoke'
                    ? 'Revoke Key'
                    : 'Delete Key'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
