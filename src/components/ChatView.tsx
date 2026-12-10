import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  Image as ImageIcon,
  Loader2,
  Lock,
  Mic,
  Paperclip,
  Pencil,
  RefreshCw,
  RotateCcw,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ActiveMediaJobInfo,
  AiMode,
  CapabilitySnapshot,
  ChatMessage,
  ConversationSummary,
  GeneratedAssetRecord,
  ToolProgressEvent,
  ToolStatusEntry,
  UploadedFileRecord,
  WebSourceCitation,
} from '../types/moonpro';
import { apiRequest, stopChatStream, streamSseRequest } from '../utils/api';
import { copyTextSafely } from '../utils/clipboard';
import { renderSafeMarkdown } from '../utils/markdown';
import { AiModeSelector } from './AiModeSelector';
import { AuthenticatedMediaAsset, InlineMediaJobCard, isMediaAssetRecord } from './AuthenticatedMediaAsset';
import { MoonProWordmark, MoonStudioLogo, MoonStudioWordmark } from './BrandMark';
import { GeneratedFileCard, GeneratedFilePreviewModal } from './GeneratedFileCard';
import { ModelSelector } from './ModelSelector';
import { VersionSelector } from './VersionSelector';

interface ChatViewProps {
  conversation: ConversationSummary | null;
  messages: ChatMessage[];
  snapshot: CapabilitySnapshot | null;
  selectedModelId: string;
  onSelectModelId: (id: string) => void;
  selectedAiVersion: string;
  onSelectAiVersion: (versionId: string) => void;
  aiMode: AiMode;
  onSelectAiMode: (mode: AiMode) => void;
  onOpenAdminConsole?: () => void;
  onConversationCreatedOrUpdated: (convId: string) => Promise<void>;
  onRefreshMessages: (convId: string) => Promise<void>;
}

interface PendingTurn {
  turnId: string;
  targetConversationId: string | null;
  userMessageId?: string | null;
  assistantMessageId?: string | null;
  userContent: string;
  userAttachmentNames: string[];
  createdAt: string;
  assistantContent: string;
  status: 'thinking' | 'streaming' | 'completed' | 'stopped' | 'failed';
  tools: ToolProgressEvent[];
  generatedFiles?: GeneratedAssetRecord[];
  webSources?: WebSourceCitation[];
  mediaJob?: ActiveMediaJobInfo;
  error?: { code: string; error: string; remediation?: string } | null;
  retryPayload: {
    conversationId: string | null;
    message: string;
    modelId: string | null;
    aiVersion: string;
    aiMode: AiMode;
    versionTier: string;
    attachmentIds: string[];
    regenerateFromMessageId?: string;
    regenerateAfterEdit?: boolean;
    continueLast?: boolean;
    videoDurationSeconds?: number;
  };
}

function friendlyErrorBanner(err: { code: string; error: string; remediation?: string }): {
  title: string;
  body: string;
  remediation?: string;
} {
  if (err.code === 'VERSION_LOCKED') {
    return { title: 'Edition Locked', body: err.error, remediation: err.remediation };
  }
  if (err.code === 'NETWORK_ERROR') {
    return {
      title: 'Connection Interrupted',
      body: 'Unable to reach MoonPro right now. Please check your connection and try again.',
      remediation: err.remediation,
    };
  }
  if (
    err.code === 'SESSION_EXPIRED' ||
    err.code === 'AUTHENTICATION_REQUIRED' ||
    err.code === 'INVALID_SESSION'
  ) {
    return {
      title: 'Sign-In Required',
      body: err.error || 'Your session has expired. Please sign in again.',
      remediation: err.remediation,
    };
  }
  if (err.code === 'MODEL_UNAVAILABLE' || err.code === 'SERVICE_OFFLINE') {
    return {
      title: 'MoonPro Assistant Temporarily Unavailable',
      body: 'MoonPro is temporarily unavailable while the assistant service finishes starting.',
      remediation: 'Wait a few seconds and select Retry.',
    };
  }
  return {
    title: 'Unable to Complete Response',
    body: err.error || 'Something interrupted this reply. You can retry without retyping your message.',
    remediation: err.remediation,
  };
}

function friendlyToolStatusLabel(status: ToolStatusEntry['runtimeStatus']): { text: string; className: string } {
  switch (status) {
    case 'available':
      return { text: 'Available', className: 'text-emerald-400' };
    case 'initializing':
    case 'installing':
      return { text: 'Preparing', className: 'text-[#60a5fa]' };
    case 'not_installed':
      return { text: 'Not installed', className: 'text-slate-400' };
    case 'disabled':
      return { text: 'Disabled', className: 'text-slate-500' };
    default:
      return { text: 'Unavailable', className: 'text-amber-400' };
  }
}

export const ChatView: React.FC<ChatViewProps> = ({
  conversation,
  messages,
  snapshot,
  selectedModelId,
  onSelectModelId,
  selectedAiVersion,
  onSelectAiVersion,
  aiMode,
  onSelectAiMode,
  onOpenAdminConsole,
  onConversationCreatedOrUpdated,
  onRefreshMessages,
}) => {
  const [input, setInput] = useState('');
  const [selectedVersion, setSelectedVersion] = useState('moonpro');
  const [pendingTurns, setPendingTurns] = useState<PendingTurn[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [chatError, setChatError] = useState<{ code: string; error: string; remediation?: string } | null>(null);
  const [attachments, setAttachments] = useState<UploadedFileRecord[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [editingSaving, setEditingSaving] = useState(false);
  const [videoDurationPreset, setVideoDurationPreset] = useState<'auto' | '10' | '30' | '60' | 'custom'>('auto');
  const [customVideoSeconds, setCustomVideoSeconds] = useState('15');
  const [showToolsDrawer, setShowToolsDrawer] = useState(false);
  const [userTools, setUserTools] = useState<ToolStatusEntry[] | null>(null);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<GeneratedAssetRecord | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const activeStreamIdRef = useRef<string | null>(null);
  const stopPromiseRef = useRef<Promise<{ ok: boolean; stopped: boolean; messageId?: string | null }> | null>(null);
  const editLockRef = useRef(false);
  const activeTurnIdRef = useRef<string | null>(null);
  const prevConversationIdRef = useRef<string | null>(conversation?.id || null);
  const skipAbortForConvSwitchRef = useRef<string | null>(null);
  const endOfMessagesRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const currentConvId = conversation?.id || null;

  useEffect(() => {
    const prevId = prevConversationIdRef.current;
    prevConversationIdRef.current = currentConvId;
    if (prevId !== currentConvId) {
      if (skipAbortForConvSwitchRef.current && skipAbortForConvSwitchRef.current === currentConvId) {
        skipAbortForConvSwitchRef.current = null;
      } else {
        const sid = activeStreamIdRef.current;
        activeStreamIdRef.current = null;
        if (sid) {
          void stopChatStream(sid);
        }
        abortRef.current?.abort();
        activeTurnIdRef.current = null;
        setIsStreaming(false);
        setPendingTurns([]);
        setChatError(null);
      }
      setEditingMsgId(null);
    }
  }, [currentConvId]);

  useEffect(() => {
    void apiRequest<{ tools: ToolStatusEntry[] }>('/api/tools')
      .then((res) => setUserTools(res.tools))
      .catch(() => {
        // ignore if not authenticated yet
      });
  }, [showToolsDrawer]);

  const visiblePendingTurns = pendingTurns;

  useEffect(() => {
    endOfMessagesRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, visiblePendingTurns.length, isStreaming]);

  // Wire code-block copy buttons inside sanitized Markdown HTML
  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const btn = target.closest('.mp-copy-code') as HTMLButtonElement | null;
    if (btn) {
      const code = decodeURIComponent(btn.dataset.code || '');
      void copyTextSafely(code);
      btn.textContent = 'Copied';
      setTimeout(() => {
        btn.textContent = 'Copy';
      }, 1500);
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    setChatError(null);
    try {
      const form = new FormData();
      for (const f of Array.from(fileList)) {
        form.append('files', f);
      }
      if (conversation?.id) {
        form.append('conversationId', conversation.id);
      }
      const res = await apiRequest<{ files: UploadedFileRecord[] }>('/api/files/upload', {
        method: 'POST',
        body: form,
      });
      setAttachments((prev) => [...prev, ...res.files]);
    } catch (err) {
      setChatError({
        code: 'UPLOAD_FAILED',
        error: err instanceof Error ? err.message : 'Unable to upload selected files.',
      });
    } finally {
      setUploading(false);
    }
  };

  const updateTurn = (turnId: string, updater: (prev: PendingTurn) => PendingTurn) => {
    setPendingTurns((prev) => prev.map((t) => (t.turnId === turnId ? updater(t) : t)));
  };

  const executeTurnStream = async (turnId: string, payload: PendingTurn['retryPayload']) => {
    setChatError(null);
    setIsStreaming(true);
    activeTurnIdRef.current = turnId;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const streamId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `stream_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    activeStreamIdRef.current = streamId;
    stopPromiseRef.current = null;

    let activeConvId = payload.conversationId;

    try {
      await streamSseRequest(
        '/api/chat/stream',
        { ...payload, streamId },
        {
          signal: ctrl.signal,
          onMeta: (meta) => {
            activeConvId = meta.conversationId;
            if (meta.streamId) {
              activeStreamIdRef.current = meta.streamId;
            }
            updateTurn(turnId, (t) => ({
              ...t,
              targetConversationId: meta.conversationId,
              userMessageId: meta.userMessageId ?? t.userMessageId,
              retryPayload: {
                ...t.retryPayload,
                conversationId: meta.conversationId,
              },
            }));
          },
          onTool: (toolEvt) => {
            updateTurn(turnId, (t) => {
              const idx = t.tools.findIndex((x) => x.toolId === toolEvt.toolId);
              const nextTools = [...t.tools];
              if (idx >= 0) {
                nextTools[idx] = toolEvt;
              } else {
                nextTools.push(toolEvt);
              }
              return { ...t, tools: nextTools };
            });
          },
          onToken: (tok) => {
            updateTurn(turnId, (t) => ({
              ...t,
              status: 'streaming',
              assistantContent: t.assistantContent + tok,
            }));
          },
          onDone: async (done) => {
            setIsStreaming(false);
            if (activeStreamIdRef.current === streamId) {
              activeStreamIdRef.current = null;
            }
            if (activeTurnIdRef.current === turnId) {
              activeTurnIdRef.current = null;
            }
            skipAbortForConvSwitchRef.current = done.conversationId;
            updateTurn(turnId, (t) => ({
              ...t,
              status: done.stopped ? 'stopped' : 'completed',
              assistantMessageId: done.messageId || undefined,
              targetConversationId: done.conversationId,
              assistantContent: done.finalContent ?? t.assistantContent,
              generatedFiles: done.generatedFiles || [],
              webSources: done.webSources || [],
              mediaJob: done.mediaJob,
            }));
            await onConversationCreatedOrUpdated(done.conversationId);
            await onRefreshMessages(done.conversationId);
            if (!done.stopped || done.messageId) {
              setPendingTurns((prev) => prev.filter((t) => t.turnId !== turnId));
            }
          },
          onError: async (err) => {
            setIsStreaming(false);
            if (activeStreamIdRef.current === streamId) {
              activeStreamIdRef.current = null;
            }
            if (activeTurnIdRef.current === turnId) {
              activeTurnIdRef.current = null;
            }
            const cid = err.conversationId || activeConvId;
            updateTurn(turnId, (t) => ({
              ...t,
              status: 'failed',
              targetConversationId: cid || t.targetConversationId,
              error: err,
            }));
            if (
              cid &&
              err.code !== 'AUTHENTICATION_REQUIRED' &&
              err.code !== 'SESSION_EXPIRED' &&
              err.code !== 'INVALID_SESSION'
            ) {
              skipAbortForConvSwitchRef.current = cid;
              await onConversationCreatedOrUpdated(cid);
              await onRefreshMessages(cid);
            }
          },
        }
      );
    } catch (err) {
      setIsStreaming(false);
      if (activeStreamIdRef.current === streamId) {
        activeStreamIdRef.current = null;
      }
      if (activeTurnIdRef.current === turnId) {
        activeTurnIdRef.current = null;
      }
      if (ctrl.signal.aborted) {
        const pendingStop = stopPromiseRef.current as
          | Promise<{ ok: boolean; stopped: boolean; messageId?: string | null }>
          | null;
        const stopRes = pendingStop ? await pendingStop : null;
        stopPromiseRef.current = null;

        if (activeConvId) {
          skipAbortForConvSwitchRef.current = activeConvId;
          await onConversationCreatedOrUpdated(activeConvId);
          await onRefreshMessages(activeConvId);
        }

        if (stopRes?.messageId) {
          setPendingTurns((prev) => prev.filter((t) => t.turnId !== turnId));
        } else {
          setPendingTurns((prev) =>
            prev
              .map((t) =>
                t.turnId === turnId
                  ? {
                      ...t,
                      status: 'stopped' as const,
                      error: null,
                    }
                  : t
              )
              .filter((t) => t.turnId !== turnId || t.assistantContent.trim().length > 0)
          );
        }
        return;
      }
      updateTurn(turnId, (t) => ({
        ...t,
        status: 'failed',
        error: {
          code: 'NETWORK_ERROR',
          error: err instanceof Error ? err.message : 'Streaming connection interrupted.',
          remediation: 'Check your connection and select Retry.',
        },
      }));
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isStreaming) return;
    const trimmed = input.trim();
    if (!trimmed && attachments.length === 0) return;

    let explicitVideoDurationSeconds: number | undefined;
    if (selectedAiVersion === 'moonpro-1.0.1' && videoDurationPreset !== 'auto') {
      const rawSec =
        videoDurationPreset === 'custom' ? Number(customVideoSeconds) : Number(videoDurationPreset);
      if (!Number.isFinite(rawSec) || rawSec <= 0 || rawSec > 3600) {
        setChatError({
          code: 'INVALID_VIDEO_DURATION',
          error: 'Video duration must be between 1 and 3600 seconds (60 minutes).',
        });
        return;
      }
      explicitVideoDurationSeconds = Math.round(rawSec);
    }

    const attachmentIds = attachments.map((a) => a.id);
    const attachmentNames = attachments.map((a) => a.originalName);
    const turnId = `turn_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const payload: PendingTurn['retryPayload'] = {
      conversationId: conversation?.id || null,
      message: trimmed,
      modelId: selectedModelId || null,
      aiVersion: selectedAiVersion,
      aiMode,
      versionTier: selectedVersion,
      attachmentIds,
      ...(explicitVideoDurationSeconds ? { videoDurationSeconds: explicitVideoDurationSeconds } : {}),
    };

    const newTurn: PendingTurn = {
      turnId,
      targetConversationId: conversation?.id || null,
      userContent: trimmed,
      userAttachmentNames: attachmentNames,
      createdAt: new Date().toISOString(),
      assistantContent: '',
      status: 'thinking',
      tools: [],
      error: null,
      retryPayload: payload,
    };

    // Optimistically display user message + Thinking... assistant placeholder immediately
    setPendingTurns((prev) => [...prev, newTurn]);
    setInput('');
    setAttachments([]);

    await executeTurnStream(turnId, payload);
  };

  const handleRetryTurn = async (turn: PendingTurn) => {
    if (isStreaming) return;
    const alreadySavedUserMsg =
      Boolean(turn.userMessageId) && messages.some((m) => m.id === turn.userMessageId);

    const retryPayload: PendingTurn['retryPayload'] = alreadySavedUserMsg
      ? {
          conversationId: turn.targetConversationId || turn.retryPayload.conversationId,
          message: '',
          modelId: selectedModelId || turn.retryPayload.modelId,
          aiVersion: selectedAiVersion || turn.retryPayload.aiVersion,
          aiMode,
          versionTier: selectedVersion,
          attachmentIds: [],
          continueLast: true,
        }
      : {
          ...turn.retryPayload,
          modelId: selectedModelId || turn.retryPayload.modelId,
          aiVersion: selectedAiVersion || turn.retryPayload.aiVersion,
          aiMode,
          versionTier: selectedVersion,
        };

    updateTurn(turn.turnId, (t) => ({
      ...t,
      status: 'thinking',
      assistantContent: '',
      tools: [],
      error: null,
      retryPayload,
    }));

    await executeTurnStream(turn.turnId, retryPayload);
  };

  const handleStop = () => {
    const sid = activeStreamIdRef.current;
    activeStreamIdRef.current = null;
    if (sid) {
      stopPromiseRef.current = stopChatStream(sid);
    }
    abortRef.current?.abort();
    setIsStreaming(false);
  };

  const handleRegenerate = async (assistantMsgId: string) => {
    if (!conversation?.id || isStreaming) return;
    const turnId = `regen_${Date.now()}`;
    const payload: PendingTurn['retryPayload'] = {
      conversationId: conversation.id,
      message: '',
      modelId: selectedModelId || null,
      aiVersion: selectedAiVersion,
      aiMode,
      versionTier: selectedVersion,
      attachmentIds: [],
      regenerateFromMessageId: assistantMsgId,
    };
    setPendingTurns((prev) => [
      ...prev,
      {
        turnId,
        targetConversationId: conversation.id,
        userMessageId: '__skip__',
        userContent: '',
        userAttachmentNames: [],
        createdAt: new Date().toISOString(),
        assistantContent: '',
        status: 'thinking',
        tools: [],
        error: null,
        retryPayload: payload,
      },
    ]);
    await executeTurnStream(turnId, payload);
  };

  const handleContinue = async () => {
    if (!conversation?.id || isStreaming) return;
    const turnId = `cont_${Date.now()}`;
    const payload: PendingTurn['retryPayload'] = {
      conversationId: conversation.id,
      message: '',
      modelId: selectedModelId || null,
      aiVersion: selectedAiVersion,
      aiMode,
      versionTier: selectedVersion,
      attachmentIds: [],
      continueLast: true,
    };
    setPendingTurns((prev) => [
      ...prev,
      {
        turnId,
        targetConversationId: conversation.id,
        userMessageId: '__skip__',
        userContent: '',
        userAttachmentNames: [],
        createdAt: new Date().toISOString(),
        assistantContent: '',
        status: 'thinking',
        tools: [],
        error: null,
        retryPayload: payload,
      },
    ]);
    await executeTurnStream(turnId, payload);
  };

  const handleSaveUserEdit = async (msgId: string) => {
    const nextContent = editingText.trim();
    if (!conversation?.id || !nextContent || editLockRef.current || isStreaming) return;

    editLockRef.current = true;
    setEditingSaving(true);
    setIsStreaming(true);
    setChatError(null);

    try {
      await apiRequest(`/api/conversations/${conversation.id}/messages/${msgId}/edit-branch`, {
        method: 'POST',
        body: JSON.stringify({ content: nextContent }),
      });

      setEditingMsgId(null);
      setEditingText('');
      await onRefreshMessages(conversation.id);

      const turnId = `edit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const payload: PendingTurn['retryPayload'] = {
        conversationId: conversation.id,
        message: nextContent,
        modelId: selectedModelId || null,
        aiVersion: selectedAiVersion,
        aiMode,
        versionTier: selectedVersion,
        attachmentIds: [],
        regenerateAfterEdit: true,
      };

      setPendingTurns((prev) => [
        ...prev,
        {
          turnId,
          targetConversationId: conversation.id,
          userMessageId: '__skip__',
          userContent: '',
          userAttachmentNames: [],
          createdAt: new Date().toISOString(),
          assistantContent: '',
          status: 'thinking',
          tools: [],
          error: null,
          retryPayload: payload,
        },
      ]);

      await executeTurnStream(turnId, payload);
    } catch (err) {
      setIsStreaming(false);
      setChatError({
        code: 'EDIT_BRANCH_FAILED',
        error: err instanceof Error ? err.message : 'Unable to save edited message and regenerate response.',
      });
    } finally {
      editLockRef.current = false;
      setEditingSaving(false);
    }
  };

  const handleDeleteMsg = async (msgId: string) => {
    if (!conversation?.id) return;
    await apiRequest(`/api/conversations/${conversation.id}/messages/${msgId}`, {
      method: 'DELETE',
    });
    await onRefreshMessages(conversation.id);
  };

  const handleFeedback = async (msgId: string, fb: 'up' | 'down') => {
    if (!conversation?.id) return;
    await apiRequest(`/api/conversations/${conversation.id}/messages/${msgId}`, {
      method: 'PATCH',
      body: JSON.stringify({ feedback: fb }),
    });
    await onRefreshMessages(conversation.id);
  };

  const handleVoiceInput = () => {
    const sttCap = snapshot?.capabilities.find((c) => c.id === 'speech_recognition');
    if (sttCap && sttCap.status === 'available') {
      setVoiceNotice('Voice transcription is ready. Upload an audio recording in Multimodal Studio or speak into your microphone.');
      return;
    }
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceNotice('Voice speech-to-text is not currently active in this browser.');
      return;
    }
    setVoiceNotice('Listening via microphone...');
    try {
      const rec = new (SpeechRec as new () => {
        lang: string;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
      })();
      rec.lang = 'en-US';
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript || '';
        if (transcript) setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
      };
      rec.onerror = () => setVoiceNotice('Microphone access unavailable or denied.');
      rec.onend = () => setVoiceNotice(null);
      rec.start();
    } catch {
      setVoiceNotice('Unable to initialize microphone input.');
    }
  };

  const textModels = (snapshot?.models || []).filter((m) => m.modality === 'text' || m.modality === 'vision');
  const versions = snapshot?.versions || [];
  const chatCap = snapshot?.capabilities.find((c) => c.id === 'chat_inference');
  const bootstrap = snapshot?.modelBootstrap;
  const isBootstrapping = Boolean(
    bootstrap &&
      [
        'idle',
        'checking_local_models',
        'preparing_installation',
        'downloading_model',
        'verifying_model',
        'initializing_engine',
        'testing_model',
      ].includes(bootstrap.stage)
  );

  const hasAnyRenderableItem = messages.length > 0 || visiblePendingTurns.length > 0;

  return (
    <div
      className="flex-1 flex flex-col h-full min-w-0 bg-[var(--mp-bg)] text-[var(--mp-text)]"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        void handleUploadFiles(e.dataTransfer.files);
      }}
    >
      {/* Chat Toolbar */}
      <div className="min-h-[52px] py-2 px-3 sm:px-6 border-b border-[var(--mp-border)] flex flex-wrap items-center justify-between gap-2 shrink-0 bg-[var(--mp-surface)]/50">
        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          {/* Custom MoonPro Version Selector */}
          <VersionSelector
            versions={versions}
            selectedVersion={selectedVersion}
            onSelectVersion={(vid) => setSelectedVersion(vid)}
          />

          {/* Custom MoonPro AI Version Modal Selector */}
          <ModelSelector
            id="model-selector"
            ariaLabel="AI Version Selector"
            aiVersions={snapshot?.aiVersions}
            selectedAiVersion={selectedAiVersion}
            onSelectAiVersion={onSelectAiVersion}
            models={textModels}
            selectedModelId={selectedModelId}
            onSelectModelId={onSelectModelId}
            bootstrap={bootstrap}
          />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            id="ai-tools-toggle"
            type="button"
            onClick={() => setShowToolsDrawer((s) => !s)}
            aria-expanded={showToolsDrawer}
            className="h-9 box-border inline-flex items-center gap-1.5 px-2.5 sm:px-3 rounded-lg bg-[#0b1120] border border-slate-700/90 hover:border-[#3b82f6]/70 focus:outline-none focus:ring-2 focus:ring-[#3b82f6]/45 text-xs font-medium text-slate-200 hover:text-white whitespace-nowrap shrink-0 transition-colors mp-interactive-btn"
          >
            <Wrench className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" aria-hidden="true" />
            <span>AI Tools</span>
          </button>
        </div>
      </div>

      {/* Friendly AI Tools Drawer */}
      {showToolsDrawer && (
        <div className="border-b border-[var(--mp-border)] bg-[#0d1424] px-4 sm:px-6 py-3 mp-panel-enter">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-200">
              Built-in AI Tools & Capabilities
            </span>
            <button
              type="button"
              onClick={() => setShowToolsDrawer(false)}
              aria-label="Close AI tools panel"
              className="text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {(userTools || []).map((tool) => {
              const badge = friendlyToolStatusLabel(tool.runtimeStatus);
              return (
                <div key={tool.id} className="rounded-lg border border-slate-800 bg-[#0b1120] px-3 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-200 truncate">{tool.displayName}</span>
                    <span className={`text-[11px] font-medium shrink-0 ${badge.className}`}>{badge.text}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-400 line-clamp-2">
                    {tool.description || tool.userDescription}
                  </p>
                </div>
              );
            })}
            {!userTools &&
              snapshot?.capabilities.slice(0, 8).map((cap) => (
                <div key={cap.id} className="rounded-lg border border-slate-800 bg-[#0b1120] px-3 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-200 truncate">{cap.name}</span>
                    <span className={`text-[11px] shrink-0 ${cap.status === 'available' ? 'text-emerald-400' : 'text-slate-400'}`}>
                      {cap.status === 'available' ? 'Available' : 'Unavailable'}
                    </span>
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}

      {/* Friendly Model Availability Notice (no technical RAM/GGUF filenames exposed to regular users) */}
      {chatCap && chatCap.status !== 'available' && (
        <div
          className={`mx-4 sm:mx-6 mt-3 rounded-lg border px-4 py-3 text-xs mp-alert-enter ${
            isBootstrapping
              ? 'border-[#3b82f6]/40 bg-[#3b82f6]/10 text-slate-200'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 flex-1 min-w-0">
              {isBootstrapping ? (
                <Loader2 className="w-4 h-4 text-[#60a5fa] shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
              )}
              <div className="flex-1 min-w-0">
                <span className="font-semibold">
                  {isBootstrapping ? 'MoonPro 1.0.0 is initializing.' : 'MoonPro 1.0.0 is temporarily unavailable.'}
                </span>
                {isBootstrapping && bootstrap && bootstrap.progressPercent > 0 && (
                  <div className="mt-2 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full mp-progress-fill mp-progress-active"
                      style={{ width: `${Math.max(8, bootstrap.progressPercent)}%` }}
                    />
                  </div>
                )}
              </div>
            </div>
            {onOpenAdminConsole && !isBootstrapping && (
              <button
                type="button"
                onClick={onOpenAdminConsole}
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium shrink-0 mp-interactive-btn"
              >
                Admin Console
              </button>
            )}
          </div>
        </div>
      )}

      {/* Messages Area */}
      <div
        className={`flex-1 overflow-y-auto px-4 sm:px-6 py-6 ${dragActive ? 'ring-2 ring-inset ring-[#3b82f6]/60' : ''}`}
        onClick={handleContainerClick}
      >
        <div className="max-w-3xl mx-auto space-y-5">
          {!hasAnyRenderableItem ? (
            <div className="py-16 text-center mp-view-enter">
              <div className="inline-flex flex-col items-center rounded-2xl bg-[#0b1120] border border-slate-800/80 px-8 py-6">
                <MoonStudioLogo size="lg" className="mb-3" />
                <h2 className="font-display text-2xl font-bold">
                  <MoonProWordmark />
                </h2>
                <p className="mt-1 text-xs text-slate-300">
                  Power by <MoonStudioWordmark className="font-semibold" />
                </p>
              </div>
              <p className="mt-5 text-sm text-slate-400 max-w-md mx-auto">
                Ask anything, calculate formulas, extract text from images, analyze spreadsheets, or drop documents right into the chat.
              </p>
            </div>
          ) : (
            <>
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                const persistedTools = Array.isArray(msg.metadata?.toolsUsed)
                  ? (msg.metadata.toolsUsed as Array<{ toolId: string; label: string; status: string }>)
                  : [];

                return (
                  <article
                    key={msg.id}
                    className={`rounded-xl p-4 border mp-msg-enter ${
                      isUser
                        ? 'bg-[#131d33] border-slate-700/70 ml-auto max-w-[90%]'
                        : 'bg-[#0f172a] border-slate-800/90'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3 mb-2 text-xs text-slate-400">
                      <span className="font-semibold text-slate-200 flex items-center gap-2">
                        <span>{isUser ? 'You' : <MoonProWordmark />}</span>
                        {!isUser && Boolean(msg.metadata?.stopped) && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-medium text-amber-300">
                            Stopped
                          </span>
                        )}
                      </span>
                      <span className="font-mono tabular-nums text-[11px]">
                        {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>

                    {!isUser && persistedTools.length > 0 && (
                      <div className="mb-2.5 flex flex-wrap gap-1.5">
                        {persistedTools.map((t, i) => (
                          <span
                            key={`${t.toolId}-${i}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800/90 border border-slate-700/80 text-[11px] text-slate-300"
                          >
                            <Check className="w-3 h-3 text-emerald-400 shrink-0" aria-hidden="true" />
                            <span>{t.label}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    {editingMsgId === msg.id ? (
                      <div className="space-y-2">
                        <textarea
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              setEditingMsgId(null);
                              setEditingText('');
                            }
                          }}
                          disabled={editingSaving}
                          aria-label="Edit user message"
                          rows={3}
                          className="w-full p-2.5 rounded-lg bg-[#0b1120] border border-[#3b82f6] text-sm text-white focus:outline-none"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={editingSaving || !editingText.trim() || isStreaming}
                            onClick={() => void handleSaveUserEdit(msg.id)}
                            className="px-3 py-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-50 text-white text-xs font-semibold mp-interactive-btn"
                          >
                            {editingSaving ? 'Regenerating...' : 'Save & Regenerate'}
                          </button>
                          <button
                            type="button"
                            disabled={editingSaving}
                            onClick={() => {
                              setEditingMsgId(null);
                              setEditingText('');
                            }}
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs mp-interactive-btn"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : isUser ? (
                      <p className="text-sm text-slate-100 whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                    ) : (
                      <>
                        <div
                          className="moonpro-prose text-sm text-slate-100"
                          dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(msg.content) }}
                        />
                        {Array.isArray(msg.metadata?.webSources) &&
                          (msg.metadata.webSources as WebSourceCitation[]).length > 0 && (
                            <div
                              data-testid="message-web-sources"
                              className="mt-3 pt-2.5 border-t border-slate-800/70 space-y-1.5"
                            >
                              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                                <Globe className="w-3.5 h-3.5 text-[#60a5fa]" aria-hidden="true" />
                                <span>Sources</span>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                {(msg.metadata.webSources as WebSourceCitation[]).map((src, sIdx) => (
                                  <a
                                    key={`${src.url}-${sIdx}`}
                                    href={src.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-800 hover:border-[#3b82f6]/60 text-xs text-slate-200 transition-colors"
                                  >
                                    <div className="min-w-0">
                                      <div className="truncate font-medium text-[#93c5fd]">{src.title || src.domain}</div>
                                      <div className="truncate text-[10px] text-slate-400">
                                        {src.domain}
                                        {src.statusNote ? ` · ${src.statusNote}` : ''}
                                      </div>
                                    </div>
                                    <ExternalLink className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
                                  </a>
                                ))}
                              </div>
                            </div>
                          )}
                        {Array.isArray(msg.metadata?.generatedFiles) &&
                          (msg.metadata.generatedFiles as GeneratedAssetRecord[]).length > 0 && (
                            <div className="mt-3 space-y-2.5">
                              {(msg.metadata.generatedFiles as GeneratedAssetRecord[])
                                .filter((gf) => isMediaAssetRecord(gf))
                                .map((mf) => (
                                  <AuthenticatedMediaAsset key={mf.id} asset={mf} />
                                ))}
                              {(msg.metadata.generatedFiles as GeneratedAssetRecord[])
                                .filter((gf) => !isMediaAssetRecord(gf))
                                .map((gf) => (
                                  <GeneratedFileCard key={gf.id} file={gf} onPreview={(f) => setPreviewFile(f)} />
                                ))}
                            </div>
                          )}
                        {Boolean(msg.metadata?.mediaJob) && (
                          <InlineMediaJobCard
                            initialJob={msg.metadata.mediaJob as ActiveMediaJobInfo}
                            onJobFinished={() => {
                              if (conversation?.id) {
                                void onRefreshMessages(conversation.id);
                              }
                            }}
                          />
                        )}
                      </>
                    )}

                    {/* Message Actions */}
                    <div className="mt-3 pt-2 border-t border-slate-800/70 flex items-center justify-between gap-2 text-xs text-slate-400">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            void copyTextSafely(msg.content);
                            setCopiedId(msg.id);
                            setTimeout(() => setCopiedId(null), 1500);
                          }}
                          aria-label="Copy message"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-800 hover:text-white transition-colors"
                        >
                          {copiedId === msg.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedId === msg.id ? 'Copied' : 'Copy'}</span>
                        </button>

                        {isUser ? (
                          <button
                            type="button"
                            disabled={isStreaming || editingSaving}
                            onClick={() => {
                              setEditingMsgId(msg.id);
                              setEditingText(msg.content);
                            }}
                            aria-label="Edit message"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-800 hover:text-white disabled:opacity-40 transition-colors"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={isStreaming || editingSaving}
                              onClick={() => handleRegenerate(msg.id)}
                              aria-label="Regenerate response"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-800 hover:text-white disabled:opacity-40 transition-colors"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span>Regenerate</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleFeedback(msg.id, 'up')}
                              aria-label="Helpful response"
                              className={`p-1 rounded hover:bg-slate-800 transition-colors ${msg.feedback === 'up' ? 'text-emerald-400' : ''}`}
                            >
                              <ThumbsUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleFeedback(msg.id, 'down')}
                              aria-label="Unhelpful response"
                              className={`p-1 rounded hover:bg-slate-800 transition-colors ${msg.feedback === 'down' ? 'text-red-400' : ''}`}
                            >
                              <ThumbsDown className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={isStreaming || editingSaving}
                        onClick={() => handleDeleteMsg(msg.id)}
                        aria-label="Delete message"
                        className="p-1 rounded hover:bg-red-900/40 hover:text-red-300 disabled:opacity-40 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </article>
                );
              })}

              {/* Optimistic & In-Flight / Retryable Turns */}
              {visiblePendingTurns.map((turn) => {
                const userAlreadyPersisted =
                  turn.userMessageId === '__skip__' ||
                  (Boolean(turn.userMessageId) && messages.some((m) => m.id === turn.userMessageId));
                const assistantAlreadyPersisted =
                  Boolean(turn.assistantMessageId) && messages.some((m) => m.id === turn.assistantMessageId);

                const friendlyErr = turn.error ? friendlyErrorBanner(turn.error) : null;

                return (
                  <React.Fragment key={turn.turnId}>
                    {!userAlreadyPersisted && (
                      <article
                        data-testid="optimistic-user-message"
                        className="rounded-xl p-4 border bg-[#131d33] border-slate-700/70 ml-auto max-w-[90%] mp-msg-enter"
                      >
                        <div className="flex items-center justify-between gap-3 mb-2 text-xs text-slate-400">
                          <span className="font-semibold text-slate-200">You</span>
                          <span className="font-mono tabular-nums text-[11px]">
                            {new Date(turn.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                        {turn.userAttachmentNames.length > 0 && (
                          <div className="mb-2 flex flex-wrap gap-1.5">
                            {turn.userAttachmentNames.map((fname, idx) => (
                              <span
                                key={`${fname}-${idx}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 text-[11px] text-slate-300"
                              >
                                <FileText className="w-3 h-3 text-[#60a5fa]" aria-hidden="true" />
                                <span>{fname}</span>
                              </span>
                            ))}
                          </div>
                        )}
                        <p className="text-sm text-slate-100 whitespace-pre-wrap leading-relaxed">
                          {turn.userContent || 'Attached file'}
                        </p>
                      </article>
                    )}

                    {!assistantAlreadyPersisted && (
                      <article
                        data-testid="assistant-turn-placeholder"
                        className={`rounded-xl p-4 border mp-msg-enter ${
                          turn.status === 'failed'
                            ? 'border-amber-500/40 bg-[#0f172a]'
                            : 'border-[#3b82f6]/40 bg-[#0f172a]'
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs mb-2">
                          <span className="font-semibold text-[#60a5fa]">
                            <MoonProWordmark />
                          </span>
                          {turn.status === 'stopped' ? (
                            <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-medium text-amber-300">
                              Stopped
                            </span>
                          ) : turn.status !== 'failed' ? (
                            <span className="flex items-center gap-1.5 text-[#60a5fa]">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#3b82f6] mp-status-dot-pulse" />
                              <span>{turn.status === 'thinking' ? 'Thinking...' : 'Responding...'}</span>
                            </span>
                          ) : (
                            <span className="text-amber-400 font-medium">Needs Attention</span>
                          )}
                        </div>

                        {/* Live Tool Execution Progress Chips */}
                        {turn.tools.length > 0 && (
                          <div className="mb-3 flex flex-wrap gap-1.5">
                            {turn.tools.map((t, i) => (
                              <span
                                key={`${t.toolId}-${i}`}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-800/90 border border-slate-700/80 text-[11px] text-slate-200 mp-chip-enter"
                              >
                                {t.status === 'running' ? (
                                  <Loader2 className="w-3 h-3 text-[#60a5fa] animate-spin shrink-0" aria-hidden="true" />
                                ) : t.status === 'completed' ? (
                                  <Check className="w-3 h-3 text-emerald-400 shrink-0" aria-hidden="true" />
                                ) : (
                                  <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" aria-hidden="true" />
                                )}
                                <span>{t.label}</span>
                              </span>
                            ))}
                          </div>
                        )}

                        {turn.assistantContent ? (
                          <>
                            <div
                              className="moonpro-prose text-sm text-slate-100"
                              dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(turn.assistantContent) }}
                            />
                            {turn.webSources && turn.webSources.length > 0 && (
                              <div
                                data-testid="message-web-sources"
                                className="mt-3 pt-2.5 border-t border-slate-800/70 space-y-1.5"
                              >
                                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                                  <Globe className="w-3.5 h-3.5 text-[#60a5fa]" aria-hidden="true" />
                                  <span>Sources</span>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                  {turn.webSources.map((src, sIdx) => (
                                    <a
                                      key={`${src.url}-${sIdx}`}
                                      href={src.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-800 hover:border-[#3b82f6]/60 text-xs text-slate-200 transition-colors"
                                    >
                                      <div className="min-w-0">
                                        <div className="truncate font-medium text-[#93c5fd]">{src.title || src.domain}</div>
                                        <div className="truncate text-[10px] text-slate-400">{src.domain}</div>
                                      </div>
                                      <ExternalLink className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
                                    </a>
                                  ))}
                                </div>
                              </div>
                            )}
                            {turn.generatedFiles && turn.generatedFiles.length > 0 && (
                              <div className="mt-3 space-y-2.5">
                                {turn.generatedFiles
                                  .filter((gf) => isMediaAssetRecord(gf))
                                  .map((mf) => (
                                    <AuthenticatedMediaAsset key={mf.id} asset={mf} />
                                  ))}
                                {turn.generatedFiles
                                  .filter((gf) => !isMediaAssetRecord(gf))
                                  .map((gf) => (
                                    <GeneratedFileCard key={gf.id} file={gf} onPreview={(f) => setPreviewFile(f)} />
                                  ))}
                              </div>
                            )}
                            {turn.mediaJob && (
                              <InlineMediaJobCard
                                initialJob={turn.mediaJob}
                                onJobFinished={() => {
                                  if (turn.targetConversationId) {
                                    void onRefreshMessages(turn.targetConversationId);
                                  }
                                }}
                              />
                            )}
                          </>
                        ) : turn.status !== 'failed' && turn.status !== 'stopped' ? (
                          <div className="flex items-center gap-2.5 text-sm text-slate-300 py-1">
                            <span className="mp-thinking-dots flex items-center gap-1" aria-hidden="true">
                              <span />
                              <span />
                              <span />
                            </span>
                            <span>Thinking...</span>
                          </div>
                        ) : null}

                        {turn.status === 'stopped' && (
                          <div className="mt-3 pt-2 border-t border-slate-800/70 flex items-center justify-between text-xs text-slate-400">
                            <span>Response stopped before completion.</span>
                            <button
                              type="button"
                              onClick={() => void handleRetryTurn(turn)}
                              className="inline-flex items-center gap-1 text-[#60a5fa] hover:underline font-medium"
                            >
                              <RotateCcw className="w-3 h-3" aria-hidden="true" />
                              <span>Continue / Retry</span>
                            </button>
                          </div>
                        )}

                        {turn.status === 'failed' && friendlyErr && (
                          <div role="alert" className="mt-3 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-100">
                            <div className="font-semibold text-amber-300">{friendlyErr.title}</div>
                            <p className="mt-1 text-slate-200">{friendlyErr.body}</p>
                            <div className="mt-2.5 flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void handleRetryTurn(turn)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs font-semibold mp-interactive-btn"
                              >
                                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Retry</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingTurns((prev) => prev.filter((item) => item.turnId !== turn.turnId))
                                }
                                className="px-2.5 py-1.5 rounded-lg text-slate-400 hover:text-white text-xs"
                              >
                                Dismiss
                              </button>
                            </div>
                          </div>
                        )}
                      </article>
                    )}
                  </React.Fragment>
                );
              })}
            </>
          )}

          {/* Non-turn composer/upload/version alert */}
          {chatError && (
            <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-200 mp-alert-enter">
              <div className="flex items-center justify-between gap-2 font-semibold text-red-300">
                <span>{friendlyErrorBanner(chatError).title}</span>
                <button
                  type="button"
                  onClick={() => setChatError(null)}
                  aria-label="Dismiss error"
                  className="text-slate-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="mt-1 text-xs text-red-200">{friendlyErrorBanner(chatError).body}</p>
            </div>
          )}

          <div ref={endOfMessagesRef} />
        </div>
      </div>

      {/* Composer */}
      <div className="border-t border-[var(--mp-border)] bg-[#0b1120] px-4 sm:px-6 py-4 shrink-0">
        <div className="max-w-3xl mx-auto">
          {messages.length > 0 && messages[messages.length - 1].role === 'assistant' && !isStreaming && (
            <div className="mb-2 flex justify-end">
              <button
                type="button"
                onClick={handleContinue}
                className="text-xs text-[#60a5fa] hover:underline"
              >
                Continue last response
              </button>
            </div>
          )}

          {attachments.length > 0 && (
            <div className="mb-2.5 flex flex-wrap gap-2">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-slate-800 border border-slate-700 text-xs text-slate-200 mp-chip-enter"
                >
                  <FileText className="w-3.5 h-3.5 text-[#60a5fa]" aria-hidden="true" />
                  <span className="max-w-[160px] truncate">{att.originalName}</span>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((f) => f.id !== att.id))}
                    aria-label={`Remove ${att.originalName}`}
                    className="text-slate-400 hover:text-white"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {voiceNotice && (
            <div className="mb-2 text-xs text-amber-300 flex items-center justify-between bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-1.5 mp-alert-enter">
              <span>{voiceNotice}</span>
              <button type="button" onClick={() => setVoiceNotice(null)} aria-label="Dismiss voice notice">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <form onSubmit={handleSend} className="rounded-xl border border-slate-700/90 bg-[#111827] p-3 focus-within:border-[#3b82f6] mp-composer-shell">
            <label htmlFor="chat-composer" className="sr-only">Message MoonPro</label>
            <textarea
              id="chat-composer"
              rows={2}
              enterKeyHint="enter"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Message MoonPro... (Enter or Shift+Enter for new line; click Send to submit)"
              className="w-full resize-y min-h-[48px] max-h-[220px] bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none"
            />

            <div className="mt-2.5 pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleUploadFiles(e.target.files)}
                />
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleUploadFiles(e.target.files)}
                />

                <AiModeSelector
                  value={aiMode}
                  onChange={onSelectAiMode}
                  disabled={isStreaming}
                />

                <span className="hidden sm:inline-block h-4 w-px bg-slate-800 mx-0.5" aria-hidden="true" />

                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="Attach files"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-slate-800 transition-colors"
                >
                  <Paperclip className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{uploading ? 'Uploading...' : 'Attach'}</span>
                </button>

                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => imageInputRef.current?.click()}
                  aria-label="Attach image"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-slate-800 transition-colors"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Image</span>
                </button>

                <button
                  type="button"
                  onClick={handleVoiceInput}
                  aria-label="Voice input"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-slate-800 transition-colors"
                >
                  <Mic className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Voice</span>
                </button>

                {selectedAiVersion === 'moonpro-1.0.1' && (
                  <div className="inline-flex items-center gap-1.5">
                    <select
                      aria-label="Video duration preset"
                      value={videoDurationPreset}
                      onChange={(e) =>
                        setVideoDurationPreset(e.target.value as 'auto' | '10' | '30' | '60' | 'custom')
                      }
                      className="h-7 px-2 rounded-md bg-[#0b1120] border border-slate-700/80 text-[11px] text-slate-300 focus:outline-none focus:border-[#3b82f6]"
                      title="Video generation duration (for MoonPro 1.0.1 video prompts)"
                    >
                      <option value="auto">Video: Auto (10s)</option>
                      <option value="10">Video: 10s</option>
                      <option value="30">Video: 30s</option>
                      <option value="60">Video: 60s</option>
                      <option value="custom">Video: Custom</option>
                    </select>
                    {videoDurationPreset === 'custom' && (
                      <input
                        type="number"
                        min={1}
                        max={3600}
                        value={customVideoSeconds}
                        onChange={(e) => setCustomVideoSeconds(e.target.value)}
                        aria-label="Custom video duration in seconds"
                        className="w-20 h-7 px-2 rounded-md bg-[#0b1120] border border-slate-700/80 text-[11px] text-white font-mono tabular-nums focus:outline-none focus:border-[#3b82f6]"
                        placeholder="1-3600s"
                      />
                    )}
                  </div>
                )}

                {selectedVersion !== 'moonpro' && (
                  <span className="inline-flex items-center gap-1 text-xs text-amber-400">
                    <Lock className="w-3 h-3" /> Locked
                  </span>
                )}
              </div>

              {isStreaming ? (
                <button
                  type="button"
                  onClick={handleStop}
                  aria-label="Stop generation"
                  data-testid="stop-generation-btn"
                  title="Stop generation"
                  className="relative inline-flex items-center justify-center w-9 h-9 rounded-full bg-[#172136] border border-[#3b82f6]/40 hover:bg-[#1e293b] text-white transition-colors mp-interactive-btn"
                >
                  <span
                    aria-hidden="true"
                    className="absolute inset-0 rounded-full border-2 border-transparent border-t-[#60a5fa] border-r-[#3b82f6] mp-stop-ring"
                  />
                  <Square className="w-3.5 h-3.5 fill-current text-white relative z-10" aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim() && attachments.length === 0}
                  aria-label="Send message"
                  data-testid="send-message-btn"
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-40 text-white text-xs font-semibold mp-interactive-btn"
                >
                  <span>Send</span>
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </form>
        </div>
      </div>

      <GeneratedFilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />
    </div>
  );
};
