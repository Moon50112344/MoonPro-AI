import React, { useEffect, useId, useRef, useState } from 'react';
import { Brain, Check, ChevronDown, Zap } from 'lucide-react';
import type { AiMode } from '../types/moonpro';

interface AiModeSelectorProps {
  value: AiMode;
  onChange: (mode: AiMode) => void;
  disabled?: boolean;
}

interface ModeOption {
  id: AiMode;
  label: string;
  shortDesc: string;
  description: string;
  icon: typeof Zap;
}

const MODE_OPTIONS: ModeOption[] = [
  {
    id: 'fast',
    label: 'Fast',
    shortDesc: 'Quick responses',
    description: 'Immediate, concise answers for everyday questions, snippets, and quick lookups.',
    icon: Zap,
  },
  {
    id: 'thinking',
    label: 'Thinking',
    shortDesc: 'Deeper reasoning',
    description: 'Deeper step-by-step analysis and multi-source verification for coding, math, and research.',
    icon: Brain,
  },
];

export const AiModeSelector: React.FC<AiModeSelectorProps> = ({
  value,
  onChange,
  disabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() => (value === 'thinking' ? 1 : 0));
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listboxId = useId();

  const current = MODE_OPTIONS.find((m) => m.id === value) || MODE_OPTIONS[0];
  const CurrentIcon = current.icon;

  useEffect(() => {
    if (!open) return;
    const handlePointer = (e: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('touchstart', handlePointer);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('touchstart', handlePointer);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setActiveIndex(value === 'thinking' ? 1 : 0);
        setOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev === 0 ? 1 : 0));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const chosen = MODE_OPTIONS[activeIndex];
      if (chosen) onChange(chosen.id);
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    }
  };

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        ref={triggerRef}
        id="ai-mode-selector"
        type="button"
        data-testid="ai-mode-selector"
        data-ai-mode={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-label={`AI Mode: ${current.label}`}
        disabled={disabled}
        onClick={() => {
          setActiveIndex(value === 'thinking' ? 1 : 0);
          setOpen((prev) => !prev);
        }}
        onKeyDown={handleKeyDown}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors mp-interactive-btn focus:outline-none focus:ring-2 focus:ring-[#3b82f6]/40 disabled:opacity-50 ${
          value === 'thinking'
            ? 'bg-[#3b82f6]/15 border-[#3b82f6]/50 text-[#93c5fd] hover:border-[#3b82f6]'
            : 'bg-[#0b1120] border-slate-700/90 text-slate-200 hover:border-slate-500 hover:text-white'
        }`}
      >
        <CurrentIcon
          className={`w-3.5 h-3.5 shrink-0 ${value === 'thinking' ? 'text-[#60a5fa]' : 'text-amber-400'}`}
          aria-hidden="true"
        />
        <span>{current.label}</span>
        <ChevronDown
          className={`w-3 h-3 text-slate-400 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[1px] sm:hidden"
          aria-hidden="true"
          onClick={() => setOpen(false)}
        />
      )}

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Select AI Mode"
          className="fixed inset-x-3 bottom-3 z-50 sm:absolute sm:inset-x-auto sm:left-0 sm:bottom-full sm:mb-2 sm:w-[300px] rounded-2xl border border-slate-700/90 bg-[#0d1424] shadow-2xl shadow-black/70 overflow-hidden p-1.5 mp-panel-enter"
        >
          <div className="px-2.5 py-1.5 border-b border-slate-800/80 mb-1 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Response Mode
            </span>
            <span className="text-[10px] text-slate-500">MoonPro Engine</span>
          </div>

          <div className="space-y-1">
            {MODE_OPTIONS.map((opt, idx) => {
              const Icon = opt.icon;
              const isSelected = opt.id === value;
              const isFocused = idx === activeIndex;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-testid={`ai-mode-option-${opt.id}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    onChange(opt.id);
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                  className={`w-full text-left rounded-xl p-2.5 border transition-all flex items-start justify-between gap-2.5 ${
                    isSelected
                      ? 'bg-[#13203b] border-[#3b82f6]/75 text-white'
                      : isFocused
                        ? 'bg-slate-800/70 border-slate-700 text-slate-100'
                        : 'bg-[#111827]/70 border-transparent hover:border-slate-700 text-slate-200'
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <span
                      className={`mt-0.5 p-1.5 rounded-lg border shrink-0 ${
                        opt.id === 'thinking'
                          ? 'bg-[#3b82f6]/15 border-[#3b82f6]/35 text-[#60a5fa]'
                          : 'bg-amber-500/10 border-amber-500/30 text-amber-400'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs font-semibold text-white">
                        <span>{opt.label}</span>
                        <span className="text-[10px] font-normal text-slate-400">{opt.shortDesc}</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-400 leading-snug">{opt.description}</p>
                    </div>
                  </div>
                  {isSelected && (
                    <span className="mt-0.5 inline-flex items-center justify-center w-4 h-4 rounded-full bg-[#3b82f6] text-white shrink-0">
                      <Check className="w-2.5 h-2.5" aria-hidden="true" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
