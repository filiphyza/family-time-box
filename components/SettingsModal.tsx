
import React, { useReducer, useState } from 'react';
import { X, Globe, History, Users, Cpu, Database, Save, AlertCircle, HardDrive, Cloud, FolderOpen, Check, SunMoon } from 'lucide-react';
import { DEFAULT_SLIDE_SECONDS } from './Slideshow';
import { getThemeChoice, setThemeChoice, type ThemeChoice } from '../utils/theme';
import { Language, AppSettings, FirebaseConfig, StorageType } from '../types';
import { clearAddress } from '../hooks/useAddress';
import { useLeaveGuard } from '../utils/leaveGuard';
import { sameValue } from '../utils/photoChanges';
import type { SettingsTab } from '../utils/route';
import { translations } from '../utils/translations';
import { storageService } from '../services/storageService';
import { trackWork } from '../utils/unsavedWork';
import { leaveArchive, reloadApp } from '../utils/lazyLoad';
import { aiKeySource, getAiKey, getEnteredAiKey, getSharedAiSettings, setBrowserAiKey, type AiKeyName, type SharedAiSettings } from '../services/aiKeys';
import { hostedFirebaseConfig } from '../services/firebaseApp';
import { GEMINI_MODELS } from '../services/geminiModels.mjs';
import { CLAUDE_MODELS } from '../services/claudeModels.mjs';
import { getCaptionProvider, setCaptionProvider, type CaptionProvider, getRestorationProvider, setRestorationProvider, type RestorationProvider } from '../services/aiProvider';
import { aiSuggestionTranslations } from '../utils/aiSuggestionTranslations';

/** A two-or-more option provider choice drawn as segmented radio buttons. */
function ProviderSwitch<T extends string>({ labelledBy, options, value, onChange }: {
  labelledBy: string; options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-labelledby={labelledBy}>
      {options.map(option => (
        <button key={option.value} type="button" role="radio" aria-checked={value === option.value} onClick={() => onChange(option.value)}
          className={`min-h-[44px] rounded border text-sm font-semibold transition-colors ${value === option.value ? 'border-oxblood bg-vellum text-ink' : 'border-edge bg-paper text-ink-soft hover:bg-vellum'}`}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

interface ApiKeyFieldProps {
  id: string;
  name: AiKeyName;
  label: string;
  busy: boolean;
  onSave: (name: AiKeyName, value: string) => void;
  help: string;
  linkHref: string;
  linkText: string;
  t: (typeof translations)['en'];
}

/** One provider key: its label with a status dot, the field to paste it, and which devices it works on. */
const ApiKeyField: React.FC<ApiKeyFieldProps> = ({ id, name, label, busy, onSave, help, linkHref, linkText, t }) => {
  const [value, setValue] = useState(getEnteredAiKey(name));
  useLeaveGuard(() => value.trim() !== getEnteredAiKey(name).trim());
  const source = aiKeySource(name), present = source !== 'none', cloud = getSharedAiSettings() !== null;
  return <div className="space-y-2">
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={id} className="text-sm text-slate-300">{label}</label>
      <span className={`flex items-center gap-2 text-xs font-medium ${present ? 'text-emerald-400' : 'text-red-400'}`}>
        <span className={`h-2.5 w-2.5 rounded-full ${present ? 'bg-emerald-500' : 'bg-red-500'}`} aria-hidden="true" />
        {present ? t.connected : t.disconnected}
      </span>
    </div>
      <div className="flex gap-2">
        <input id={id} type="password" autoComplete="off" spellCheck={false}
          value={value} onChange={event => setValue(event.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-200 focus:border-sepia-500 focus:outline-none" />
        <button type="button" disabled={busy} onClick={() => onSave(name, value)} className="rounded-lg bg-sepia-700 px-4 py-2 text-sm font-medium text-on-action hover:bg-sepia-600 disabled:opacity-50">{t.save}</button>
      </div>
      {source === 'shared' && <p className="text-xs leading-relaxed text-slate-400">{t.keyShared}</p>}
      {cloud && (source === 'browser' || source === 'build') && <div className="space-y-2 rounded border border-oxblood bg-paper p-3">
        <p className="text-sm font-semibold text-ink">{t.keyOnlyHere}</p>
        <button type="button" disabled={busy} onClick={() => onSave(name, getAiKey(name))} className="min-h-[36px] rounded bg-action px-3 text-sm font-semibold text-on-action hover:bg-action-hover disabled:opacity-50">{t.keyShare}</button>
        <p className="text-xs leading-relaxed text-ink-soft">{t.keyShareHelp}</p>
      </div>}
      <p className="text-xs leading-relaxed text-slate-500">{help}{' '}
        <a href={linkHref} target="_blank" rel="noreferrer" className="text-sepia-400 underline">{linkText}</a></p>
  </div>;
};

import type { FamilyTreePerson } from '../types';
import type { PeopleDirectory } from '../utils/personDirectory';
import type { Permissions } from '../utils/roles';
import type { SuggestionTargets } from '../hooks/useFamilySuggestions';
import { HistoryList, PeopleSettings } from './lazyDialogs';

interface SettingsModalProps {
  can: Permissions;
  /** Who can be given access; only for the owner of a hosted archive. */
  family?: { people: FamilyTreePerson[]; directory: PeopleDirectory };
  /** Whom and what the change history names; without it there is none to show. */
  historyOf?: SuggestionTargets;
  language: Language;
  onLanguageChange: (lang: Language) => void;
  onClose: () => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ can, family, historyOf, language: currentLanguage, onLanguageChange, onClose, tab, onTabChange: setActiveTab }) => {
  const t = translations[currentLanguage];
  const ai = aiSuggestionTranslations[currentLanguage];
  const activeTab = tab === 'people' && !family || tab === 'history' && !historyOf || tab === 'storage' && !can.edit ? 'general' : tab;
  const [theme, setTheme] = useState<ThemeChoice>(getThemeChoice());
  const chooseTheme = (choice: ThemeChoice) => { setThemeChoice(choice); setTheme(choice); };
  const [settings, setSettings] = useState<AppSettings>(storageService.getSettings());
  const [fbConfig, setFbConfig] = useState<string>(
    JSON.stringify(settings.firebaseConfig || hostedFirebaseConfig || {
      apiKey: "",
      authDomain: "",
      projectId: "",
      storageBucket: "",
      messagingSenderId: "",
      appId: ""
    }, null, 2)
  );
  const [openedConfig] = useState(fbConfig);
  // The language is saved when it is chosen.
  useLeaveGuard(() => fbConfig !== openedConfig || !sameValue({ ...settings, language: currentLanguage }, { ...storageService.getSettings(), language: currentLanguage }));
  const [saveStatus, setSaveStatus] = useState<string>('');
  const [fsConnected, setFsConnected] = useState<boolean>(
      settings.storageType === 'filesystem' && storageService.isFileSystemConnected()
  );

  // In the cloud archive, keys and choices go to all its devices; otherwise they stay in this browser.
  const [savingAi, setSavingAi] = useState(false);
  const [aiSaveFailed, setAiSaveFailed] = useState(false);
  const shareAiSettings = async (change: Partial<SharedAiSettings>): Promise<boolean> => {
    const shared = getSharedAiSettings();
    if (!shared) return false;
    setSavingAi(true); setAiSaveFailed(false);
    try { await trackWork(() => storageService.saveSharedAiSettings({ ...shared, ...change })); return true; }
    catch (error) { console.error('Could not save the shared AI settings', error); setAiSaveFailed(true); return false; }
    finally { setSavingAi(false); }
  };
  const saveAiKey = async (name: AiKeyName, value: string) => {
    const shared = getSharedAiSettings();
    if (shared) {
      // The choice of provider goes with the key, or another device would ask for a different one.
      if (!await shareAiSettings({ keys: { ...shared.keys, [name]: value.trim() }, captionProvider: getCaptionProvider(), restorationProvider: getRestorationProvider() })) return;
      setBrowserAiKey(name, '');
    } else setBrowserAiKey(name, value);
    setSaveStatus(t.configSaved);
    setTimeout(() => setSaveStatus(''), 2000);
  };
  const keyField = { busy: savingAi, onSave: saveAiKey, t };
  const apiKeyPresent = aiKeySource('gemini') !== 'none';

  // Read on every render: the choice may belong to an archive that is no longer the open one.
  const [, providerChanged] = useReducer((count: number) => count + 1, 0);
  const restorationProvider = getRestorationProvider();
  const chooseRestorationProvider = async (provider: RestorationProvider) => {
    if (getSharedAiSettings() && !await shareAiSettings({ restorationProvider: provider })) return;
    setRestorationProvider(provider); providerChanged();
  };

  const captionProvider = getCaptionProvider();
  const chooseCaptionProvider = async (provider: CaptionProvider) => {
    if (getSharedAiSettings() && !await shareAiSettings({ captionProvider: provider })) return;
    setCaptionProvider(provider); providerChanged();
  };

  // Shown once: in the first block whose chosen provider is Gemini.
  const geminiKeyField = (<>
    <ApiKeyField id="personal-gemini-key" name="gemini" label={t.geminiKeyLabel} {...keyField}
      help={t.geminiKeyHelp} linkHref="https://aistudio.google.com/apikey" linkText="aistudio.google.com/apikey" />
    <a href="https://aistudio.google.com/usage" target="_blank" rel="noreferrer" className="inline-block text-xs text-sepia-400 underline">{t.apiUsageLink}</a>
  </>);

  const handleSaveSettings = async () => {
    try {
      let parsedConfig: FirebaseConfig | undefined = undefined;
      
      if (settings.storageType === 'cloud') {
        parsedConfig = JSON.parse(fbConfig);
      }

      const newSettings: AppSettings = {
        ...settings,
        language: currentLanguage,
        firebaseConfig: parsedConfig
      };

      const save = () => storageService.saveSettings(newSettings);
      const saveAndReload = () => { clearAddress(); return save(); }; // what it points to is in the archive before
      // Both ask first when something is not saved yet; then nothing changes unless the user agrees.
      if (storageService.needsReload(newSettings)) { await reloadApp(currentLanguage, saveAndReload); return; }
      if (newSettings.storageType === storageService.getSettings().storageType) save();
      else if (!await leaveArchive(currentLanguage, save)) return;
      setSettings(newSettings);
      
      if (newSettings.language !== currentLanguage) {
          onLanguageChange(newSettings.language);
      }

      // Saved: close the dialog (onClose reloads the archive and applies language and archive name).
      onClose();
    } catch (e) {
      setSaveStatus("Error: Invalid JSON Config");
    }
  };

  const handleConnectFileSystem = async () => {
      // Must save setting first to ensure service uses FS adapter
      if (!await leaveArchive(currentLanguage, () => storageService.saveSettings({ ...settings, storageType: 'filesystem' }))) return;
      const success = await storageService.connectFileSystem();
      setFsConnected(success);
      if(success) setSaveStatus(t.folderSelected);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--scrim)] sm:items-center sm:p-4">
      <div role="dialog" aria-modal="true" aria-label={t.settingsTitle} className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden border border-hairline bg-paper shadow-float animate-[rk-fade_.2s_ease-out] sm:max-h-[90vh]">
        
        <div className="flex justify-between items-center p-6 border-b border-slate-800 shrink-0">
          <h2 className="text-xl font-semibold text-white">{t.settingsTitle}</h2>
          <button type="button" onClick={onClose} aria-label={`${t.close}: ${t.settingsTitle}`} title={t.close} className="inline-flex h-11 w-11 items-center justify-center rounded text-ink-soft transition-colors hover:bg-vellum hover:text-ink sm:h-10 sm:w-10">
            <X size={20} />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex shrink-0 flex-wrap border-b border-slate-800 px-2 sm:px-6">
            <button 
                onClick={() => setActiveTab('general')}
                className={`py-3 px-4 text-sm font-medium border-b-2 transition-colors flex items-center gap-2 ${activeTab === 'general' ? 'border-sepia-500 text-sepia-100' : 'border-transparent text-slate-400 hover:text-white'}`}
            >
                <Globe size={16} />
                {t.general}
            </button>
            {family && <button
                onClick={() => setActiveTab('people')}
                className={`py-3 px-4 text-sm font-medium border-b-2 transition-colors flex items-center gap-2 ${activeTab === 'people' ? 'border-sepia-500 text-sepia-100' : 'border-transparent text-slate-400 hover:text-white'}`}
            >
                <Users size={16} />
                {t.people}
            </button>}
            {historyOf && <button
                onClick={() => setActiveTab('history')}
                className={`py-3 px-4 text-sm font-medium border-b-2 transition-colors flex items-center gap-2 ${activeTab === 'history' ? 'border-sepia-500 text-sepia-100' : 'border-transparent text-slate-400 hover:text-white'}`}
            >
                <History size={16} />
                {t.changeHistory}
            </button>}
            {can.edit && <button 
                onClick={() => setActiveTab('storage')}
                className={`py-3 px-4 text-sm font-medium border-b-2 transition-colors flex items-center gap-2 ${activeTab === 'storage' ? 'border-sepia-500 text-sepia-100' : 'border-transparent text-slate-400 hover:text-white'}`}
            >
                <Database size={16} />
                {t.storage}
            </button>}
        </div>

        <div className="p-6 space-y-6 overflow-y-auto">
          
          {activeTab === 'people' && family && <PeopleSettings {...family} language={currentLanguage} />}
          {activeTab === 'history' && historyOf && <HistoryList targets={historyOf} owner={can.managePeople} language={currentLanguage} />}
          {activeTab === 'general' && (
              <div className="space-y-6">
                {can.edit && <fieldset className="space-y-3 rounded-xl border border-slate-700 bg-slate-950/40 p-4">
                  <legend className="px-1 text-sm font-semibold text-slate-100">{ai.settingsTitle}</legend>
                  <p className="text-xs leading-relaxed text-slate-400">{ai.settingsHelp}</p>
                  {(['manual', 'automatic'] as const).map(mode => <label key={mode} className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${(settings.suggestionMode || 'manual') === mode ? 'border-violet-500 bg-violet-950/30' : 'border-slate-700 bg-slate-900'}`}>
                    <input type="radio" name="suggestionMode" value={mode} aria-label={mode === 'manual' ? ai.manual : ai.automatic}
                      checked={(settings.suggestionMode || 'manual') === mode}
                      onChange={() => setSettings(current => ({ ...current, suggestionMode: mode }))}
                      className="mt-1 shrink-0 accent-violet-400" />
                    <span className="min-w-0 space-y-1">
                      <span className="block text-sm font-medium text-slate-100">{mode === 'manual' ? ai.manual : ai.automatic}</span>
                      <span className="block text-xs leading-relaxed text-slate-400">{mode === 'manual' ? ai.manualHelp : ai.automaticHelp}</span>
                    </span>
                  </label>)}
                  <p className="text-xs leading-relaxed text-violet-200">{ai.automaticReview}</p>
                  <p className="text-xs leading-relaxed text-slate-400">{ai.backgroundHelp}</p>
                </fieldset>}
                {can.edit && <section className="space-y-3" aria-labelledby="ai-services-title">
                    <p id="ai-services-title" className="flex items-center gap-2 font-medium text-slate-300">
                        <Cpu size={18} className="text-sepia-400" aria-hidden="true" />
                        {t.apiStatusLabel}
                    </p>
                    {!can.managePeople ? <p className="text-sm text-slate-400">{t.aiOwnerOnly}</p> : <>
                    {aiSaveFailed && <p role="alert" className="text-sm text-oxblood">{t.keyShareFailed}</p>}

                    <div className="space-y-3 rounded-lg border border-slate-700 bg-slate-950/40 p-4">
                        <div>
                            <p id="restoration-provider-title" className="font-medium text-slate-200">{t.restorationTitle}</p>
                            <p className="text-xs leading-relaxed text-slate-400">{t.restorationHelp}</p>
                        </div>
                        <ProviderSwitch labelledBy="restoration-provider-title" value={restorationProvider} onChange={chooseRestorationProvider}
                          options={[{ value: 'gemini', label: 'Gemini' }, { value: 'flux', label: 'FLUX Kontext' }] as const} />
                        <p className="text-xs leading-relaxed text-slate-500">
                            {t.modelLabel}: {restorationProvider === 'flux' ? `FLUX.1 Kontext [pro] (fal.ai) · ${t.fluxAspectNote}` : 'Nano Banana 3 · 2K'}
                        </p>
                        {restorationProvider === 'gemini' ? geminiKeyField : (<>
                          <ApiKeyField id="personal-fal-key" name="fal" label={t.falKeyLabel} {...keyField}
                            help={t.falKeyHelp} linkHref="https://fal.ai/dashboard/keys" linkText="fal.ai/dashboard/keys" />
                          <a href="https://fal.ai/dashboard/usage-billing" target="_blank" rel="noreferrer" className="inline-block text-xs text-sepia-400 underline">{t.apiUsageLink}</a>
                        </>)}
                    </div>

                    <div className="space-y-3 rounded-lg border border-slate-700 bg-slate-950/40 p-4">
                        <div>
                            <p id="caption-provider-title" className="font-medium text-slate-200">{t.captionProviderLabel}</p>
                            <p className="text-xs leading-relaxed text-slate-400">{t.captionProviderHelp}</p>
                        </div>
                        <ProviderSwitch labelledBy="caption-provider-title" value={captionProvider} onChange={chooseCaptionProvider}
                          options={[{ value: 'gemini', label: 'Gemini' }, { value: 'claude', label: 'Claude' }] as const} />
                        <p className="text-xs text-slate-500">
                            {t.modelLabel}: {captionProvider === 'claude' ? CLAUDE_MODELS.analysis : `${GEMINI_MODELS.analysis} (${t.fallbackLabel} ${GEMINI_MODELS.analysisFallback})`}
                        </p>
                        {captionProvider === 'claude' ? (<>
                          <ApiKeyField id="personal-claude-key" name="claude" label={t.claudeKeyLabel} {...keyField}
                            help={t.claudeKeyHelp} linkHref="https://platform.claude.com/settings/keys" linkText="platform.claude.com" />
                          <a href="https://platform.claude.com/usage" target="_blank" rel="noreferrer" className="inline-block text-xs text-sepia-400 underline">{t.apiUsageLink}</a>
                        </>) : restorationProvider === 'gemini' ? (
                          // The Gemini key is already shown in the restoration block.
                          <p className={`text-sm ${apiKeyPresent ? 'text-slate-400' : 'text-red-400'}`}>{apiKeyPresent ? t.captionsUseGeminiKey : t.captionsNeedGeminiKey}</p>
                        ) : geminiKeyField}
                    </div>
                    </>}
                </section>}

                <div className="space-y-2">
                    <label htmlFor="slide-seconds" className="block font-medium text-slate-300">{t.slideSecondsLabel}</label>
                    <input id="slide-seconds" type="number" inputMode="numeric" min={2} max={120} step={1} value={settings.slideSeconds ?? DEFAULT_SLIDE_SECONDS}
                      onChange={event => { const value = Math.round(Number(event.target.value)); setSettings(current => ({ ...current, slideSeconds: Number.isFinite(value) && value > 0 ? Math.min(value, 120) : undefined })); }}
                      className="h-10 w-28 rounded border border-edge bg-paper px-3 text-[15px] tabular-nums text-ink focus:border-oxblood focus:outline-none" />
                    <p className="text-xs leading-relaxed text-slate-400">{t.slideSecondsHelp}</p>
                </div>

                {can.edit && <>
                <label className="flex min-h-[44px] cursor-pointer items-start gap-3">
                    <input type="checkbox" checked={settings.showPlaces !== false} aria-describedby="show-places-help"
                      onChange={event => { const showPlaces = event.target.checked; setSettings(current => ({ ...current, showPlaces })); }}
                      className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[rgb(var(--rk-action))]" />
                    <span className="min-w-0 space-y-1">
                      <span className="block font-medium text-slate-300">{t.showPlacesLabel}</span>
                      <span id="show-places-help" className="block text-xs leading-relaxed text-slate-400">{t.showPlacesHelp}</span>
                    </span>
                </label>

                <label className="flex min-h-[44px] cursor-pointer items-start gap-3">
                    <input type="checkbox" checked={settings.groupSeries !== false} aria-describedby="group-series-help"
                      onChange={event => { const groupSeries = event.target.checked; setSettings(current => ({ ...current, groupSeries })); }}
                      className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[rgb(var(--rk-action))]" />
                    <span className="min-w-0 space-y-1">
                      <span className="block font-medium text-slate-300">{t.groupSeriesLabel}</span>
                      <span id="group-series-help" className="block text-xs leading-relaxed text-slate-400">{t.groupSeriesHelp}</span>
                    </span>
                </label>
                </>}

                <fieldset className="space-y-3">
                    <legend className="mb-3 flex items-center gap-2 font-medium text-slate-300">
                        <SunMoon size={18} strokeWidth={1.5} className="text-ink-soft" aria-hidden="true" />
                        {t.appearance}
                    </legend>
                    <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={t.appearance}>
                        {(['light', 'dark', 'system'] as const).map(choice => (
                          <button key={choice} type="button" role="radio" aria-checked={theme === choice} onClick={() => chooseTheme(choice)}
                            className={`min-h-[44px] rounded border text-sm font-semibold transition-colors ${theme === choice ? 'border-oxblood bg-vellum text-ink' : 'border-edge bg-paper text-ink-soft hover:bg-vellum'}`}>
                            {choice === 'light' ? t.themeLight : choice === 'dark' ? t.themeDark : t.themeSystem}
                          </button>
                        ))}
                    </div>
                    <p className="text-xs leading-relaxed text-slate-400">{t.themeHelp}</p>
                </fieldset>

                <div className="space-y-3">
                    <div className="flex items-center gap-2 text-slate-300 font-medium">
                        <Globe size={18} className="text-sepia-400" />
                        {t.languageLabel}
                    </div>
                    
                    <div className="grid grid-cols-2 gap-3">
                        <button 
                            onClick={() => onLanguageChange('en')}
                            className={`flex items-center justify-center gap-2 py-3 rounded-lg border transition-all ${
                                currentLanguage === 'en' 
                                ? 'bg-sepia-900/40 border-sepia-500 text-sepia-100' 
                                : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-750'
                            }`}
                        >
                                                        English
                        </button>
                        <button 
                            onClick={() => onLanguageChange('sk')}
                            className={`flex items-center justify-center gap-2 py-3 rounded-lg border transition-all ${
                                currentLanguage === 'sk' 
                                ? 'bg-sepia-900/40 border-sepia-500 text-sepia-100' 
                                : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-750'
                            }`}
                        >
                                                        Slovenský
                        </button>
                    </div>
                </div>
              </div>
          )}

          {activeTab === 'storage' && (
              <div className="space-y-6">
                 
                 <div className="space-y-3">
                    <div id="storage-type-title" className="flex items-center gap-2 text-slate-300 font-medium">
                        <Database size={18} className="text-sepia-400" aria-hidden="true" />
                        {t.storageType}
                    </div>
                    <div role="radiogroup" aria-labelledby="storage-type-title" className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        {([
                          { type: 'local', name: t.localStorage, help: t.localStorageDesc, Icon: HardDrive },
                          { type: 'cloud', name: t.cloudStorage, help: t.cloudStorageDesc, Icon: Cloud },
                          { type: 'filesystem', name: 'Local Native', help: t.filesystemStorageDesc, Icon: FolderOpen },
                        ] as const).map(({ type, name, help, Icon }) => (
                          <label key={type} className={`p-3 rounded-xl border cursor-pointer transition-all has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-oxblood ${settings.storageType === type ? 'bg-sepia-900/20 border-sepia-500 ring-1 ring-sepia-500' : 'bg-slate-800 border-slate-700 hover:bg-slate-750'}`}>
                            <input type="radio" name="storageType" value={type} aria-label={name} aria-describedby={`storage-${type}-help`} className="sr-only"
                              checked={settings.storageType === type} onChange={() => setSettings({ ...settings, storageType: type })} />
                            <span className="flex items-center gap-2 mb-2">
                                <Icon size={20} className={settings.storageType === type ? 'text-sepia-400' : 'text-slate-400'} aria-hidden="true" />
                                <span className="font-semibold text-white text-sm">{name}</span>
                            </span>
                            <span id={`storage-${type}-help`} className="block text-[10px] text-slate-400 leading-relaxed">{help}</span>
                          </label>
                        ))}
                    </div>
                 </div>

                 {/* Filesystem Config */}
                 {settings.storageType === 'filesystem' && (
                     <div className="bg-slate-950 border border-sepia-900/50 rounded-lg p-4 animate-in fade-in slide-in-from-top-2">
                         <div className="flex items-center justify-between">
                            <span className="text-sm text-slate-300">
                                {fsConnected ? t.folderSelected : t.filesystemStorage}
                            </span>
                            <button 
                                onClick={handleConnectFileSystem}
                                className={`px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors ${fsConnected ? 'bg-emerald-600/20 text-emerald-400 border border-emerald-600/50' : 'bg-sepia-600 hover:bg-sepia-500 text-on-action'}`}
                            >
                                {fsConnected ? <Check size={16} /> : <FolderOpen size={16} />}
                                {fsConnected ? 'Connected' : t.selectFolder}
                            </button>
                         </div>
                         <p className="text-xs text-slate-500 mt-2">
                            Select a folder on your computer. All photos will be saved there as real files.
                         </p>
                     </div>
                 )}

                 {/* Firebase Config Input */}
                 {settings.storageType === 'cloud' && (
                     <div className="space-y-3 animate-in fade-in slide-in-from-top-4">
                        <div className="flex items-center justify-between">
                             <div className="flex items-center gap-2 text-slate-300 font-medium">
                                <AlertCircle size={18} className="text-sepia-400" />
                                {t.firebaseConfig}
                             </div>
                             <a href="https://firebase.google.com/docs/web/setup" target="_blank" rel="noreferrer" className="text-xs text-sepia-400 hover:underline">
                                Help
                             </a>
                        </div>
                        <textarea
                            value={fbConfig} aria-label={t.firebaseConfig}
                            onChange={(e) => setFbConfig(e.target.value)}
                            className="w-full h-48 bg-slate-950 border border-slate-700 rounded-lg p-3 text-xs font-mono text-slate-300 focus:ring-2 focus:ring-sepia-500 focus:outline-none"
                            placeholder='{ "apiKey": "...", ... }'
                        />
                     </div>
                 )}


              </div>
          )}

        </div>

        <div className="flex flex-col-reverse gap-3 border-t border-hairline p-4 pb-[calc(16px+env(safe-area-inset-bottom))] sm:flex-row sm:items-center sm:justify-end sm:p-6 shrink-0">
            {saveStatus && <p role="status" className={`text-sm sm:mr-auto ${saveStatus.includes('Error') ? 'text-oxblood' : 'text-poplar'}`}>{saveStatus}</p>}
            <button type="button" onClick={onClose} className="min-h-[44px] rounded border border-edge bg-paper px-4 text-sm font-semibold text-ink transition-colors hover:bg-vellum sm:min-h-[36px]">
                {t.close}
            </button>
            <button type="button" onClick={handleSaveSettings} className="flex min-h-[44px] items-center justify-center gap-2 rounded bg-action px-4 text-sm font-semibold text-on-action transition-colors hover:bg-action-hover sm:min-h-[36px]">
                <Save size={16} strokeWidth={1.5} aria-hidden="true" />{t.saveSettings}
            </button>
        </div>
      </div>
    </div>
  );
};
