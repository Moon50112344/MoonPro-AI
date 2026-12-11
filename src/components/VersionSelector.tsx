import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown, Lock, Sparkles, X } from 'lucide-react';
import type { VersionEntitlement } from '../types/moonpro';
import { MoonProWordmark, MoonStudioLogo, MoonStudioWordmark } from './BrandMark';

interface VersionSelectorProps {
  versions: VersionEntitlement[];
  selectedVersion: string;
  onSelectVersion: (versionId: string) => void;
}

const DEFAULT_VERSIONS: VersionEntitlement[] = [
  {
    versionId: 'moonpro',
    displayName: 'MoonPro',
    badgeLabel: 'Available',
    status: 'available',
    description: 'The main MoonPro AI experience.',
    capabilities: ['chat_inference', 'file_generation', 'web_research'],
  },
  {
    versionId: 'moonpro_plus',
    displayName: 'MoonPro+',
    badgeLabel: 'Coming Soon / Locked',
    status: 'coming_soon',
    description: 'An upcoming expanded AI experience.',
    capabilities: ['image_generation'],
  },
  {
    versionId: 'moonpro_plusplus',
    displayName: 'MoonPro++',
    badgeLabel: 'Coming Soon / Locked',
    status: 'coming_soon',
    description: 'An upcoming advanced multimodal AI experience.',
    capabilities: ['video_generation'],
  },
];

export const VersionSelector: React.FC<VersionSelectorProps> = ({
  versions,
  selectedVersion,
  onSelectVersion,
}) => {
  const [open, setOpen] = useState(false);
  const [lockedNotice, setLockedNotice] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();

  const items = versions.length > 0 ? versions : DEFAULT_VERSIONS;
  const activeItem = items.find((v) => v.versionId === selectedVersion) || items[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setLockedNotice(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        setLockedNotice(null);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleCardClick = (item: VersionEntitlement) => {
    if (item.status !== 'available') {
      setLockedNotice(`${item.displayName} is ${item.badgeLabel.toLowerCase()} and cannot be selected yet.`);
      return;
    }
    setLockedNotice(null);
    onSelectVersion(item.versionId);
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div ref={containerRef} className="relative min-w-0 max-w-full">
      {/* Custom MoonPro Product Edition Trigger */}
      <button
        ref={triggerRef}
        id="version-selector"
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`MoonPro Edition: ${activeItem?.displayName || 'MoonPro'} (${activeItem?.badgeLabel || 'Available'})`}
        title={`${activeItem?.displayName || 'MoonPro'} — ${activeItem?.badgeLabel || 'Available'}`}
        onClick={() => {
          setOpen((prev) => !prev);
          setLockedNotice(null);
        }}
        className="h-9 box-border inline-flex items-center justify-between gap-2 px-2.5 sm:px-3 rounded-lg bg-[#0b1120] border border-slate-700/90 hover:border-[#3b82f6]/70 focus:outline-none focus:ring-2 focus:ring-[#3b82f6]/45 focus:border-[#3b82f6] text-xs font-medium text-white min-w-0 max-w-full overflow-hidden transition-colors mp-interactive-btn"
      >
        <span className="flex items-center gap-2 min-w-0">
          <MoonStudioLogo size="xs" />
          <span className="truncate font-semibold text-xs leading-none">
            <MoonProWordmark />
          </span>
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-medium text-emerald-300 leading-none shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" aria-hidden="true" />
            <span className="hidden min-[430px]:inline truncate">{activeItem?.badgeLabel || 'Available'}</span>
          </span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {/* Backdrop on mobile viewports */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[1px] sm:hidden"
          aria-hidden="true"
          onClick={() => {
            setOpen(false);
            setLockedNotice(null);
          }}
        />
      )}

      {/* Custom Responsive MoonPro Version Selection Panel */}
      {open && (
        <div
          id={panelId}
          role="listbox"
          aria-label="Choose MoonPro Edition"
          className="fixed inset-x-3 bottom-3 z-50 sm:absolute sm:inset-x-auto sm:bottom-auto sm:left-0 sm:top-full sm:mt-2 sm:w-[360px] rounded-2xl border border-slate-700/90 bg-[#0d1424] shadow-2xl shadow-black/70 overflow-hidden mp-panel-enter"
        >
          {/* Header with MoonStudio Branding */}
          <div className="px-4 py-3 border-b border-slate-800/90 bg-[#090e1a] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <MoonStudioLogo size="sm" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" aria-hidden="true" />
                  <span>Select MoonPro Edition</span>
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  Built by <MoonStudioWordmark />
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setLockedNotice(null);
              }}
              aria-label="Close version selector"
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 sm:hidden"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Version Cards */}
          <div className="p-2.5 space-y-2 max-h-[70vh] overflow-y-auto">
            {items.map((item) => {
              const isAvailable = item.status === 'available';
              const isSelected = item.versionId === activeItem?.versionId && isAvailable;

              return (
                <button
                  key={item.versionId}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={!isAvailable}
                  data-version-id={item.versionId}
                  onClick={() => handleCardClick(item)}
                  className={`w-full text-left rounded-xl p-3.5 border transition-all ${
                    isSelected
                      ? 'bg-[#13203b] border-[#3b82f6]/75 shadow-sm'
                      : isAvailable
                        ? 'bg-[#111827] border-slate-800 hover:border-slate-600'
                        : 'bg-[#0b1120]/80 border-slate-800/70 opacity-80 cursor-not-allowed hover:border-amber-500/30'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      data-testid={`selector-edition-title-${item.versionId}`}
                      className="font-display text-sm font-bold text-white whitespace-nowrap shrink-0"
                    >
                      {item.displayName === 'MoonPro' ? <MoonProWordmark /> : item.displayName}
                    </span>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        data-testid={`selector-edition-badge-${item.versionId}`}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap ${
                          isAvailable
                            ? 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-300'
                            : 'bg-amber-500/10 border border-amber-500/25 text-amber-300'
                        }`}
                      >
                        {!isAvailable && <Lock className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />}
                        <span>{item.badgeLabel}</span>
                      </span>

                      {isSelected && (
                        <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#3b82f6] text-white shrink-0">
                          <Check className="w-3 h-3" aria-hidden="true" />
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="mt-2 text-xs text-slate-300 leading-relaxed">{item.description}</p>
                </button>
              );
            })}

            {lockedNotice && (
              <div
                role="status"
                className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200 mp-alert-enter"
              >
                {lockedNotice}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
