import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Sparkles } from 'lucide-react';
import type { BootstrapStatusSnapshot, LocalModelRecord } from '../types/moonpro';

interface ModelOption {
  value: string;
  label: string;
  subtitle: string;
  status: 'available' | 'initializing' | 'unavailable';
}

interface ModelSelectorProps {
  id?: string;
  ariaLabel?: string;
  models: LocalModelRecord[];
  selectedModelId: string;
  onSelectModelId: (modelId: string) => void;
  bootstrap?: BootstrapStatusSnapshot;
  allowAutoOption?: boolean;
  autoLabel?: string;
  fullWidth?: boolean;
  disabled?: boolean;
}

function resolveFriendlyModelLabel(model: LocalModelRecord, index: number): ModelOption {
  if (model.publicName && model.publicStatus) {
    return {
      value: model.id,
      label: model.publicName,
      subtitle: model.publicSubtitle || 'Assistant model',
      status: model.publicStatus,
    };
  }

  const lower = model.name.toLowerCase();
  const isDefault = lower.includes('qwen3-0.6b') || (model.modality === 'text' && index === 0);
  const status: ModelOption['status'] =
    model.health === 'healthy' ? 'available' : model.health === 'not_installed' ? 'initializing' : 'unavailable';

  return {
    value: model.id,
    label: isDefault ? 'MoonPro AI' : 'MoonPro Assistant',
    subtitle:
      status === 'available'
        ? isDefault
          ? 'Default assistant model'
          : 'Available assistant model'
        : status === 'initializing'
          ? 'Initializing...'
          : 'Temporarily unavailable',
    status,
  };
}

export const ModelSelector: React.FC<ModelSelectorProps> = ({
  id = 'model-selector',
  ariaLabel = 'Select AI model',
  models,
  selectedModelId,
  onSelectModelId,
  bootstrap,
  allowAutoOption = false,
  autoLabel = 'Auto-select best available',
  fullWidth = false,
  disabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listboxId = useId();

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

  const options: ModelOption[] = useMemo(() => {
    const items: ModelOption[] = [];
    if (allowAutoOption) {
      items.push({
        value: '',
        label: autoLabel,
        subtitle: 'Automatically chooses an active MoonPro model',
        status: 'available',
      });
    }

    if (models.length === 0) {
      items.push({
        value: '',
        label: 'MoonPro AI',
        subtitle: isBootstrapping ? 'MoonPro AI is initializing.' : 'MoonPro AI is temporarily unavailable.',
        status: isBootstrapping ? 'initializing' : 'unavailable',
      });
      return items;
    }

    // Deduplicate identical public labels while preserving distinct model IDs cleanly
    const seenLabels = new Map<string, number>();
    models.forEach((m, idx) => {
      const opt = resolveFriendlyModelLabel(m, idx);
      const count = seenLabels.get(opt.label) || 0;
      seenLabels.set(opt.label, count + 1);
      if (count > 0) {
        opt.label = `${opt.label} (${count + 1})`;
      }
      items.push(opt);
    });

    return items;
  }, [models, allowAutoOption, autoLabel, isBootstrapping]);

  const selectedOption = useMemo(() => {
    const exact = options.find((o) => o.value === selectedModelId);
    if (exact) return exact;
    if (allowAutoOption) return options[0];
    return options.find((o) => o.status === 'available') || options[0];
  }, [options, selectedModelId, allowAutoOption]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (ev: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const handleEscape = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  const openMenu = () => {
    if (disabled) return;
    const idx = Math.max(
      0,
      options.findIndex((o) => o.value === selectedOption?.value && o.label === selectedOption?.label)
    );
    setActiveIndex(idx);
    setOpen((prev) => !prev);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMenu();
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % options.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + options.length) % options.length);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const target = options[activeIndex];
      if (target) {
        onSelectModelId(target.value);
      }
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    }
  };

  const statusDotClass = (status: ModelOption['status']) =>
    status === 'available'
      ? 'bg-emerald-400'
      : status === 'initializing'
        ? 'bg-[#60a5fa] mp-status-dot-pulse'
        : 'bg-amber-400';

  return (
    <div ref={rootRef} className={`relative ${fullWidth ? 'w-full' : 'inline-block max-w-[230px]'}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        disabled={disabled}
        onClick={openMenu}
        onKeyDown={handleKeyDown}
        className={`flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[#0b1120] border border-slate-700 hover:border-slate-500 focus:outline-none focus:border-[#3b82f6] text-xs font-medium text-slate-100 transition-colors ${
          fullWidth ? 'w-full py-2' : 'min-w-[155px]'
        } disabled:opacity-50`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass(selectedOption?.status || 'unavailable')}`}
            aria-hidden="true"
          />
          <span className="truncate">{selectedOption?.label || 'MoonPro AI'}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 mt-1.5 z-40 min-w-[240px] w-full sm:w-max max-w-[300px] rounded-xl border border-slate-700/90 bg-[#0d1424] shadow-2xl p-1.5 mp-panel-enter"
        >
          {options.map((opt, idx) => {
            const isSelected =
              opt.value === selectedModelId || (!selectedModelId && allowAutoOption && opt.value === '');
            const isFocused = idx === activeIndex;
            return (
              <button
                key={`${opt.value}-${opt.label}`}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  onSelectModelId(opt.value);
                  setOpen(false);
                }}
                className={`w-full text-left px-3 py-2 rounded-lg flex items-start justify-between gap-3 transition-colors ${
                  isSelected
                    ? 'bg-[#3b82f6]/15 text-white border border-[#3b82f6]/35'
                    : isFocused
                      ? 'bg-slate-800/80 text-white border border-transparent'
                      : 'text-slate-200 hover:bg-slate-800/60 border border-transparent'
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <Sparkles className="w-3.5 h-3.5 text-[#60a5fa] shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <span className="truncate">{opt.label}</span>
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass(opt.status)}`}
                        aria-hidden="true"
                      />
                    </div>
                    <p className="text-[11px] text-slate-400 leading-snug mt-0.5">{opt.subtitle}</p>
                  </div>
                </div>
                {isSelected && <Check className="w-3.5 h-3.5 text-[#60a5fa] shrink-0 mt-0.5" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
