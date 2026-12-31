import React, { useState } from 'react';
import {
  Palette,
  Cpu,
  Laptop,
  Smartphone,
  ChevronDown,
  Check,
  GraduationCap,
  FolderLock,
} from 'lucide-react';
import { SystemStatus, AppTheme } from '../types';
import { AVAILABLE_MODELS } from '../lib/themes';

interface HeaderProps {
  status: SystemStatus | null;
  activeView: 'studio';
  setActiveView: (view: 'studio') => void;
  onOpenThemeModal: () => void;
  onOpenUniversityHub?: () => void;
  onOpenVault?: () => void;
  layoutMode: 'mobile' | 'desktop';
  onLayoutModeChange: (mode: 'mobile' | 'desktop') => void;
  selectedModel: string;
  activeApiKeyId?: string | null;
  onSelectModel: (modelId: string) => void;
  currentTheme: AppTheme;
  lang: 'el' | 'en';
  setLang: (l: 'el' | 'en') => void;
}

export const Header: React.FC<HeaderProps> = ({
  status,
  activeView,
  setActiveView,
  onOpenThemeModal,
  onOpenUniversityHub,
  onOpenVault,
  layoutMode,
  onLayoutModeChange,
  selectedModel,
  activeApiKeyId,
  onSelectModel,
  currentTheme,
  lang,
  setLang,
}) => {
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);

  const currentModelObj =
    AVAILABLE_MODELS.find((m) => m.id === selectedModel) || AVAILABLE_MODELS[0];
  const installedModels = status?.google?.models || [];
  const visibleGoogleModels = installedModels.length > 0
    ? AVAILABLE_MODELS.filter((model) => installedModels.includes(model.id))
    : AVAILABLE_MODELS.filter((model) => model.id === 'gemini-3.5-flash-lite');
  const visibleLocalModels = AVAILABLE_MODELS.filter((model) => model.id.startsWith('ollama:'));
  const providerStatus = status?.providers;
  const routingRows = providerStatus
    ? [
        {
          key: 'openrouter',
          label: 'OpenRouter',
          ready: Boolean(providerStatus.openrouter?.configured),
          hintEl: 'πρώτη επιλογή · vision / reasoning / fast',
          hintEn: 'first choice · vision / reasoning / fast',
        },
        {
          key: 'nvidia',
          label: 'NVIDIA Build',
          ready: Boolean(providerStatus.nvidia?.configured),
          hintEl: 'δεύτερη επιλογή · κείμενο μόνο',
          hintEn: 'second choice · text only',
        },
        {
          key: 'gemini',
          label: 'Google Gemini',
          ready: Boolean(providerStatus.gemini?.configured),
          hintEl: 'κλειδιά Gemini',
          hintEn: 'Gemini keys',
        },
        {
          key: 'secondary',
          label: lang === 'el' ? 'Δεύτερο κλειδί' : 'Second key',
          ready: Boolean(providerStatus.secondaryFallback?.configured),
          hintEl: providerStatus.secondaryFallback?.configured
            ? `τελευταία επιλογή · ${providerStatus.secondaryFallback.masked || ''} ${providerStatus.secondaryFallback.model || ''}`.trim()
            : 'τελευταία επιλογή · κείμενο',
          hintEn: providerStatus.secondaryFallback?.configured
            ? `last choice · ${providerStatus.secondaryFallback.masked || ''} ${providerStatus.secondaryFallback.model || ''}`.trim()
            : 'last choice · text',
        },
      ]
    : [];

  return (
    <header
      id="mac-header"
      className={`border-b ${currentTheme.classes.borderPrimary} ${currentTheme.classes.bgPanel} text-slate-100 backdrop-blur-md sticky top-0 z-30 select-none shadow-md shadow-black/40`}
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <div className="max-w-7xl mx-auto px-3 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2 sm:gap-3">
        {/* Left: official nickbee Bee Logo */}
        <div className="flex w-full items-center gap-2 sm:w-auto sm:gap-3">
          {/* Official nickbee Logo with uploaded Bee Avatar */}
          <div className="flex items-center gap-2.5">
            <div className="relative w-8 h-8 rounded-full overflow-hidden border-2 border-amber-400/80 shadow-md shadow-amber-500/30 shrink-0 bg-slate-900">
              <img
                src="/nickbee_logo.jpg"
                alt="nickbee logo"
                className="w-full h-full object-cover"
                onError={(e) => {
                  // Fallback if image path differs
                  (e.currentTarget as HTMLElement).style.display = 'none';
                  e.currentTarget.parentElement!.innerHTML = `<span class="flex items-center justify-center w-full h-full text-base">🐝</span>`;
                }}
              />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-black tracking-tight text-white font-mono flex items-center gap-1">
                  <span className={`${currentTheme.classes.textAccent} drop-shadow-[0_0_8px_rgba(251,191,36,0.5)]`}>
                    nick
                  </span>
                  <span className="text-white">bee</span>
                </h1>
              </div>
            </div>
          </div>
        </div>

        {/* Center/Right: Model Selector, Academic Hub, Theme Customizer & System Controls */}
        <div className="flex w-full flex-nowrap items-center justify-between gap-1.5 sm:w-auto sm:justify-end sm:gap-2">
          {/* University Academic Hub Button */}
          {onOpenUniversityHub && (
            <button
              id="btn-open-university-hub"
              onClick={onOpenUniversityHub}
              className="flex shrink-0 items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/15 p-2 text-amber-300 shadow-xs transition-all hover:border-amber-400 hover:bg-amber-500/25 cursor-pointer"
              title={lang === 'el' ? 'Ύλη & Κουίζ' : 'Syllabus & Quiz Hub'}
              aria-label={lang === 'el' ? 'Ύλη & Κουίζ' : 'Syllabus & Quiz Hub'}
            >
              <GraduationCap className="w-4 h-4 text-amber-400" />
            </button>
          )}

          {/* Model Selector Dropdown */}
          <div className="relative">
            <button
              id="btn-model-selector"
              onClick={() => setModelDropdownOpen(!modelDropdownOpen)}
              className={`flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-mono font-bold text-white shadow-xs transition-all hover:border-amber-300 cursor-pointer ${currentTheme.classes.bgCard} ${currentTheme.classes.borderPrimary}`}
              title={currentModelObj.name}
              aria-label={lang === 'el' ? 'Επιλογή AI Μοντέλου' : 'Select AI model'}
            >
              <Cpu className="w-4 h-4 text-amber-400" />
              <span className="hidden md:inline font-mono text-[11px]">{currentModelObj.badge}</span>
              <ChevronDown className="w-3 h-3 text-slate-400" />
            </button>

            {modelDropdownOpen && (
              <div
                className={`absolute left-0 sm:right-0 sm:left-auto mt-2 w-72 max-w-[calc(100vw-1.5rem)] max-h-[75vh] overflow-y-auto rounded-xl shadow-2xl border ${currentTheme.classes.borderPrimary} ${currentTheme.classes.bgPanel} p-2 z-50 animate-fade-in font-mono`}
              >
                {[
                  { label: lang === 'el' ? 'Μοντέλο Google Gemini' : 'Google Gemini Model', models: visibleGoogleModels, provider: 'Google' },
                  { label: lang === 'el' ? 'Τοπικό Ollama' : 'Local Ollama', models: visibleLocalModels, provider: 'localhost:11434' },
                ].map((group) => (
                  <section key={group.provider}>
                    <div className="text-[10px] font-bold text-slate-400 px-2 py-1 uppercase tracking-wider border-b border-white/10 mb-1 flex items-center justify-between">
                      <span>{group.label}</span>
                      <span className="text-amber-400">{group.provider}</span>
                    </div>
                    <div className="space-y-1 mb-2">
                      {group.models.map((model) => {
                    const isSelected = selectedModel === model.id;
                    return (
                      <button
                        key={model.id}
                        onClick={() => {
                          onSelectModel(model.id);
                          setModelDropdownOpen(false);
                        }}
                        className={`w-full text-left p-2 rounded-lg text-xs transition-all flex items-start justify-between cursor-pointer ${
                          isSelected
                            ? `${currentTheme.classes.badgeBg} ${currentTheme.classes.badgeText} border ${currentTheme.classes.borderPrimary} font-bold`
                            : 'text-slate-300 hover:bg-white/5 border border-transparent'
                        }`}
                      >
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold">{model.name}</span>
                            {model.isDefault && (
                              <span className="text-[9px] px-1 rounded bg-amber-400/20 text-amber-300 border border-amber-400/40">
                                Default
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] opacity-70 mt-0.5 leading-tight">
                            {lang === 'el' ? model.descEl : model.descEn}
                          </div>
                        </div>
                        {isSelected && <Check className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-1" />}
                      </button>
                    );
                      })}
                    </div>
                  </section>
                ))}
                {routingRows.length > 0 && (
                  <section>
                    <div className="text-[10px] font-bold text-slate-400 px-2 py-1 uppercase tracking-wider border-b border-white/10 mb-1 flex items-center justify-between">
                      <span>{lang === 'el' ? 'Αυτόματη σειρά απάντησης' : 'Automatic answer order'}</span>
                      <span className="text-amber-400">auto</span>
                    </div>
                    <div className="space-y-0.5">
                      {routingRows.map((row) => (
                        <div key={row.key} className="flex items-start justify-between gap-2 px-2 py-1 text-[10px]">
                          <div>
                            <div className="font-bold text-slate-200">{row.label}</div>
                            <div className="opacity-60 text-slate-400 leading-tight">
                              {lang === 'el' ? row.hintEl : row.hintEn}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 mt-0.5 rounded border px-1 text-[9px] font-bold ${
                              row.ready
                                ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                                : 'border-slate-500/30 bg-slate-500/10 text-slate-400'
                            }`}
                          >
                            {row.ready ? (lang === 'el' ? 'έτοιμο' : 'ready') : (lang === 'el' ? 'χωρίς κλειδί' : 'no key')}
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center rounded-lg border border-white/10 bg-black/20 p-0.5">
            <button
              type="button"
              onClick={() => onLayoutModeChange('desktop')}
              aria-label={lang === 'el' ? 'Διάταξη υπολογιστή' : 'Desktop layout'}
              aria-pressed={layoutMode === 'desktop'}
              className={`rounded-md p-1.5 transition ${layoutMode === 'desktop' ? 'bg-cyan-400/15 text-cyan-200' : 'text-slate-500 hover:text-slate-200'}`}
            >
              <Laptop className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => onLayoutModeChange('mobile')}
              aria-label={lang === 'el' ? 'Διάταξη κινητού' : 'Mobile layout'}
              aria-pressed={layoutMode === 'mobile'}
              className={`rounded-md p-1.5 transition ${layoutMode === 'mobile' ? 'bg-emerald-400/15 text-emerald-200' : 'text-slate-500 hover:text-slate-200'}`}
            >
              <Smartphone className="h-4 w-4" />
            </button>
          </div>

          {/* Vault & API Keys Button */}
          {onOpenVault && (
            <button
              id="btn-open-vault-modal"
              type="button"
              onClick={onOpenVault}
              className={`relative flex shrink-0 items-center justify-center rounded-lg border p-2 text-amber-200 transition-all hover:border-amber-400 hover:bg-amber-500/15 cursor-pointer ${currentTheme.classes.bgCard} ${currentTheme.classes.borderMuted}`}
              title={lang === 'el' ? 'Ιστορικό, Vault & Κλειδιά' : 'History, Vault & Keys'}
              aria-label={lang === 'el' ? 'Ιστορικό, Vault & Κλειδιά' : 'History, Vault & Keys'}
            >
              <FolderLock className="w-4 h-4 text-amber-400" />
              {typeof status?.vault?.fileCount === 'number' && status.vault.fileCount > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-black text-slate-950">
                  {status.vault.fileCount}
                </span>
              )}
            </button>
          )}

          {/* Theme & Shades Customizer Button */}
          <button
            id="btn-open-theme-modal"
            onClick={onOpenThemeModal}
            className={`relative flex shrink-0 items-center justify-center rounded-lg border p-2 text-white transition-all hover:border-amber-400 cursor-pointer ${currentTheme.classes.bgCard} ${currentTheme.classes.borderMuted}`}
            title={lang === 'el' ? 'Αποχρώσεις & Θέματα' : 'Shades & Themes'}
            aria-label={lang === 'el' ? 'Αποχρώσεις & Θέματα' : 'Shades & Themes'}
          >
            <Palette className="w-4 h-4 text-amber-400" />
            <span
              className="absolute bottom-0.5 right-0.5 h-2 w-2 rounded-full border border-slate-950"
              style={{ backgroundColor: currentTheme.colorSwatch }}
            />
          </button>

          {/* Language Toggle */}
          <button
            id="btn-toggle-lang"
            onClick={() => setLang(lang === 'el' ? 'en' : 'el')}
            className={`px-2 py-1 text-xs font-mono font-bold rounded border ${currentTheme.classes.borderMuted} text-slate-200 hover:bg-white/10 transition-colors`}
          >
            {lang === 'el' ? 'EN' : 'ΕΛ'}
          </button>
        </div>
      </div>
    </header>
  );
};
