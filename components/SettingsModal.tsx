
import React, { useState, useEffect } from 'react';
import { X, Globe, Cpu, Database, Save, AlertCircle, HardDrive, Cloud, FolderOpen, Check, SunMoon } from 'lucide-react';
import { DEFAULT_SLIDE_SECONDS } from './Slideshow';
import { getThemeChoice, setThemeChoice, type ThemeChoice } from '../utils/theme';
import { Language, AppSettings, FirebaseConfig, StorageType } from '../types';
import { translations } from '../utils/translations';
import { storageService } from '../services/storageService';
import { isGeminiConfigured, hasBuiltInGeminiKey, getPersonalGeminiKey, setPersonalGeminiKey } from '../services/geminiService';
import { hostedFirebaseConfig } from '../services/firebaseApp';
import { GEMINI_MODELS } from '../services/geminiModels.mjs';
import { CLAUDE_MODELS } from '../services/claudeModels.mjs';
import { isClaudeConfigured, hasBuiltInClaudeKey, getPersonalClaudeKey, setPersonalClaudeKey } from '../services/claudeService';
import { getCaptionProvider, setCaptionProvider, type CaptionProvider } from '../services/aiProvider';
import { aiSuggestionTranslations } from '../utils/aiSuggestionTranslations';

interface SettingsModalProps {
  currentLanguage: Language;
  onLanguageChange: (lang: Language) => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ currentLanguage, onLanguageChange, onClose }) => {
  const t = translations[currentLanguage];
  const ai = aiSuggestionTranslations[currentLanguage];
  const [activeTab, setActiveTab] = useState<'general' | 'storage'>('general');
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
  const [saveStatus, setSaveStatus] = useState<string>('');
  const [fsConnected, setFsConnected] = useState<boolean>(
      settings.storageType === 'filesystem' && storageService.isFileSystemConnected()
  );

  const [geminiKey, setGeminiKey] = useState<string>(getPersonalGeminiKey());
  const [apiKeyPresent, setApiKeyPresent] = useState<boolean>(isGeminiConfigured());
  const saveGeminiKey = () => {
    setPersonalGeminiKey(geminiKey);
    setApiKeyPresent(isGeminiConfigured());
    setSaveStatus(t.configSaved);
    setTimeout(() => setSaveStatus(''), 2000);
  };

  const [captionProvider, setCaptionProviderState] = useState<CaptionProvider>(getCaptionProvider());
  const chooseCaptionProvider = (provider: CaptionProvider) => { setCaptionProvider(provider); setCaptionProviderState(provider); };
  const [claudeKey, setClaudeKey] = useState<string>(getPersonalClaudeKey());
  const [claudeKeyPresent, setClaudeKeyPresent] = useState<boolean>(isClaudeConfigured());
  const saveClaudeKey = () => {
    setPersonalClaudeKey(claudeKey);
    setClaudeKeyPresent(isClaudeConfigured());
    setSaveStatus(t.configSaved);
    setTimeout(() => setSaveStatus(''), 2000);
  };

  const handleSaveSettings = () => {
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

      storageService.saveSettings(newSettings);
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
      storageService.saveSettings({ ...settings, storageType: 'filesystem' });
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
        <div className="flex border-b border-slate-800 px-6 shrink-0">
            <button 
                onClick={() => setActiveTab('general')}
                className={`py-3 px-4 text-sm font-medium border-b-2 transition-colors flex items-center gap-2 ${activeTab === 'general' ? 'border-sepia-500 text-sepia-100' : 'border-transparent text-slate-400 hover:text-white'}`}
            >
                <Globe size={16} />
                {t.general}
            </button>
            <button 
                onClick={() => setActiveTab('storage')}
                className={`py-3 px-4 text-sm font-medium border-b-2 transition-colors flex items-center gap-2 ${activeTab === 'storage' ? 'border-sepia-500 text-sepia-100' : 'border-transparent text-slate-400 hover:text-white'}`}
            >
                <Database size={16} />
                {t.storage}
            </button>
        </div>

        <div className="p-6 space-y-6 overflow-y-auto">
          
          {activeTab === 'general' && (
              <div className="space-y-6">
                <fieldset className="space-y-3 rounded-xl border border-slate-700 bg-slate-950/40 p-4">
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
                </fieldset>
                <div className="space-y-3">
                    <div className="flex items-center gap-2 text-slate-300 font-medium">
                        <Cpu size={18} className="text-sepia-400" />
                        {t.apiStatusLabel}
                    </div>
                    <div className={`p-3 rounded-lg border flex items-center justify-between ${apiKeyPresent ? 'bg-emerald-950/30 border-emerald-800/50' : 'bg-red-950/30 border-red-800/50'}`}>
                        <span className={`font-medium ${apiKeyPresent ? 'text-emerald-400' : 'text-red-400'}`}>
                            {apiKeyPresent ? t.connected : t.disconnected}
                        </span>
                        <div className={`w-3 h-3 rounded-full ${apiKeyPresent ? 'bg-emerald-500 shadow-[0_0_10px_rgba(16,185,129,0.5)]' : 'bg-red-500'}`} />
                    </div>
                    {!hasBuiltInGeminiKey() && (
                      <div className="space-y-2">
                        <label htmlFor="personal-gemini-key" className="block text-sm text-slate-300">{t.geminiKeyLabel}</label>
                        <div className="flex gap-2">
                          <input id="personal-gemini-key" type="password" autoComplete="off" spellCheck={false}
                            value={geminiKey} onChange={event => setGeminiKey(event.target.value)}
                            className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-200 focus:border-sepia-500 focus:outline-none" />
                          <button type="button" onClick={saveGeminiKey} className="rounded-lg bg-sepia-700 px-4 py-2 text-sm font-medium text-on-action hover:bg-sepia-600">{t.save}</button>
                        </div>
                        <p className="text-xs leading-relaxed text-slate-500">{t.geminiKeyHelp}{' '}
                          <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer" className="text-sepia-400 underline">aistudio.google.com/apikey</a></p>
                      </div>
                    )}
                </div>

                <fieldset className="space-y-3">
                    <legend className="mb-1 font-medium text-slate-300">{t.captionProviderLabel}</legend>
                    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t.captionProviderLabel}>
                        {(['gemini', 'claude'] as const).map(provider => (
                          <button key={provider} type="button" role="radio" aria-checked={captionProvider === provider} onClick={() => chooseCaptionProvider(provider)}
                            className={`min-h-[44px] rounded border text-sm font-semibold transition-colors ${captionProvider === provider ? 'border-oxblood bg-vellum text-ink' : 'border-edge bg-paper text-ink-soft hover:bg-vellum'}`}>
                            {provider === 'gemini' ? 'Gemini' : 'Claude'}
                          </button>
                        ))}
                    </div>
                    <p className="text-xs leading-relaxed text-slate-400">{t.captionProviderHelp}</p>
                    {captionProvider === 'claude' && (
                      <div className="space-y-2">
                        <div className={`p-3 rounded-lg border flex items-center justify-between ${claudeKeyPresent ? 'bg-emerald-950/30 border-emerald-800/50' : 'bg-red-950/30 border-red-800/50'}`}>
                            <span className={`font-medium ${claudeKeyPresent ? 'text-emerald-400' : 'text-red-400'}`}>
                                {t.claudeStatusLabel}: {claudeKeyPresent ? t.connected : t.disconnected}
                            </span>
                            <div className={`w-3 h-3 rounded-full ${claudeKeyPresent ? 'bg-emerald-500' : 'bg-red-500'}`} />
                        </div>
                        {!hasBuiltInClaudeKey() && (<>
                          <label htmlFor="personal-claude-key" className="block text-sm text-slate-300">{t.claudeKeyLabel}</label>
                          <div className="flex gap-2">
                            <input id="personal-claude-key" type="password" autoComplete="off" spellCheck={false}
                              value={claudeKey} onChange={event => setClaudeKey(event.target.value)}
                              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-200 focus:border-sepia-500 focus:outline-none" />
                            <button type="button" onClick={saveClaudeKey} className="rounded-lg bg-sepia-700 px-4 py-2 text-sm font-medium text-on-action hover:bg-sepia-600">{t.save}</button>
                          </div>
                          <p className="text-xs leading-relaxed text-slate-500">{t.claudeKeyHelp}{' '}
                            <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer" className="text-sepia-400 underline">platform.claude.com</a></p>
                        </>)}
                      </div>
                    )}
                </fieldset>

                <div className="rounded-lg border border-slate-700 bg-slate-950/50 p-4 space-y-3 text-sm">
                    <div>
                        <p className="font-medium text-slate-200">{currentLanguage === 'sk' ? 'Obnova fotografií' : 'Photo restoration'}</p>
                        <p className="text-slate-400">Nano Banana 2.1 · 2K</p>
                        <p className="text-xs text-slate-500">{currentLanguage === 'sk' ? 'Verná obnova tvárí, kompozície a prirodzených farieb.' : 'Conservative restoration of faces, composition and natural colors.'}</p>
                    </div>
                    <div>
                        <p className="font-medium text-slate-200">{currentLanguage === 'sk' ? 'Popisy' : 'Captions'}</p>
                        <p className="text-slate-400">{captionProvider === 'claude' ? CLAUDE_MODELS.analysis : GEMINI_MODELS.analysis}</p>
                        {captionProvider === 'gemini' && <p className="text-xs text-slate-500">{currentLanguage === 'sk' ? 'Záložný model pri nedostupnosti: ' : 'Fallback when unavailable: '}{GEMINI_MODELS.analysisFallback}</p>}
                    </div>
                    <a href="https://aistudio.google.com/usage" target="_blank" rel="noreferrer" className="inline-block text-sepia-400 underline">
                        {currentLanguage === 'sk' ? 'Využitie API a limity projektu' : 'API usage and project limits'}
                    </a>
                </div>

                <div className="space-y-2">
                    <label htmlFor="slide-seconds" className="block font-medium text-slate-300">{t.slideSecondsLabel}</label>
                    <input id="slide-seconds" type="number" inputMode="numeric" min={2} max={120} step={1} value={settings.slideSeconds ?? DEFAULT_SLIDE_SECONDS}
                      onChange={event => { const value = Math.round(Number(event.target.value)); setSettings(current => ({ ...current, slideSeconds: Number.isFinite(value) && value > 0 ? Math.min(value, 120) : undefined })); }}
                      className="h-10 w-28 rounded border border-edge bg-paper px-3 text-[15px] tabular-nums text-ink focus:border-oxblood focus:outline-none" />
                    <p className="text-xs leading-relaxed text-slate-400">{t.slideSecondsHelp}</p>
                </div>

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
                    <div className="flex items-center gap-2 text-slate-300 font-medium">
                        <Database size={18} className="text-sepia-400" />
                        {t.storageType}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div 
                            onClick={() => setSettings({...settings, storageType: 'local'})}
                            className={`p-3 rounded-xl border cursor-pointer transition-all ${settings.storageType === 'local' ? 'bg-sepia-900/20 border-sepia-500 ring-1 ring-sepia-500' : 'bg-slate-800 border-slate-700 hover:bg-slate-750'}`}
                        >
                            <div className="flex items-center gap-2 mb-2">
                                <HardDrive size={20} className={settings.storageType === 'local' ? 'text-sepia-400' : 'text-slate-400'} />
                                <span className="font-semibold text-white text-sm">{t.localStorage}</span>
                            </div>
                            <p className="text-[10px] text-slate-400 leading-relaxed">
                                {t.localStorageDesc}
                            </p>
                        </div>

                        <div 
                            onClick={() => setSettings({...settings, storageType: 'cloud'})}
                            className={`p-3 rounded-xl border cursor-pointer transition-all ${settings.storageType === 'cloud' ? 'bg-sepia-900/20 border-sepia-500 ring-1 ring-sepia-500' : 'bg-slate-800 border-slate-700 hover:bg-slate-750'}`}
                        >
                            <div className="flex items-center gap-2 mb-2">
                                <Cloud size={20} className={settings.storageType === 'cloud' ? 'text-sepia-400' : 'text-slate-400'} />
                                <span className="font-semibold text-white text-sm">{t.cloudStorage}</span>
                            </div>
                            <p className="text-[10px] text-slate-400 leading-relaxed">
                                {t.cloudStorageDesc}
                            </p>
                        </div>
                        
                        <div 
                            onClick={() => setSettings({...settings, storageType: 'filesystem'})}
                            className={`p-3 rounded-xl border cursor-pointer transition-all ${settings.storageType === 'filesystem' ? 'bg-sepia-900/20 border-sepia-500 ring-1 ring-sepia-500' : 'bg-slate-800 border-slate-700 hover:bg-slate-750'}`}
                        >
                            <div className="flex items-center gap-2 mb-2">
                                <FolderOpen size={20} className={settings.storageType === 'filesystem' ? 'text-sepia-400' : 'text-slate-400'} />
                                <span className="font-semibold text-white text-sm">Local Native</span>
                            </div>
                            <p className="text-[10px] text-slate-400 leading-relaxed">
                                {t.filesystemStorageDesc}
                            </p>
                        </div>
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
                            value={fbConfig}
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
