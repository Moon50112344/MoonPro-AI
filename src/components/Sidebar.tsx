import React, { useState } from 'react';
import {
  Archive,
  BarChart3,
  Bot,
  Code2,
  Download,
  FolderKanban,
  LogOut,
  MessageSquarePlus,
  Pencil,
  Pin,
  Search,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ConversationSummary, UserProfile } from '../types/moonpro';
import { MoonProWordmark, MoonStudioLogo, MoonStudioWordmark } from './BrandMark';

export type AppSection =
  | 'chat'
  | 'projects'
  | 'assistants'
  | 'workspace'
  | 'data'
  | 'multimodal'
  | 'settings'
  | 'admin';

interface SidebarProps {
  user: UserProfile;
  activeSection: AppSection;
  onSelectSection: (s: AppSection) => void;
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  searchQuery: string;
  showArchived: boolean;
  onSearchChange: (q: string) => void;
  onToggleArchived: () => void;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, nextTitle: string) => void;
  onTogglePin: (id: string, pinned: boolean) => void;
  onToggleArchive: (id: string, archived: boolean) => void;
  onExportConversation: (id: string, format: 'md' | 'json') => void;
  onDeleteConversation: (id: string) => void;
  onLogout: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  user,
  activeSection,
  onSelectSection,
  conversations,
  activeConversationId,
  searchQuery,
  showArchived,
  onSearchChange,
  onToggleArchived,
  onNewChat,
  onSelectConversation,
  onRenameConversation,
  onTogglePin,
  onToggleArchive,
  onExportConversation,
  onDeleteConversation,
  onLogout,
  mobileOpen,
  onCloseMobile,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');

  const navItems: Array<{ id: AppSection; label: string; icon: React.ReactNode }> = [
    { id: 'projects', label: 'Projects', icon: <FolderKanban className="w-4 h-4" /> },
    { id: 'assistants', label: 'Custom AI', icon: <Bot className="w-4 h-4" /> },
    { id: 'workspace', label: 'Workspace', icon: <Code2 className="w-4 h-4" /> },
    { id: 'data', label: 'Data & Files', icon: <BarChart3 className="w-4 h-4" /> },
    { id: 'multimodal', label: 'Multimodal & Web', icon: <Sparkles className="w-4 h-4" /> },
    { id: 'settings', label: 'Settings & API', icon: <Settings className="w-4 h-4" /> },
  ];

  if (user.role === 'admin') {
    navItems.push({ id: 'admin', label: 'Admin Console', icon: <Shield className="w-4 h-4" /> });
  }

  const content = (
    <aside className="w-72 h-full flex flex-col bg-[#080d1a] border-r border-slate-800/80 text-slate-200 select-none">
      {/* Brand + New Chat */}
      <div className="p-4 border-b border-slate-800/80">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <MoonStudioLogo size="sm" />
            <div className="min-w-0">
              <div className="font-display text-lg font-bold tracking-tight leading-tight">
                <MoonProWordmark />
              </div>
              <div className="text-[11px] text-slate-300 truncate">
                Power by <MoonStudioWordmark className="font-medium" />
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="lg:hidden p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 mp-interactive-btn"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="mt-4 w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-sm font-semibold mp-interactive-btn"
        >
          <MessageSquarePlus className="w-4 h-4" aria-hidden="true" />
          <span>New Chat</span>
        </button>
      </div>

      {/* Main Navigation */}
      <nav aria-label="Main workspace navigation" className="px-3 py-3 border-b border-slate-800/80 space-y-1">
        {navItems.map((item) => {
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-150 whitespace-nowrap ${
                active
                  ? 'bg-[#3b82f6]/15 text-[#60a5fa] translate-x-0.5'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Search & History Filter */}
      <div className="px-3 pt-3 pb-2 space-y-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search conversations..."
            aria-label="Search conversations"
            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#111827] border border-slate-800 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-[#3b82f6] transition-colors"
          />
        </div>
        <div className="flex items-center justify-between px-1 text-[11px] text-slate-400">
          <span>{showArchived ? 'Archived History' : 'Conversation History'}</span>
          <button
            type="button"
            onClick={onToggleArchived}
            className="hover:text-white underline underline-offset-2"
          >
            {showArchived ? 'Show Active' : 'Archived'}
          </button>
        </div>
      </div>

      {/* Conversation List */}
      <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-1">
        {conversations.length === 0 ? (
          <p className="px-3 py-6 text-xs text-slate-500 text-center">
            {searchQuery ? 'No matching conversations.' : 'No conversations yet.'}
          </p>
        ) : (
          conversations.map((conv) => {
            const isActive = activeSection === 'chat' && activeConversationId === conv.id;
            return (
              <div
                key={conv.id}
                className={`group rounded-lg px-2.5 py-2 transition-colors duration-150 ${
                  isActive ? 'bg-slate-800/90 text-white' : 'hover:bg-slate-800/40 text-slate-300'
                }`}
              >
                {editingId === conv.id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (editTitle.trim()) {
                        onRenameConversation(conv.id, editTitle.trim());
                      }
                      setEditingId(null);
                    }}
                    className="flex items-center gap-1"
                  >
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      autoFocus
                      onBlur={() => setEditingId(null)}
                      className="w-full px-2 py-1 rounded bg-[#0b1120] border border-[#3b82f6] text-xs text-white"
                    />
                  </form>
                ) : (
                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectConversation(conv.id);
                        onCloseMobile();
                      }}
                      className="flex-1 text-left truncate text-xs font-medium py-0.5 flex items-center gap-1.5"
                    >
                      {conv.isPinned && <Pin className="w-3 h-3 text-[#60a5fa] shrink-0" aria-label="Pinned" />}
                      <span className="truncate">{conv.title}</span>
                    </button>

                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(conv.id);
                          setEditTitle(conv.title);
                        }}
                        aria-label={`Rename ${conv.title}`}
                        className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-white"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onTogglePin(conv.id, !conv.isPinned)}
                        aria-label={conv.isPinned ? `Unpin ${conv.title}` : `Pin ${conv.title}`}
                        className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-white"
                      >
                        <Pin className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleArchive(conv.id, !conv.isArchived)}
                        aria-label={conv.isArchived ? `Unarchive ${conv.title}` : `Archive ${conv.title}`}
                        className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-white"
                      >
                        <Archive className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onExportConversation(conv.id, 'md')}
                        aria-label={`Export ${conv.title}`}
                        className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-white"
                      >
                        <Download className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteConversation(conv.id)}
                        aria-label={`Delete ${conv.title}`}
                        className="p-1 rounded hover:bg-red-900/50 text-slate-400 hover:text-red-300"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* User Profile Footer */}
      <div className="p-3 border-t border-slate-800/80 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-white truncate">{user.displayName}</div>
          <div className="text-[11px] text-slate-400 truncate">
            {user.username} · {user.role}
          </div>
        </div>
        <button
          type="button"
          onClick={onLogout}
          aria-label="Sign out"
          className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 mp-interactive-btn shrink-0"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden lg:block h-full shrink-0">{content}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="fixed inset-0 bg-black/60 mp-backdrop-enter" onClick={onCloseMobile} />
          <div className="relative z-10 h-full mp-drawer-enter">{content}</div>
        </div>
      )}
    </>
  );
};
