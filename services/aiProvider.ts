import { FaceTag, Language, PhotoDescriptionPerson } from '../types';
import type { CaptionContext, DocumentCaptionContext, PhotoAnalysis } from './captionPrompt';
import { MAX_DOCUMENT_PAGES } from './captionPrompt';
export { MAX_DOCUMENT_PAGES };
import { getSharedAiSettings, type CaptionProvider, type RestorationProvider } from './aiKeys';
export type { CaptionProvider, RestorationProvider } from './aiKeys';
import type { RestorationOptions } from './restorationPrompt';
export type { RestorationOptions, QuarterTurns } from './restorationPrompt';
export { MAX_RESTORATION_NOTES } from './restorationPrompt';
import { trackWork } from '../utils/unsavedWork';
import * as Gemini from './geminiService';
import * as Claude from './claudeService';
import * as Flux from './fluxService';

// The three requests below cost money and take a while, so a reload asks before dropping one.

// Which LLM writes photo captions. Claude does not generate images, so it is not a restoration option.
// The archive's shared choice comes first, then this browser's.
export const CAPTION_PROVIDER_KEY = 'ancestry-lens-caption-provider';

export const getCaptionProvider = (): CaptionProvider => {
  const shared = getSharedAiSettings()?.captionProvider;
  if (shared) return shared;
  try { return localStorage.getItem(CAPTION_PROVIDER_KEY) === 'claude' ? 'claude' : 'gemini'; } catch { return 'gemini'; }
};
export const setCaptionProvider = (provider: CaptionProvider): void => {
  localStorage.setItem(CAPTION_PROVIDER_KEY, provider);
};

export const isCaptionProviderConfigured = (provider: CaptionProvider = getCaptionProvider()): boolean =>
  provider === 'claude' ? Claude.isClaudeConfigured() : Gemini.isGeminiConfigured();

export const analyzePhoto = (
  image: string,
  faceTags: FaceTag[] = [],
  dateContext?: string,
  locationContext?: string,
  language: Language = 'en',
  descriptionPeople: PhotoDescriptionPerson[] = [],
  context: CaptionContext = {},
  provider: CaptionProvider = getCaptionProvider(),
): Promise<PhotoAnalysis> =>
  trackWork(() => (provider === 'claude' ? Claude.analyzePhoto : Gemini.analyzePhoto)(image, faceTags, dateContext, locationContext, language, descriptionPeople, context));

/** Describes a document from its first pages (MAX_DOCUMENT_PAGES at most). */
export const analyzeDocument = (pages: string[], document: DocumentCaptionContext, language: Language, provider: CaptionProvider = getCaptionProvider()): Promise<string> =>
  trackWork(() => (provider === 'claude' ? Claude.analyzeDocument : Gemini.analyzeDocument)(pages.slice(0, MAX_DOCUMENT_PAGES), document, language));

export const getCaptionErrorMessage = (error: unknown, language: Language, provider: CaptionProvider = getCaptionProvider()): string =>
  provider === 'claude' ? Claude.getClaudeErrorMessage(error, language) : Gemini.getGeminiErrorMessage(error, language);

// Which image model restores photos.
export const RESTORATION_PROVIDER_KEY = 'ancestry-lens-restoration-provider';

export const getRestorationProvider = (): RestorationProvider => {
  const shared = getSharedAiSettings()?.restorationProvider;
  if (shared) return shared;
  try { return localStorage.getItem(RESTORATION_PROVIDER_KEY) === 'flux' ? 'flux' : 'gemini'; } catch { return 'gemini'; }
};
export const setRestorationProvider = (provider: RestorationProvider): void => {
  localStorage.setItem(RESTORATION_PROVIDER_KEY, provider);
};

export const restorePhoto = (image: string, options: RestorationOptions = {}, provider: RestorationProvider = getRestorationProvider()): Promise<string> =>
  trackWork(() => (provider === 'flux' ? Flux.restorePhoto : Gemini.restorePhoto)(image, options));

export const getRestorationErrorMessage = (error: unknown, language: Language, provider: RestorationProvider = getRestorationProvider()): string =>
  provider === 'flux' ? Flux.getFluxErrorMessage(error, language) : Gemini.getGeminiErrorMessage(error, language);
