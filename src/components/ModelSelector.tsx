import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Lock, Sparkles, X } from 'lucide-react';
import { FALLBACK_AI_VERSIONS } from '../data/aiVersionsFallback';
import type { AiVersionEntry, BootstrapStatusSnapshot, LocalModelRecord } from '../types/moonpro';
import { MoonStudioLogo } from './BrandMark';

interface ModelOption {
  value: string;
  label: string;
  subtitle: string;
  status: 'available' | 'initializing' | 'unavailable';
}

interface ModelSelectorProps {
  id?: string;
  ariaLabel?: string;
  /** MoonPro AI Version Registry mode (34-entry modal) */
  aiVersions?: AiVersionEntry[];
  selectedAiVersion?: string;
  onSelectAiVersion?: (versionId: string) => void;
  /** Local engine model mode (fallback for Settings / Custom Assistants) */
  models?: LocalModelRecord[];
  selectedModelId?: string;
  onSelectModelId?: (modelId: string) => void;
  bootstrap?: BootstrapStatusSnapshot;
  allowAutoOption?: boolean;
  autoLabel?: string;
  fullWidth?: boolean;
  disabled?: boolean;
}

function resolveFriendlyModelLabel(model: LocalModelRecord, index: number): ModelOption {
  if (model.publicName && model.publicStatus) {
    const cleanName = model.publicName === 'MoonPro AI' ? 'MoonPro 1.0.0' : model.publicName;
    return {
      value: model.id,
      label: cleanName,
      subtitle: model.publicSubtitle || 'Standard MoonPro engine',
      status: model.publicStatus,
    };
  }

  const lower = model.name.toLowerCase();
  const isDefault = lower.includes('qwen3-0.6b') || (model.modality === 'text' && index === 0);
  const status: ModelOption['status'] =
    model.health === 'healthy' ? 'available' : model.health === 'not_installed' ? 'initializing' : 'unavailable';

  return {
    value: model.id,
    label: isDefault ? 'MoonPro 1.0.0' : 'MoonPro Engine',
    subtitle:
      status === 'available'
        ? isDefault
          ? 'Default local engine'
          : 'Available local engine'
        : status === 'initializing'
          ? 'Initializing...'
          : 'Temporarily unavailable',
    status,
  };
}

export const ModelSelector: React.FC<ModelSelectorProps> = ({
  id = 'model-selector',
  ariaLabel = 'Select AI version',
  aiVersions,
  selectedAiVersion,
  onSelectAiVersion,
  models = [],
  selectedModelId = '',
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
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dialogId = useId();

  const isVersionModalMode = Boolean(onSelectAiVersion);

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

  // Version catalog (all 34 entries in exact registry order)
  const versionEntries: AiVersionEntry[] = useMemo(() => {
    return aiVersions && aiVersions.length > 0 ? aiVersions : FALLBACK_AI_VERSIONS;
  }, [aiVersions]);

  const selectableVersions = useMemo(
    () => versionEntries.filter((entry) => !entry.is_category_heading && entry.selectable && entry.availability === 'available'),
    [versionEntries]
  );

  const activeVersionEntry = useMemo(() => {
    const exact = versionEntries.find(
      (entry) => entry.id === selectedAiVersion && !entry.is_category_heading && entry.selectable
    );
    return exact || selectableVersions[0] || versionEntries[1];
  }, [versionEntries, selectableVersions, selectedAiVersion]);

  const engineAvailable = useMemo(() => {
    if (models.length === 0) return !isBootstrapping;
    return models.some((m) => m.health === 'healthy');
  }, [models, isBootstrapping]);

  // Fallback local engine options when used without aiVersions (e.g. Custom Assistants / Hardware Engine picker)
  const legacyOptions: ModelOption[] = useMemo(() => {
    if (isVersionModalMode) return [];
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
        label: 'MoonPro 1.0.0',
        subtitle: isBootstrapping ? 'MoonPro 1.0.0 is initializing.' : 'MoonPro 1.0.0 is temporarily unavailable.',
        status: isBootstrapping ? 'initializing' : 'unavailable',
      });
      return items;
    }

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
  }, [isVersionModalMode, models, allowAutoOption, autoLabel, isBootstrapping]);

  const selectedLegacyOption = useMemo(() => {
    if (isVersionModalMode) return undefined;
    const exact = legacyOptions.find((o) => o.value === selectedModelId);
    if (exact) return exact;
    if (allowAutoOption) return legacyOptions[0];
    return legacyOptions.find((o) => o.status === 'available') || legacyOptions[0];
  }, [isVersionModalMode, legacyOptions, selectedModelId, allowAutoOption]);

  useEffect(() => {
    if (!open) return;

    const handleEscape = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (isVersionModalMode && selectableVersions.length > 0) {
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          setActiveIndex((prev) => (prev + 1) % selectableVersions.length);
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          setActiveIndex((prev) => (prev - 1 + selectableVersions.length) % selectableVersions.length);
        } else if (ev.key === 'Home') {
          ev.preventDefault();
          setActiveIndex(0);
        } else if (ev.key === 'End') {
          ev.preventDefault();
          setActiveIndex(selectableVersions.length - 1);
        } else if (ev.key === 'Enter' || ev.key === ' ') {
          const target = selectableVersions[activeIndex];
          if (target && document.activeElement?.closest('[data-version-selectable="true"]')) {
            // Let native button click handle focused button, unless focus is on dialog container
            return;
          }
          if (target && onSelectAiVersion) {
            ev.preventDefault();
            onSelectAiVersion(target.id);
            setOpen(false);
            triggerRef.current?.focus();
          }
        }
      }
    };

    const handleOutside = (ev: MouseEvent | TouchEvent) => {
      if (!isVersionModalMode && rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };

    document.addEventListener('keydown', handleEscape);
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('keydown', handleEscape);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [open, isVersionModalMode, selectableVersions, activeIndex, onSelectAiVersion]);

  useEffect(() => {
    if (open && isVersionModalMode) {
      dialogRef.current?.focus();
    }
  }, [open, isVersionModalMode]);

  const openSelector = () => {
    if (disabled) return;
    if (isVersionModalMode) {
      const idx = Math.max(
        0,
        selectableVersions.findIndex((v) => v.id === activeVersionEntry?.id)
      );
      setActiveIndex(idx);
      setOpen((prev) => !prev);
      return;
    }

    const idx = Math.max(
      0,
      legacyOptions.findIndex((o) => o.value === selectedLegacyOption?.value && o.label === selectedLegacyOption?.label)
    );
    setActiveIndex(idx);
    setOpen((prev) => !prev);
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openSelector();
      }
      return;
    }

    if (!isVersionModalMode) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % legacyOptions.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + legacyOptions.length) % legacyOptions.length);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const target = legacyOptions[activeIndex];
        if (target && onSelectModelId) {
          onSelectModelId(target.value);
        }
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
  };

  const triggerLabel = isVersionModalMode
    ? activeVersionEntry?.display_name || 'MoonPro 1.0.0'
    : selectedLegacyOption?.label || 'MoonPro 1.0.0';

  const triggerDotStatus: ModelOption['status'] = isVersionModalMode
    ? engineAvailable
      ? 'available'
      : isBootstrapping
        ? 'initializing'
        : 'unavailable'
    : selectedLegacyOption?.status || 'unavailable';

  const statusDotClass = (status: ModelOption['status']) =>
    status === 'available'
      ? 'bg-emerald-400'
      : status === 'initializing'
        ? 'bg-[#60a5fa] mp-status-dot-pulse'
        : 'bg-amber-400';

  return (
    <div
      ref={rootRef}
      className={`relative min-w-0 ${fullWidth ? 'w-full' : 'max-w-[165px] sm:max-w-[220px]'}`}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={`${ariaLabel}: ${triggerLabel}`}
        aria-expanded={open}
        aria-haspopup={isVersionModalMode ? 'dialog' : 'listbox'}
        aria-controls={dialogId}
        title={triggerLabel}
        disabled={disabled}
        onClick={openSelector}
        onKeyDown={handleTriggerKeyDown}
        className={`h-9 box-border inline-flex items-center justify-between gap-2 px-2.5 sm:px-3 rounded-lg bg-[#0b1120] border border-slate-700/90 hover:border-[#3b82f6]/70 focus:outline-none focus:ring-2 focus:ring-[#3b82f6]/45 focus:border-[#3b82f6] text-xs font-medium text-white min-w-0 max-w-full overflow-hidden transition-colors mp-interactive-btn ${
          fullWidth ? 'w-full' : ''
        } disabled:opacity-50`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass(triggerDotStatus)}`}
            aria-hidden="true"
          />
          <span className="truncate leading-none">{triggerLabel}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {/* Custom Scrollable 34-Entry MoonPro AI Version Modal */}
      {open && isVersionModalMode && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
          onClick={() => {
            setOpen(false);
            triggerRef.current?.focus();
          }}
        >
          <div
            ref={dialogRef}
            id={dialogId}
            role="dialog"
            aria-modal="true"
            aria-label="Select MoonPro AI Version"
            tabIndex={-1}
            data-testid="ai-version-modal"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md max-h-[82vh] flex flex-col rounded-2xl border border-slate-700/90 bg-[#0d1424] shadow-2xl shadow-black/80 overflow-hidden mp-modal-enter focus:outline-none"
          >
            {/* Modal Header */}
            <div className="px-4 py-3.5 border-b border-slate-800/90 bg-[#090e1a] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <MoonStudioLogo size="xs" />
                <div className="min-w-0">
                  <h2 className="font-display text-sm font-bold text-white flex items-center gap-1.5 truncate">
                    <Sparkles className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" aria-hidden="true" />
                    <span className="truncate">Select MoonPro AI Version</span>
                  </h2>
                  <p className="text-[11px] text-slate-400 truncate">
                    Active: {activeVersionEntry?.display_name || 'MoonPro 1.0.0'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                aria-label="Close AI version selector"
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Vertically Scrollable 34-Entry List */}
            <div
              role="listbox"
              aria-label="MoonPro AI Versions"
              data-testid="ai-version-list"
              className="flex-1 overflow-y-auto overscroll-contain p-2.5 space-y-1.5"
            >
              {versionEntries.map((entry, idx) => {
                if (entry.is_category_heading) {
                  return (
                    <div
                      key={entry.id}
                      role="presentation"
                      data-version-heading={entry.id}
                      className={`px-2.5 pt-2.5 pb-1 flex items-center justify-between gap-2 select-none ${
                        idx > 0 ? 'mt-2 border-t border-slate-800/80' : ''
                      }`}
                    >
                      <span className="font-display text-[11px] font-bold tracking-wider uppercase text-[#60a5fa]">
                        {entry.display_name}
                      </span>
                      <span className="text-[10px] font-medium text-slate-500">
                        {entry.availability_label}
                      </span>
                    </div>
                  );
                }

                const isSelectable = entry.selectable && entry.availability === 'available';
                const isSelected = isSelectable && entry.id === activeVersionEntry?.id;
                const selectableIdx = isSelectable
                  ? selectableVersions.findIndex((v) => v.id === entry.id)
                  : -1;
                const isKeyboardFocused = isSelectable && selectableIdx === activeIndex;

                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={!isSelectable}
                    disabled={!isSelectable}
                    tabIndex={isSelectable ? 0 : -1}
                    data-version-id={entry.id}
                    data-version-selectable={isSelectable ? 'true' : 'false'}
                    onMouseEnter={() => {
                      if (isSelectable && selectableIdx >= 0) {
                        setActiveIndex(selectableIdx);
                      }
                    }}
                    onClick={() => {
                      if (!isSelectable || !onSelectAiVersion) return;
                      onSelectAiVersion(entry.id);
                      setOpen(false);
                      triggerRef.current?.focus();
                    }}
                    className={`w-full box-border text-left px-3 py-2.5 rounded-xl border flex items-start justify-between gap-3 transition-colors ${
                      isSelectable
                        ? isSelected
                          ? 'bg-[#13203b] border-[#3b82f6]/80 text-white shadow-sm cursor-pointer'
                          : isKeyboardFocused
                            ? 'bg-slate-800/80 border-slate-600 text-white cursor-pointer'
                            : 'bg-[#111827] border-slate-800 hover:border-[#3b82f6]/50 text-slate-100 cursor-pointer'
                        : 'bg-[#090e1a]/70 border-slate-800/60 text-slate-500 opacity-45 cursor-not-allowed'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span
                          className={`text-xs font-semibold truncate ${
                            isSelectable ? 'text-white' : 'text-slate-400'
                          }`}
                        >
                          {entry.display_name}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide shrink-0 ${
                            isSelectable
                              ? 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-300'
                              : 'bg-slate-800/90 border border-slate-700/70 text-slate-400'
                          }`}
                        >
                          {!isSelectable && <Lock className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />}
                          <span>{entry.availability_label}</span>
                        </span>
                      </div>
                      <p
                        className={`mt-1 text-[11px] leading-snug ${
                          isSelectable ? 'text-slate-300' : 'text-slate-500'
                        }`}
                      >
                        {entry.description}
                      </p>
                    </div>

                    <div className="shrink-0 pt-0.5">
                      {isSelected ? (
                        <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#3b82f6] text-white">
                          <Check className="w-3 h-3" aria-hidden="true" />
                        </span>
                      ) : !isSelectable ? (
                        <Lock className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Local Engine Dropdown (Assistants / Hardware Model picker fallback) */}
      {open && !isVersionModalMode && (
        <div
          id={dialogId}
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 mt-1.5 z-40 min-w-[240px] w-full sm:w-max max-w-[300px] rounded-xl border border-slate-700/90 bg-[#0d1424] shadow-2xl p-1.5 mp-panel-enter"
        >
          {legacyOptions.map((opt, idx) => {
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
                  onSelectModelId?.(opt.value);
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
