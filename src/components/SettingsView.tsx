import React, { useEffect, useState } from 'react';
import { Brain, Check, Copy, Download, KeyRound, Plus, Trash2 } from 'lucide-react';
import type { CapabilitySnapshot, MemoryRecord, UserProfile, UserSettings } from '../types/moonpro';
import { apiRequest, downloadAuthenticatedFile } from '../utils/api';
import { ModelSelector } from './ModelSelector';

interface SettingsViewProps {
  user: UserProfile;
  settings: UserSettings | null;
  snapshot: CapabilitySnapshot | null;
  onSettingsUpdated: () => Promise<void>;
  onAccountDeleted: () => void;
}

interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  settings,
  snapshot,
  onSettingsUpdated,
  onAccountDeleted,
}) => {
  const [theme, setTheme] = useState<'dark' | 'light'>(settings?.theme || 'dark');
  const [language, setLanguage] = useState(settings?.language || 'en');
  const [preferredModelId, setPreferredModelId] = useState(settings?.preferredModelId || '');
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

  const [apiKeys, setApiKeys] = useState<ApiKeyRow[]>([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const [deletePassword, setDeletePassword] = useState('');
  const [accountError, setAccountError] = useState<string | null>(null);

  const loadMemoriesAndKeys = async () => {
    const [mRes, kRes] = await Promise.all([
      apiRequest<{ memories: MemoryRecord[] }>(`/api/memories?q=${encodeURIComponent(memQuery)}`),
      apiRequest<{ apiKeys: ApiKeyRow[] }>('/api/settings/api-keys'),
    ]);
    setMemories(mRes.memories);
    setApiKeys(kRes.apiKeys);
  };

  useEffect(() => {
    void loadMemoriesAndKeys();
  }, [memQuery]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        theme,
        language,
        preferredModelId: preferredModelId || null,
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
    await loadMemoriesAndKeys();
  };

  const handleToggleMemory = async (m: MemoryRecord) => {
    await apiRequest(`/api/memories/${m.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: !m.isActive }),
    });
    await loadMemoriesAndKeys();
  };

  const handleDeleteMemory = async (id: string) => {
    await apiRequest(`/api/memories/${id}`, { method: 'DELETE' });
    await loadMemoriesAndKeys();
  };

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiRequest<{ apiKey: { rawKey: string } }>('/api/settings/api-keys', {
      method: 'POST',
      body: JSON.stringify({ name: newKeyName.trim() || 'Developer Key' }),
    });
    setNewKeyName('');
    setRevealedKey(res.apiKey.rawKey);
    await loadMemoriesAndKeys();
  };

  const handleRevokeKey = async (id: string) => {
    await apiRequest(`/api/settings/api-keys/${id}/revoke`, { method: 'POST' });
    await loadMemoriesAndKeys();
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

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-[var(--mp-bg)] text-[var(--mp-text)]">
      <div className="max-w-5xl mx-auto space-y-8">
        <div className="border-b border-[var(--mp-border)] pb-4">
          <h1 className="font-display text-2xl font-bold text-white">Settings, Memory & Developer API</h1>
          <p className="text-xs text-slate-400 mt-1">
            Signed in as {user.displayName} ({user.email}) · Role: {user.role}
          </p>
        </div>

        {/* User Preferences */}
        <form onSubmit={handleSaveSettings} className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-5 mp-card-hover">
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
              <label htmlFor="set-model" className="block text-slate-300 mb-1">Preferred AI Model</label>
              <ModelSelector
                id="set-model"
                ariaLabel="Preferred AI Model"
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

          <button type="submit" className="px-4 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold">
            Save Preferences
          </button>
        </form>

        {/* Persistent Memory Manager */}
        <div className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-4">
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

          <div className="space-y-2 max-h-64 overflow-y-auto">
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

        {/* MoonPro Developer API Keys */}
        <div className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-4">
          <h2 className="font-display text-lg font-semibold text-white flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#60a5fa]" />
            <span>MoonPro Developer API Keys (/api/v1)</span>
          </h2>

          <form onSubmit={handleCreateApiKey} className="flex gap-2">
            <input
              type="text"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              placeholder="Key label (e.g., Local CLI Integration)"
              className="flex-1 px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
            />
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold">
              Generate API Key
            </button>
          </form>

          {revealedKey && (
            <div className="p-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-xs flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-semibold text-emerald-300">Copy your new API key now (shown once):</div>
                <code className="font-mono text-white break-all">{revealedKey}</code>
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(revealedKey);
                  setCopiedKey(true);
                  setTimeout(() => setCopiedKey(false), 1500);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-slate-800 text-white shrink-0"
              >
                {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedKey ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          )}

          <div className="space-y-2">
            {apiKeys.map((k) => (
              <div key={k.id} className="p-3 rounded-lg bg-[#0b1120] border border-slate-800 flex items-center justify-between text-xs">
                <div>
                  <span className="font-semibold text-white">{k.name}</span>
                  <span className="ml-2 font-mono text-slate-400">{k.key_prefix}...</span>
                  {k.revoked_at && <span className="ml-2 text-red-400">Revoked</span>}
                </div>
                {!k.revoked_at && (
                  <button type="button" onClick={() => handleRevokeKey(k.id)} className="text-red-400 hover:underline">
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="p-3 rounded-lg bg-[#090e1a] border border-slate-800 text-xs font-mono text-slate-300 overflow-x-auto">
            Endpoints: GET /api/v1/health · GET /api/v1/capabilities · GET /api/v1/models · POST /api/v1/chat · GET/POST /api/v1/conversations · POST /api/v1/files/upload · GET/POST /api/v1/projects
          </div>
        </div>

        {/* Account Export & Deletion */}
        <div className="rounded-xl border border-slate-800 bg-[#111827] p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-white">Account Data Export & Deletion</h3>
            <p className="text-xs text-slate-400 mt-0.5">Download all conversations, projects, and memories as JSON, or permanently delete your account.</p>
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
    </div>
  );
};
