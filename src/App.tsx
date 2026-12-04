import { useEffect, useState } from 'react';
import { Menu } from 'lucide-react';
import { AdminView } from './components/AdminView';
import { AssistantsView } from './components/AssistantsView';
import { AuthModal } from './components/AuthModal';
import { MoonProWordmark, MoonStudioLogo, MoonStudioWordmark } from './components/BrandMark';
import { ChatView } from './components/ChatView';
import { DataStudioView } from './components/DataStudioView';
import { LandingPage } from './components/LandingPage';
import { MultimodalView } from './components/MultimodalView';
import { ProjectsView } from './components/ProjectsView';
import { SettingsView } from './components/SettingsView';
import { type AppSection, Sidebar } from './components/Sidebar';
import { WorkspaceView } from './components/WorkspaceView';
import type {
  AiMode,
  BootstrapStage,
  CapabilitySnapshot,
  ChatMessage,
  ConversationSummary,
  UserProfile,
  UserSettings,
} from './types/moonpro';
import {
  apiRequest,
  clearSessionToken,
  downloadAuthenticatedFile,
  setSessionToken,
  setUnauthorizedHandler,
} from './utils/api';

const ACTIVE_BOOTSTRAP_STAGES: BootstrapStage[] = [
  'idle',
  'checking_local_models',
  'preparing_installation',
  'downloading_model',
  'verifying_model',
  'initializing_engine',
  'testing_model',
];

export default function App() {
  const [bootLoading, setBootLoading] = useState(true);
  const [requiresAdminSetup, setRequiresAdminSetup] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'landing' | 'app'>('landing');

  const [snapshot, setSnapshot] = useState<CapabilitySnapshot | null>(null);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [activeSection, setActiveSection] = useState<AppSection>('chat');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [selectedModelId, setSelectedModelId] = useState('');
  const [selectedAiVersion, setSelectedAiVersion] = useState('moonpro-1.0.0');
  const [aiMode, setAiMode] = useState<AiMode>('fast');

  const loadCapabilities = async () => {
    try {
      const cap = await apiRequest<CapabilitySnapshot>('/api/capabilities');
      setSnapshot(cap);
      setSelectedModelId((prev) => {
        if (prev && cap.models.some((m) => m.id === prev && m.health === 'healthy')) {
          return prev;
        }
        const healthy = cap.models.find((m) => m.modality === 'text' && m.health === 'healthy');
        return healthy ? healthy.id : prev;
      });
    } catch {
      // ignore initial probe errors
    }
  };

  const loadUserWorkspace = async () => {
    const [convRes, setRes] = await Promise.all([
      apiRequest<{ conversations: ConversationSummary[] }>(
        `/api/conversations?archived=${showArchived ? '1' : '0'}&q=${encodeURIComponent(searchQuery)}`
      ),
      apiRequest<{ settings: UserSettings }>('/api/settings'),
    ]);
    setConversations(convRes.conversations);
    setSettings(setRes.settings);
    if (setRes.settings.theme === 'light') {
      document.documentElement.classList.remove('dark');
    } else {
      document.documentElement.classList.add('dark');
    }
    if (setRes.settings.preferredModelId) {
      setSelectedModelId(setRes.settings.preferredModelId);
    }
    if (setRes.settings.aiVersion) {
      setSelectedAiVersion(setRes.settings.aiVersion);
    }
    if (setRes.settings.aiMode === 'thinking' || setRes.settings.aiMode === 'fast') {
      setAiMode(setRes.settings.aiMode);
    }
  };

  const loadConversationMessages = async (convId: string) => {
    const res = await apiRequest<{ conversation: ConversationSummary; messages: ChatMessage[] }>(
      `/api/conversations/${convId}`
    );
    setActiveConversationId(convId);
    setMessages(res.messages);
    if (res.conversation.aiMode === 'thinking' || res.conversation.aiMode === 'fast') {
      setAiMode(res.conversation.aiMode);
    }
    if (res.conversation.aiVersion) {
      setSelectedAiVersion(res.conversation.aiVersion);
    }
  };

  const handleSelectAiVersion = async (nextVersion: string) => {
    setSelectedAiVersion(nextVersion);
    setSettings((prev) => (prev ? { ...prev, aiVersion: nextVersion } : prev));
    try {
      await apiRequest('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ aiVersion: nextVersion }),
      });
      if (activeConversationId) {
        await apiRequest(`/api/conversations/${activeConversationId}`, {
          method: 'PATCH',
          body: JSON.stringify({ aiVersion: nextVersion }),
        });
      }
    } catch {
      // Keep optimistic selection while UI handles explicit server rejections if triggered on send
    }
  };

  const handleSelectAiMode = async (nextMode: AiMode) => {
    setAiMode(nextMode);
    setSettings((prev) => (prev ? { ...prev, aiMode: nextMode } : prev));
    try {
      await apiRequest('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ aiMode: nextMode }),
      });
      if (activeConversationId) {
        await apiRequest(`/api/conversations/${activeConversationId}`, {
          method: 'PATCH',
          body: JSON.stringify({ aiMode: nextMode }),
        });
      }
    } catch {
      // Keep local selection active even if background preference save is interrupted
    }
  };

  useEffect(() => {
    setUnauthorizedHandler((info) => {
      clearSessionToken();
      setUser(null);
      setSessionNotice(
        info.code === 'SESSION_EXPIRED'
          ? 'Your session has expired. Please sign in again to continue.'
          : info.message || 'Your session ended. Please sign in again.'
      );
      setShowAuthModal(true);
    });

    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    document.documentElement.classList.add('dark');
    const bootstrap = async () => {
      try {
        const [authRes] = await Promise.all([
          apiRequest<{
            requiresAdminSetup: boolean;
            authenticated: boolean;
            sessionToken?: string | null;
            authFailureCode?: string | null;
            user: UserProfile | null;
          }>('/api/auth/status'),
          loadCapabilities(),
        ]);
        setRequiresAdminSetup(authRes.requiresAdminSetup);
        if (authRes.authenticated && authRes.user) {
          if (authRes.sessionToken) {
            setSessionToken(authRes.sessionToken);
          }
          setUser(authRes.user);
          setViewMode('app');
          await loadUserWorkspace();
        } else {
          clearSessionToken();
          if (authRes.authFailureCode === 'SESSION_EXPIRED') {
            setSessionNotice('Your previous session expired. Please sign in again.');
            setShowAuthModal(true);
          } else if (new URLSearchParams(window.location.search).get('autostart') === '1') {
            setShowAuthModal(true);
          }
        }
      } finally {
        setBootLoading(false);
      }
    };
    void bootstrap();
  }, []);

  // Poll capabilities smoothly while local model installation or engine initialization is active
  const bootstrapStage = snapshot?.modelBootstrap?.stage;
  useEffect(() => {
    if (!bootstrapStage || !ACTIVE_BOOTSTRAP_STAGES.includes(bootstrapStage)) {
      return;
    }
    const timer = setInterval(() => {
      void loadCapabilities();
    }, 2500);
    return () => clearInterval(timer);
  }, [bootstrapStage]);

  useEffect(() => {
    if (user) {
      void apiRequest<{ conversations: ConversationSummary[] }>(
        `/api/conversations?archived=${showArchived ? '1' : '0'}&q=${encodeURIComponent(searchQuery)}`
      )
        .then((r) => setConversations(r.conversations))
        .catch(() => {
          // 401 handled globally via unauthorizedHandler
        });
    }
  }, [searchQuery, showArchived, user?.id]);

  const handleAuthenticated = async (authedUser: UserProfile) => {
    setUser(authedUser);
    setRequiresAdminSetup(false);
    setSessionNotice(null);
    setShowAuthModal(false);
    setViewMode('app');
    await Promise.all([loadUserWorkspace(), loadCapabilities()]);
  };

  const handleStartChatting = () => {
    if (user) {
      setViewMode('app');
    } else {
      setSessionNotice(null);
      setShowAuthModal(true);
    }
  };

  const handleNewChat = () => {
    setActiveSection('chat');
    setActiveConversationId(null);
    setMessages([]);
    if (settings?.aiVersion) {
      setSelectedAiVersion(settings.aiVersion);
    }
  };

  const handleSelectConversation = async (id: string) => {
    setActiveSection('chat');
    await loadConversationMessages(id);
  };

  const handleRenameConversation = async (id: string, nextTitle: string) => {
    await apiRequest(`/api/conversations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: nextTitle }),
    });
    await loadUserWorkspace();
  };

  const handleTogglePin = async (id: string, pinned: boolean) => {
    await apiRequest(`/api/conversations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isPinned: pinned }),
    });
    await loadUserWorkspace();
  };

  const handleToggleArchive = async (id: string, archived: boolean) => {
    await apiRequest(`/api/conversations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isArchived: archived }),
    });
    if (activeConversationId === id) {
      setActiveConversationId(null);
      setMessages([]);
    }
    await loadUserWorkspace();
  };

  const handleExportConversation = (id: string, format: 'md' | 'json') => {
    void downloadAuthenticatedFile(
      `/api/conversations/${id}/export?format=${format}`,
      `conversation-${id}.${format}`
    );
  };

  const handleDeleteConversation = async (id: string) => {
    await apiRequest(`/api/conversations/${id}`, { method: 'DELETE' });
    if (activeConversationId === id) {
      setActiveConversationId(null);
      setMessages([]);
    }
    await loadUserWorkspace();
  };

  const handleStartProjectChat = async (projectId: string) => {
    const res = await apiRequest<{ conversation: ConversationSummary }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({ title: 'Project Conversation', projectId }),
    });
    await loadUserWorkspace();
    await handleSelectConversation(res.conversation.id);
  };

  const handleStartAssistantChat = async (assistantId: string, modelId: string | null) => {
    const res = await apiRequest<{ conversation: ConversationSummary }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({ title: 'Assistant Conversation', assistantId, modelId }),
    });
    await loadUserWorkspace();
    await handleSelectConversation(res.conversation.id);
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } finally {
      clearSessionToken();
      setUser(null);
      setConversations([]);
      setActiveConversationId(null);
      setMessages([]);
      setSessionNotice(null);
      setViewMode('landing');
    }
  };

  if (bootLoading) {
    return (
      <div className="min-h-screen bg-[#0b1120] text-[#f8fafc] flex items-center justify-center">
        <div className="text-center flex flex-col items-center gap-3 mp-hero-stagger-1">
          <MoonStudioLogo size="lg" />
          <div>
            <div className="font-display text-xl font-bold">
              <MoonProWordmark />
            </div>
            <div className="mt-1 text-xs text-slate-300">
              Power by <MoonStudioWordmark className="font-medium" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  const activeConversation = conversations.find((c) => c.id === activeConversationId) || null;

  return (
    <>
      {viewMode === 'landing' || !user ? (
        <LandingPage user={user} snapshot={snapshot} onStartChatting={handleStartChatting} />
      ) : (
        <div className="h-screen w-screen overflow-hidden flex bg-[var(--mp-bg)] text-[var(--mp-text)]">
          <Sidebar
            user={user}
            activeSection={activeSection}
            onSelectSection={setActiveSection}
            conversations={conversations}
            activeConversationId={activeConversationId}
            searchQuery={searchQuery}
            showArchived={showArchived}
            onSearchChange={setSearchQuery}
            onToggleArchived={() => setShowArchived((s) => !s)}
            onNewChat={handleNewChat}
            onSelectConversation={handleSelectConversation}
            onRenameConversation={handleRenameConversation}
            onTogglePin={handleTogglePin}
            onToggleArchive={handleToggleArchive}
            onExportConversation={handleExportConversation}
            onDeleteConversation={handleDeleteConversation}
            onLogout={handleLogout}
            mobileOpen={mobileMenuOpen}
            onCloseMobile={() => setMobileMenuOpen(false)}
          />

          <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
            {/* Mobile Top Header */}
            <header className="lg:hidden h-12 px-4 border-b border-slate-800 flex items-center justify-between bg-[#080d1a] shrink-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation menu"
                className="p-1.5 rounded-lg text-slate-300 hover:text-white mp-interactive-btn"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-2">
                <MoonStudioLogo size="xs" />
                <span className="font-display text-sm font-bold">
                  <MoonProWordmark />
                </span>
              </div>
              <button
                type="button"
                onClick={() => setViewMode('landing')}
                className="text-xs text-[#60a5fa] hover:text-white"
              >
                Overview
              </button>
            </header>

            <main key={activeSection} className="flex-1 flex flex-col min-h-0 overflow-hidden mp-view-enter">
              {activeSection === 'chat' && (
                <ChatView
                  conversation={activeConversation}
                  messages={messages}
                  snapshot={snapshot}
                  selectedModelId={selectedModelId}
                  onSelectModelId={setSelectedModelId}
                  selectedAiVersion={selectedAiVersion}
                  onSelectAiVersion={handleSelectAiVersion}
                  aiMode={aiMode}
                  onSelectAiMode={handleSelectAiMode}
                  onOpenAdminConsole={user.role === 'admin' ? () => setActiveSection('admin') : undefined}
                  onConversationCreatedOrUpdated={async (cid) => {
                    setActiveConversationId(cid);
                    await loadUserWorkspace();
                    if (snapshot?.capabilities.find((c) => c.id === 'chat_inference')?.status !== 'available') {
                      await loadCapabilities();
                    }
                  }}
                  onRefreshMessages={loadConversationMessages}
                />
              )}

              {activeSection === 'projects' && (
                <ProjectsView
                  onStartProjectChat={handleStartProjectChat}
                  onOpenConversation={handleSelectConversation}
                />
              )}

              {activeSection === 'assistants' && (
                <AssistantsView
                  snapshot={snapshot}
                  onStartAssistantChat={handleStartAssistantChat}
                />
              )}

              {activeSection === 'workspace' && <WorkspaceView />}

              {activeSection === 'data' && <DataStudioView />}

              {activeSection === 'multimodal' && <MultimodalView snapshot={snapshot} />}

              {activeSection === 'settings' && (
                <SettingsView
                  user={user}
                  settings={settings}
                  snapshot={snapshot}
                  onSettingsUpdated={loadUserWorkspace}
                  onAccountDeleted={() => {
                    clearSessionToken();
                    setUser(null);
                    setViewMode('landing');
                  }}
                />
              )}

              {activeSection === 'admin' && user.role === 'admin' && (
                <AdminView onCapabilityChanged={loadCapabilities} />
              )}
            </main>
          </div>
        </div>
      )}

      {showAuthModal && (
        <AuthModal
          requiresAdminSetup={requiresAdminSetup}
          sessionNotice={sessionNotice}
          onClose={() => setShowAuthModal(false)}
          onAuthenticated={handleAuthenticated}
        />
      )}
    </>
  );
}
