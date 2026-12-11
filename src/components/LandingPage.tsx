import React, { useEffect, useRef } from 'react';
import {
  ArrowRight,
  BarChart3,
  Bot,
  Calculator,
  Code2,
  FileSearch,
  FileText,
  FolderKanban,
  Globe,
  Image as ImageIcon,
  Layers,
  Lock,
  MessageSquare,
  Mic,
  ScanText,
  ShieldCheck,
  Sparkles,
  Video,
} from 'lucide-react';
import type { CapabilitySnapshot, UserProfile } from '../types/moonpro';
import { MoonProWordmark, MoonStudioLogo, MoonStudioWordmark } from './BrandMark';

interface LandingPageProps {
  user: UserProfile | null;
  snapshot: CapabilitySnapshot | null;
  onStartChatting: () => void;
}

const CAPABILITY_SECTIONS = [
  {
    id: 'conversations',
    title: 'AI Conversations',
    icon: MessageSquare,
    summary: 'Thoughtful, context-aware dialogue designed to help you think, write, and solve problems faster.',
    points: [
      'Natural conversations that adapt to your tone and goals',
      'Clear answers to complex multi-step questions',
      'Structured reasoning and step-by-step explanations',
      'Context-aware responses across long threads',
      'Searchable, organized conversation history',
    ],
  },
  {
    id: 'creativity',
    title: 'AI Creativity',
    icon: ImageIcon,
    summary: 'Visual and creative tools built into the same workspace when supported models are enabled.',
    points: [
      'AI image generation for concepts and visual drafts',
      'Image understanding for screenshots, diagrams, and text',
      'Video generation when available on supported editions',
      'Video analysis with frame-by-frame inspection',
      'Creative assistance for writing, storytelling, and ideas',
    ],
  },
  {
    id: 'productivity',
    title: 'AI Productivity',
    icon: FileText,
    summary: 'Turn dense documents, reports, and spreadsheets into actionable insights and exportable files.',
    points: [
      'Instant document analysis across PDFs and text files',
      'Drag-and-drop file uploads directly inside chat',
      'Concise document summarization with key takeaways',
      'Spreadsheet analysis for CSV and Excel workbooks',
      'Interactive data visualization and chart summaries',
      'Downloadable file generation in PDF, DOCX, XLSX, and Markdown',
    ],
  },
  {
    id: 'programming',
    title: 'AI Programming',
    icon: Code2,
    summary: 'Write, debug, and refine software with an integrated multi-file editor right next to your assistant.',
    points: [
      'Accurate code generation from plain-language specs',
      'Step-by-step debugging assistance for tricky errors',
      'Clear code explanations for unfamiliar repositories',
      'Guided refactoring for cleaner, safer structure',
      'Support across TypeScript, Python, SQL, web, and more',
      'Dedicated Code Workspace with version history snapshots',
    ],
  },
  {
    id: 'voice',
    title: 'Voice',
    icon: Mic,
    summary: 'Speak naturally or listen back when local voice modules are enabled in your workspace.',
    points: [
      'Hands-free voice conversations inside the composer',
      'Speech recognition for dictating prompts and audio files',
      'Natural AI voice responses when voice synthesis is active',
      'Seamless audio file processing within Multimodal Studio',
    ],
  },
  {
    id: 'research',
    title: 'Research',
    icon: Globe,
    summary: 'Verify facts, gather background context, and compare perspectives with clear source links.',
    points: [
      'Live web research directly from conversations or Research Studio',
      'Source-based answers referencing readable web excerpts',
      'Side-by-side information comparison across topics and docs',
      'Clean research summaries ready for sharing or export',
    ],
  },
  {
    id: 'workspace',
    title: 'Personal Workspace',
    icon: FolderKanban,
    summary: 'Keep every goal, preference, and specialized workflow organized in a space built around you.',
    points: [
      'Dedicated Projects with focused knowledge files',
      'User-controlled Memory that remembers key context',
      'Custom AI assistants tailored to specific roles',
      'Personalized instructions per project or assistant',
      'Pinned, searchable, and exportable conversation folders',
    ],
  },
];

const FEATURED_TOOLS = [
  {
    name: 'Precision Calculator',
    description: 'Exact arithmetic, percentages, scientific functions, and unit conversions verified automatically.',
    icon: Calculator,
  },
  {
    name: 'Image Text Reader (OCR)',
    description: 'Extract printed text from screenshots, scanned notes, and photos straight into your workflow.',
    icon: ScanText,
  },
  {
    name: 'Document Intelligence',
    description: 'Read, summarize, and compare PDF, Word, Markdown, and source files in seconds.',
    icon: FileSearch,
  },
  {
    name: 'Data & Chart Studio',
    description: 'Inspect spreadsheets, compute distributions, and explore trends with clean visual charts.',
    icon: BarChart3,
  },
  {
    name: 'Web Research Assistant',
    description: 'Look up public information, inspect web pages, and synthesize clear cited summaries.',
    icon: Globe,
  },
  {
    name: 'Custom Assistants',
    description: 'Design specialized helpers with focused instructions and curated tool permissions.',
    icon: Bot,
  },
];

export const LandingPage: React.FC<LandingPageProps> = ({ user, snapshot, onStartChatting }) => {
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const targets = Array.from(root.querySelectorAll('.mp-reveal'));
    if (!('IntersectionObserver' in window)) {
      targets.forEach((el) => el.classList.add('mp-revealed'));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('mp-revealed');
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.08 }
    );

    targets.forEach((el) => observer.observe(el));
    const fallbackTimer = setTimeout(() => {
      targets.forEach((el) => el.classList.add('mp-revealed'));
    }, 800);

    return () => {
      observer.disconnect();
      clearTimeout(fallbackTimer);
    };
  }, []);

  const versions = snapshot?.versions || [
    {
      versionId: 'moonpro',
      displayName: 'MoonPro',
      badgeLabel: 'Available version',
      status: 'available',
      description:
        'Your core intelligent workspace for private AI conversations, writing, coding, file analysis, data insights, web research, and MoonPro 1.0.1 image & video generation.',
      capabilities: [],
    },
    {
      versionId: 'moonpro_plus',
      displayName: 'MoonPro+',
      badgeLabel: 'Locked',
      status: 'locked',
      description:
        'Upcoming Moon Studio edition focused on expanded context, team workspaces, and deeper analytical capacity.',
      capabilities: [],
    },
    {
      versionId: 'moonpro_plusplus',
      displayName: 'MoonPro++',
      badgeLabel: 'Locked',
      status: 'locked',
      description:
        'Upcoming Moon Studio flagship edition designed for large-scale studio workflows and real-time interactive voice.',
      capabilities: [],
    },
  ];

  const chatCapability = snapshot?.capabilities.find((c) => c.id === 'chat_inference');
  const bootstrap = snapshot?.modelBootstrap;
  const assistantStatusText =
    chatCapability?.status === 'available'
      ? 'MoonPro 1.0.0 is ready'
      : bootstrap &&
          ['idle', 'checking_local_models', 'preparing_installation', 'downloading_model', 'verifying_model', 'initializing_engine', 'testing_model'].includes(
            bootstrap.stage
          )
        ? 'MoonPro 1.0.0 is initializing'
        : 'Private AI Workspace';

  return (
    <div ref={rootRef} className="min-h-screen bg-[#0b1120] text-[#f8fafc] flex flex-col">
      {/* Navigation Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#0b1120]/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a href="#top" className="flex items-center gap-2.5 font-display text-xl font-bold tracking-tight whitespace-nowrap shrink-0">
            <MoonStudioLogo size="sm" />
            <MoonProWordmark />
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-300">
            <a href="#capabilities" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Capabilities
            </a>
            <a href="#tools" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              AI Tools
            </a>
            <a href="#editions" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Editions
            </a>
            <a href="#privacy" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Privacy
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={onStartChatting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-sm font-semibold whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#60a5fa] mp-interactive-btn"
            >
              <span>{user ? 'Open Workspace' : 'Start Chatting'}</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="flex-1">
        {/* 1. Hero Section */}
        <section className="max-w-6xl mx-auto px-6 pt-14 pb-16 lg:pt-20 lg:pb-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-7 flex flex-col justify-center">
              <div className="flex items-center gap-3.5 mb-5 mp-hero-stagger-1">
                <MoonStudioLogo size="lg" />
                <div>
                  <span className="text-xs font-medium tracking-wide uppercase text-[#60a5fa]">
                    Power by <MoonStudioWordmark className="font-semibold" />
                  </span>
                  <h1 className="font-display text-4xl sm:text-5xl lg:text-[3.4rem] font-bold tracking-tight leading-[1.08] text-white">
                    <MoonProWordmark />
                  </h1>
                </div>
              </div>

              <p className="text-xl sm:text-2xl font-display font-semibold text-slate-100 leading-snug max-w-2xl mp-hero-stagger-2">
                Your intelligent workspace for conversations, creativity, research, and productivity.
              </p>

              <p className="mt-4 text-base text-slate-300 leading-relaxed max-w-2xl mp-hero-stagger-2">
                Chat naturally, analyze documents and spreadsheets, write and refine code, extract text from images,
                research topics with sources, and organize your ideas inside isolated personal projects — all in one calm, private workspace.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4 mp-hero-stagger-2">
                <button
                  type="button"
                  onClick={onStartChatting}
                  className="inline-flex items-center gap-2.5 px-6 py-3 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white font-semibold text-base whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#60a5fa] mp-interactive-btn"
                >
                  <span>{user ? 'Open Workspace' : 'Start Chatting'}</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
                <a
                  href="#capabilities"
                  className="inline-flex items-center px-5 py-3 rounded-lg border border-slate-700/80 hover:border-slate-500 text-slate-200 hover:text-white text-sm font-medium whitespace-nowrap shrink-0 mp-interactive-btn"
                >
                  See What MoonPro Can Do
                </a>
              </div>

              <div className="mt-9 pt-6 border-t border-slate-800/80 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-400 mp-hero-stagger-2">
                <span className="inline-flex items-center gap-1.5 text-slate-300">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                  <span>{assistantStatusText}</span>
                </span>
                <span aria-hidden="true">·</span>
                <span>Private & self-hosted</span>
                <span aria-hidden="true">·</span>
                <span>Built for focus & clarity</span>
              </div>
            </div>

            {/* Right Product Workspace Preview */}
            <div className="lg:col-span-5 mp-hero-card-enter">
              <div className="rounded-2xl border border-slate-800 bg-[#111827] p-5 shadow-2xl space-y-4 mp-card-hover">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3 text-xs">
                  <div className="flex items-center gap-2 font-medium text-slate-200">
                    <Sparkles className="w-4 h-4 text-[#60a5fa]" aria-hidden="true" />
                    <span>MoonPro Workspace Preview</span>
                  </div>
                  <span className="text-[11px] text-emerald-400 font-medium">MoonPro 1.0.0</span>
                </div>

                <div className="space-y-3 text-xs">
                  <div className="rounded-xl bg-[#131d33] border border-slate-700/60 p-3 ml-6 text-slate-100">
                    Summarize the Q3 report, calculate the 18% growth target, and draft clean action items for the team.
                  </div>

                  <div className="rounded-xl bg-[#0b1120] border border-slate-800 p-3.5 space-y-2.5">
                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-[#60a5fa]">Document Reader</span>
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-emerald-400">Calculator</span>
                    </div>
                    <p className="text-slate-200 leading-relaxed">
                      I extracted 3 key priorities from your report and calculated the updated Q4 target at{' '}
                      <strong className="text-white">118% of baseline</strong>. Ready to export as a formatted brief or spreadsheet.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-800 text-[11px] text-slate-300">
                  <div className="rounded-lg bg-[#0b1120] border border-slate-800/80 p-2.5 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" aria-hidden="true" />
                    <span className="truncate">Docs & Sheets</span>
                  </div>
                  <div className="rounded-lg bg-[#0b1120] border border-slate-800/80 p-2.5 flex items-center gap-1.5">
                    <Code2 className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" aria-hidden="true" />
                    <span className="truncate">Code Editor</span>
                  </div>
                  <div className="rounded-lg bg-[#0b1120] border border-slate-800/80 p-2.5 flex items-center gap-1.5">
                    <FolderKanban className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" aria-hidden="true" />
                    <span className="truncate">Projects</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 2. Product Introduction */}
        <section className="border-t border-slate-800/80 bg-[#0d1424] py-14">
          <div className="max-w-6xl mx-auto px-6 mp-reveal">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
              <div className="lg:col-span-5">
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
                  One calm workspace built for real work.
                </h2>
              </div>
              <div className="lg:col-span-7 text-slate-300 text-base leading-relaxed space-y-3">
                <p>
                  Instead of jumping between disconnected tabs for chat, document reading, spreadsheets, code drafting,
                  and research, MoonPro brings every workflow into a cohesive space designed for clarity and speed.
                </p>
                <p className="text-slate-400 text-sm">
                  Start with a quick question, drop in files to analyze, build custom assistants for recurring projects,
                  and export polished results whenever you are ready.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 3. Main Capabilities (All 7 Domains) */}
        <section id="capabilities" className="border-t border-slate-800/80 py-16">
          <div className="max-w-6xl mx-auto px-6 mp-reveal">
            <div className="max-w-2xl">
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
                Everything you can do with <MoonProWordmark />
              </h2>
              <p className="mt-3 text-slate-300 text-base leading-relaxed">
                Designed around seven core areas so you can think clearly, create faster, and keep every project organized.
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {CAPABILITY_SECTIONS.map((cap, index) => {
                const Icon = cap.icon;
                const isWide = index === 0;
                return (
                  <article
                    key={cap.id}
                    className={`rounded-xl border border-slate-800 bg-[#111827] p-6 mp-card-hover ${
                      isWide ? 'md:col-span-2 lg:col-span-2' : ''
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-lg bg-[#3b82f6]/12 border border-[#3b82f6]/25 flex items-center justify-center shrink-0">
                        <Icon className="w-4 h-4 text-[#60a5fa]" aria-hidden="true" />
                      </div>
                      <h3 className="font-display text-lg font-semibold text-white">{cap.title}</h3>
                    </div>
                    <p className="mt-3 text-sm text-slate-300 leading-relaxed">{cap.summary}</p>
                    <ul className={`mt-4 grid gap-2 text-xs text-slate-300 ${isWide ? 'sm:grid-cols-2' : ''}`}>
                      {cap.points.map((point) => (
                        <li key={point} className="flex items-start gap-2">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#3b82f6] mt-1.5 shrink-0" aria-hidden="true" />
                          <span>{point}</span>
                        </li>
                      ))}
                    </ul>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* 4. Featured AI Tools */}
        <section id="tools" className="border-t border-slate-800/80 bg-[#0d1424] py-16">
          <div className="max-w-6xl mx-auto px-6 mp-reveal">
            <div className="max-w-2xl">
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
                Featured AI Tools Inside Your Conversations
              </h2>
              <p className="mt-3 text-slate-300 text-base leading-relaxed">
                When your prompt calls for exact math, text inside an image, spreadsheet stats, or web lookup, MoonPro invokes dedicated tools automatically.
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {FEATURED_TOOLS.map((tool) => {
                const Icon = tool.icon;
                return (
                  <div key={tool.name} className="rounded-xl border border-slate-800 bg-[#111827] p-5 mp-card-hover">
                    <div className="flex items-center gap-2.5 text-white font-display font-semibold text-base">
                      <Icon className="w-4 h-4 text-[#60a5fa] shrink-0" aria-hidden="true" />
                      <span>{tool.name}</span>
                    </div>
                    <p className="mt-2.5 text-xs text-slate-300 leading-relaxed">{tool.description}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* 5. Productivity Features & Product Editions */}
        <section id="editions" className="border-t border-slate-800/80 py-16">
          <div className="max-w-6xl mx-auto px-6 space-y-14 mp-reveal">
            {/* Productivity workflow highlights */}
            <div className="rounded-2xl border border-slate-800 bg-[#111827] p-6 sm:p-8 grid grid-cols-1 md:grid-cols-3 gap-6">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Layers className="w-4 h-4 text-[#60a5fa]" aria-hidden="true" />
                  <span>Projects & Knowledge</span>
                </div>
                <p className="mt-2 text-xs text-slate-300 leading-relaxed">
                  Keep project documents, custom instructions, and related chats grouped cleanly so your assistant always stays on topic.
                </p>
              </div>
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <BarChart3 className="w-4 h-4 text-[#60a5fa]" aria-hidden="true" />
                  <span>Instant File & Data Exports</span>
                </div>
                <p className="mt-2 text-xs text-slate-300 leading-relaxed">
                  Analyze uploaded spreadsheets, visualize column metrics, and download clean reports as PDF, Word, Excel, or Markdown.
                </p>
              </div>
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Video className="w-4 h-4 text-[#60a5fa]" aria-hidden="true" />
                  <span>Multimodal Ready</span>
                </div>
                <p className="mt-2 text-xs text-slate-300 leading-relaxed">
                  Extract text from screenshots, inspect video frames, and unlock voice or visual generation as new editions arrive.
                </p>
              </div>
            </div>

            {/* Product Editions — Honest availability, ZERO fake pricing/subscriptions */}
            <div>
              <div className="max-w-2xl">
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
                  <MoonProWordmark /> Product Editions
                </h2>
                <p className="mt-3 text-slate-300 text-base">
                  Start today with the core MoonPro edition while upcoming tiers prepare for release.
                </p>
              </div>

              <div className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-6 items-stretch">
                {versions.map((ver) => {
                  const isAvailable = ver.status === 'available';
                  return (
                    <div
                      key={ver.versionId}
                      data-testid={`landing-edition-card-${ver.versionId}`}
                      className={`rounded-xl border p-6 flex flex-col justify-between h-full mp-card-hover ${
                        isAvailable
                          ? 'border-[#3b82f6]/60 bg-[#111827]'
                          : 'border-slate-800 bg-[#0e1526]'
                      }`}
                    >
                      <div className="flex flex-col">
                        <div className="mb-3">
                          <span
                            data-testid={`landing-edition-badge-${ver.versionId}`}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap ${
                              isAvailable
                                ? 'bg-[#3b82f6]/15 text-[#60a5fa] border border-[#3b82f6]/30'
                                : 'bg-slate-800/90 text-slate-300 border border-slate-700'
                            }`}
                          >
                            {!isAvailable && <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />}
                            <span>{ver.badgeLabel}</span>
                          </span>
                        </div>

                        <h3
                          data-testid={`landing-edition-title-${ver.versionId}`}
                          className="font-display text-xl font-bold text-white whitespace-nowrap"
                        >
                          {ver.displayName}
                        </h3>

                        <p className="mt-3 text-sm text-slate-300 leading-relaxed">{ver.description}</p>
                      </div>

                      <div className="mt-6 pt-4 border-t border-slate-800/80">
                        {isAvailable ? (
                          <button
                            type="button"
                            onClick={onStartChatting}
                            className="w-full py-2.5 px-4 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white text-sm font-semibold mp-interactive-btn"
                          >
                            Start with {ver.displayName}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled
                            className="w-full py-2.5 px-4 rounded-lg bg-slate-800/60 text-slate-400 text-sm font-medium cursor-not-allowed border border-slate-800"
                          >
                            Locked Until Release
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* 6. Privacy & Self-Hosted AI Explanation */}
        <section id="privacy" className="border-t border-slate-800/80 bg-[#0d1424] py-16">
          <div className="max-w-6xl mx-auto px-6 mp-reveal">
            <div className="rounded-2xl border border-slate-800 bg-[#111827] p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
              <div className="lg:col-span-7 space-y-3">
                <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[#60a5fa]">
                  <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                  <span>Privacy First & Self-Hosted</span>
                </div>
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
                  Your conversations belong to you.
                </h2>
                <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
                  MoonPro runs on private, self-hosted AI infrastructure rather than handing your prompts, uploaded files,
                  or personal memories to external cloud AI providers.
                </p>
              </div>

              <div className="lg:col-span-5 grid grid-cols-1 gap-3 text-xs">
                <div className="rounded-xl bg-[#0b1120] border border-slate-800 p-4">
                  <div className="font-semibold text-white">No third-party training</div>
                  <p className="mt-1 text-slate-400">Your chats, projects, and uploaded documents are never used to train external AI services.</p>
                </div>
                <div className="rounded-xl bg-[#0b1120] border border-slate-800 p-4">
                  <div className="font-semibold text-white">Full memory & export control</div>
                  <p className="mt-1 text-slate-400">Pause memory anytime, delete individual threads, or export your entire history whenever you wish.</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 7. Final Start Chatting Action */}
        <section className="border-t border-slate-800/80 py-16">
          <div className="max-w-4xl mx-auto px-6 text-center mp-reveal">
            <div className="flex justify-center mb-4">
              <MoonStudioLogo size="md" />
            </div>
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
              Ready to explore <MoonProWordmark />?
            </h2>
            <p className="mt-3 text-base text-slate-300 max-w-xl mx-auto">
              Your intelligent workspace for conversations, creativity, research, and productivity is ready when you are.
            </p>
            <div className="mt-7 flex justify-center">
              <button
                type="button"
                onClick={onStartChatting}
                className="inline-flex items-center gap-2.5 px-7 py-3.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] text-white font-semibold text-base whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#60a5fa] mp-interactive-btn"
              >
                <span>{user ? 'Open Workspace' : 'Start Chatting'}</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-800/80 py-8 px-6">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-400">
          <div className="flex items-center gap-2.5">
            <MoonStudioLogo size="xs" />
            <MoonProWordmark className="font-semibold" />
            <span aria-hidden="true">·</span>
            <span>Power by <MoonStudioWordmark className="font-medium" /></span>
          </div>
          <div className="flex items-center gap-5">
            <a href="#capabilities" className="hover:text-slate-200">Capabilities</a>
            <a href="#tools" className="hover:text-slate-200">AI Tools</a>
            <a href="#editions" className="hover:text-slate-200">Editions</a>
            <a href="#privacy" className="hover:text-slate-200">Privacy</a>
            <button type="button" onClick={onStartChatting} className="hover:text-slate-200">
              {user ? 'Open Workspace' : 'Sign In'}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
