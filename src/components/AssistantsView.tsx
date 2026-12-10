import React, { useEffect, useState } from 'react';
import { Bot, MessageSquarePlus, Power, Trash2 } from 'lucide-react';
import type { CapabilitySnapshot, CustomAssistantRecord } from '../types/moonpro';
import { apiRequest } from '../utils/api';
import { ModelSelector } from './ModelSelector';

interface AssistantsViewProps {
  snapshot: CapabilitySnapshot | null;
  onStartAssistantChat: (assistantId: string, modelId: string | null) => Promise<void>;
}

const ASSIGNABLE_TOOLS = [
  { name: 'chat_inference', label: 'AI Conversations' },
  { name: 'calculator', label: 'Calculator & Units' },
  { name: 'document_processing', label: 'Document Reader' },
  { name: 'ocr', label: 'OCR Image Text' },
  { name: 'data_analysis', label: 'Data & Spreadsheets' },
  { name: 'file_generation', label: 'File Generation' },
  { name: 'memory_retrieval', label: 'Memory Retrieval' },
  { name: 'project_knowledge_retrieval', label: 'Project Knowledge' },
  { name: 'web_research', label: 'Web Research' },
  { name: 'vision_analysis', label: 'Image Understanding' },
  { name: 'speech_recognition', label: 'Speech Recognition' },
  { name: 'text_to_speech', label: 'Voice Synthesis' },
];

export const AssistantsView: React.FC<AssistantsViewProps> = ({ snapshot, onStartAssistantChat }) => {
  const [assistants, setAssistants] = useState<CustomAssistantRecord[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [modelId, setModelId] = useState('');
  const [selectedTools, setSelectedTools] = useState<string[]>(['chat_inference', 'document_processing']);

  const loadAssistants = async () => {
    const res = await apiRequest<{ assistants: CustomAssistantRecord[] }>('/api/assistants');
    setAssistants(res.assistants);
  };

  useEffect(() => {
    void loadAssistants();
  }, []);

  const toggleTool = (t: string) => {
    setSelectedTools((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await apiRequest('/api/assistants', {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        description: description.trim(),
        instructions: instructions.trim(),
        modelId: modelId || null,
        tools: selectedTools,
      }),
    });
    setName('');
    setDescription('');
    setInstructions('');
    await loadAssistants();
  };

  const handleToggleEnabled = async (ast: CustomAssistantRecord) => {
    await apiRequest(`/api/assistants/${ast.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isEnabled: !ast.isEnabled }),
    });
    await loadAssistants();
  };

  const handleDelete = async (id: string) => {
    await apiRequest(`/api/assistants/${id}`, { method: 'DELETE' });
    await loadAssistants();
  };

  const models = snapshot?.models || [];

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-[var(--mp-bg)] text-[var(--mp-text)]">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="border-b border-[var(--mp-border)] pb-4">
          <h1 className="font-display text-2xl font-bold text-white">Custom AI Assistants</h1>
          <p className="text-xs text-slate-400 mt-1">
            Configure scoped instructions, preferred local models, and authorized tools. Custom assistants cannot override backend security boundaries.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form onSubmit={handleCreate} className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-white flex items-center gap-2">
              <Bot className="w-4 h-4 text-[#60a5fa]" />
              <span>Create Custom Assistant</span>
            </h2>

            <div>
              <label htmlFor="ast-name" className="block text-xs text-slate-300 mb-1">Assistant Name</label>
              <input
                id="ast-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Security Code Reviewer"
                className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-sm text-white"
              />
            </div>

            <div>
              <label htmlFor="ast-desc" className="block text-xs text-slate-300 mb-1">Description</label>
              <input
                id="ast-desc"
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Concise summary of assistant focus"
                className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
              />
            </div>

            <div>
              <label htmlFor="ast-model" className="block text-xs text-slate-300 mb-1">Preferred AI Model</label>
              <ModelSelector
                id="ast-model"
                ariaLabel="Preferred AI Model"
                models={models.filter((m) => m.modality === 'text' || m.modality === 'vision')}
                selectedModelId={modelId}
                onSelectModelId={setModelId}
                bootstrap={snapshot?.modelBootstrap}
                allowAutoOption
                autoLabel="Auto-select active model"
                fullWidth
              />
            </div>

            <div>
              <label htmlFor="ast-inst" className="block text-xs text-slate-300 mb-1">Scoped Instructions</label>
              <textarea
                id="ast-inst"
                rows={4}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="Instructions for tone, format, and domain methodology..."
                className="w-full p-3 rounded-lg bg-[#0b1120] border border-slate-700 text-xs text-white"
              />
            </div>

            <div>
              <span className="block text-xs text-slate-300 mb-2">Authorized Tools</span>
              <div className="grid grid-cols-2 gap-2">
                {ASSIGNABLE_TOOLS.map((tool) => (
                  <label key={tool.name} className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedTools.includes(tool.name)}
                      onChange={() => toggleTool(tool.name)}
                      className="rounded border-slate-600"
                    />
                    <span className="truncate">{tool.label}</span>
                  </label>
                ))}
              </div>
            </div>

            <button
              type="submit"
              className="w-full py-2.5 px-4 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold mp-interactive-btn"
            >
              Save Custom Assistant
            </button>
          </form>

          <div className="lg:col-span-7 space-y-3">
            {assistants.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-[#111827] p-10 text-center text-sm text-slate-400">
                No custom assistants created yet. Build one using the form on the left.
              </div>
            ) : (
              assistants.map((ast) => (
                <div key={ast.id} className="rounded-xl border border-slate-800 bg-[#111827] p-5 mp-card-hover">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2.5">
                        <h3 className="font-display text-base font-bold text-white">{ast.name}</h3>
                        <span className={`text-[11px] font-mono ${ast.isEnabled ? 'text-emerald-400' : 'text-slate-500'}`}>
                          {ast.isEnabled ? 'enabled' : 'disabled'}
                        </span>
                      </div>
                      {ast.description && <p className="mt-1 text-xs text-slate-300">{ast.description}</p>}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={!ast.isEnabled}
                        onClick={() => onStartAssistantChat(ast.id, ast.modelId)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-40 text-white text-xs font-medium mp-interactive-btn"
                      >
                        <MessageSquarePlus className="w-3.5 h-3.5" />
                        <span>Chat</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleEnabled(ast)}
                        aria-label={ast.isEnabled ? `Disable ${ast.name}` : `Enable ${ast.name}`}
                        className="p-1.5 rounded-lg border border-slate-700 text-slate-300 hover:text-white"
                      >
                        <Power className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(ast.id)}
                        aria-label={`Delete ${ast.name}`}
                        className="p-1.5 rounded-lg border border-slate-700 text-slate-400 hover:text-red-300"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {ast.instructions && (
                    <p className="mt-3 text-xs text-slate-400 bg-[#0b1120] border border-slate-800 rounded-lg p-3 line-clamp-3">
                      {ast.instructions}
                    </p>
                  )}

                  <div className="mt-3 text-[11px] text-slate-400">
                    Tools: {ast.tools.length > 0 ? ast.tools.join(' · ') : 'None assigned'}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
