import React, { useEffect, useState } from 'react';
import { FolderPlus, MessageSquarePlus, Paperclip, Save, Trash2 } from 'lucide-react';
import type { ProjectRecord } from '../types/moonpro';
import { apiRequest } from '../utils/api';

interface ProjectsViewProps {
  onStartProjectChat: (projectId: string) => Promise<void>;
  onOpenConversation: (convId: string) => Promise<void>;
}

interface ProjectDetail {
  project: ProjectRecord;
  files: Array<{ id: string; original_name: string; size_bytes: number; preview: string; created_at: string }>;
  conversations: Array<{ id: string; title: string; updated_at: string }>;
}

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  onStartProjectChat,
  onOpenConversation,
}) => {
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [instructions, setInstructions] = useState('');
  const [editName, setEditName] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [convSearch, setConvSearch] = useState('');

  const loadProjects = async () => {
    const res = await apiRequest<{ projects: ProjectRecord[] }>('/api/projects');
    setProjects(res.projects);
    if (!selectedId && res.projects.length > 0) {
      setSelectedId(res.projects[0].id);
    }
  };

  const loadDetail = async (id: string) => {
    const res = await apiRequest<ProjectDetail>(`/api/projects/${id}`);
    setDetail(res);
    setEditName(res.project.name);
    setInstructions(res.project.instructions);
  };

  useEffect(() => {
    void loadProjects();
  }, []);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    const res = await apiRequest<{ project: ProjectRecord }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name: newName.trim(), description: newDesc.trim() }),
    });
    setNewName('');
    setNewDesc('');
    await loadProjects();
    setSelectedId(res.project.id);
  };

  const handleSaveInstructions = async () => {
    if (!selectedId) return;
    await apiRequest(`/api/projects/${selectedId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: editName, instructions }),
    });
    setStatus('Project instructions saved.');
    setTimeout(() => setStatus(null), 2000);
    await loadProjects();
    await loadDetail(selectedId);
  };

  const handleUploadProjectFile = async (files: FileList | null) => {
    if (!files || !selectedId) return;
    const form = new FormData();
    for (const f of Array.from(files)) form.append('files', f);
    form.append('projectId', selectedId);
    await apiRequest('/api/files/upload', { method: 'POST', body: form });
    await loadDetail(selectedId);
    await loadProjects();
  };

  const handleDeleteProject = async (id: string) => {
    await apiRequest(`/api/projects/${id}`, { method: 'DELETE' });
    if (selectedId === id) setSelectedId(null);
    await loadProjects();
  };

  const filteredConvs = (detail?.conversations || []).filter((c) =>
    c.title.toLowerCase().includes(convSearch.toLowerCase())
  );

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-[var(--mp-bg)] text-[var(--mp-text)]">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--mp-border)] pb-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-white">Projects</h1>
            <p className="text-xs text-slate-400 mt-1">
              Isolated workspaces with dedicated project instructions, knowledge files, and conversations.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Project List + Creator */}
          <div className="lg:col-span-4 space-y-4">
            <form onSubmit={handleCreate} className="rounded-xl border border-slate-800 bg-[#111827] p-4 space-y-3">
              <div className="text-xs font-semibold text-slate-200 flex items-center gap-2">
                <FolderPlus className="w-4 h-4 text-[#60a5fa]" />
                <span>New Project</span>
              </div>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Project name"
                aria-label="New project name"
                className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-sm text-white"
              />
              <input
                type="text"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="Short description (optional)"
                aria-label="New project description"
                className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
              />
              <button
                type="submit"
                className="w-full py-2 px-3 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold mp-interactive-btn"
              >
                Create Project
              </button>
            </form>

            <div className="rounded-xl border border-slate-800 bg-[#111827] divide-y divide-slate-800/80">
              {projects.length === 0 ? (
                <p className="p-4 text-xs text-slate-500">No projects yet. Create one above.</p>
              ) : (
                projects.map((p) => (
                  <div
                    key={p.id}
                    className={`p-3.5 flex items-center justify-between gap-2 ${
                      selectedId === p.id ? 'bg-[#3b82f6]/10' : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedId(p.id)}
                      className="flex-1 text-left min-w-0"
                    >
                      <div className="text-sm font-semibold text-white truncate">{p.name}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                        {p.fileCount} files · {p.conversationCount} chats
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteProject(p.id)}
                      aria-label={`Delete project ${p.name}`}
                      className="p-1.5 rounded hover:bg-red-900/40 text-slate-400 hover:text-red-300"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Right Selected Project Workspace */}
          <div className="lg:col-span-8">
            {detail ? (
              <div className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-800">
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    aria-label="Project title"
                    className="font-display text-xl font-bold bg-transparent border-b border-transparent focus:border-[#3b82f6] text-white focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => onStartProjectChat(detail.project.id)}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold shrink-0 mp-interactive-btn"
                  >
                    <MessageSquarePlus className="w-4 h-4" />
                    <span>New Project Chat</span>
                  </button>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label htmlFor="proj-instructions" className="text-xs font-semibold text-slate-200">
                      Project Instructions (Scoped separately from global ai/prompt.txt)
                    </label>
                    {status && <span className="text-xs text-emerald-400">{status}</span>}
                  </div>
                  <textarea
                    id="proj-instructions"
                    rows={4}
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                    placeholder="Define project goals, coding standards, or domain terminology..."
                    className="w-full p-3 rounded-lg bg-[#0b1120] border border-slate-700 text-sm text-white"
                  />
                  <div className="mt-2 flex justify-end">
                    <button
                      type="button"
                      onClick={handleSaveInstructions}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Save Project Settings</span>
                    </button>
                  </div>
                </div>

                {/* Project Files */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs font-semibold text-slate-200">Project Knowledge Files</h3>
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 hover:border-slate-500 text-xs text-slate-200 cursor-pointer">
                      <Paperclip className="w-3.5 h-3.5" />
                      <span>Upload Project File</span>
                      <input
                        type="file"
                        multiple
                        className="hidden"
                        onChange={(e) => void handleUploadProjectFile(e.target.files)}
                      />
                    </label>
                  </div>

                  {detail.files.length === 0 ? (
                    <p className="text-xs text-slate-500 py-3">No files attached to this project.</p>
                  ) : (
                    <div className="space-y-2">
                      {detail.files.map((f) => (
                        <div key={f.id} className="rounded-lg border border-slate-800 bg-[#0b1120] p-3">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-slate-200">{f.original_name}</span>
                            <span className="font-mono text-slate-400 tabular-nums">
                              {Math.max(1, Math.round(f.size_bytes / 1024))} KB
                            </span>
                          </div>
                          {f.preview && (
                            <p className="mt-1 text-[11px] text-slate-400 line-clamp-2">{f.preview}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Project Conversations */}
                <div>
                  <div className="flex items-center justify-between gap-3 mb-2">
                    <h3 className="text-xs font-semibold text-slate-200">Project Conversations</h3>
                    <input
                      type="search"
                      value={convSearch}
                      onChange={(e) => setConvSearch(e.target.value)}
                      placeholder="Filter project chats..."
                      className="px-2.5 py-1 rounded-md bg-[#0b1120] border border-slate-800 text-xs text-slate-200"
                    />
                  </div>
                  {filteredConvs.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">No project conversations yet.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {filteredConvs.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => onOpenConversation(c.id)}
                          className="w-full text-left px-3 py-2 rounded-lg border border-slate-800 bg-[#0b1120] hover:border-[#3b82f6]/50 flex items-center justify-between text-xs"
                        >
                          <span className="text-slate-200 font-medium truncate">{c.title}</span>
                          <span className="text-slate-500 font-mono tabular-nums">{c.updated_at.slice(0, 10)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-800 bg-[#111827] p-12 text-center text-sm text-slate-400">
                Select or create a project to manage instructions and isolated knowledge files.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
