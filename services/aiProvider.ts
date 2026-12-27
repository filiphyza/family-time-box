import { FaceTag, Language, PhotoDescriptionPerson } from '../types';
import type { CaptionContext, DocumentCaptionContext, PhotoAnalysis } from './captionPrompt';
import { MAX_DOCUMENT_PAGES, getImageDetails } from './captionPrompt';
export { MAX_DOCUMENT_PAGES };
import { getSharedAiSettings, type CaptionProvider, type RestorationProvider } from './aiKeys';
export type { CaptionProvider, RestorationProvider } from './aiKeys';
import type { RestorationOptions } from './restorationOptions';
export type { RestorationOptions, RestorationPreset } from './restorationOptions';
export { MAX_RESTORATION_NOTES } from './restorationOptions';
import type { Restoration } from './restorationFit';
import { loadOnDemand } from '../utils/lazyLoad';
import * as Gemini from './geminiService';
import * as Claude from './claudeService';
import * as Flux from './fluxService';

// The three requests below cost money: start them only inside runAiRequest() (aiRequests.ts).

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
  (provider === 'claude' ? Claude.analyzePhoto : Gemini.analyzePhoto)(image, faceTags, dateContext, locationContext, language, descriptionPeople, context);

/** Describes a document from its first pages (MAX_DOCUMENT_PAGES at most). */
export const analyzeDocument = (pages: string[], document: DocumentCaptionContext, language: Language, provider: CaptionProvider = getCaptionProvider()): Promise<string> =>
  (provider === 'claude' ? Claude.analyzeDocument : Gemini.analyzeDocument)(pages.slice(0, MAX_DOCUMENT_PAGES), document, language);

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

const loadFit = loadOnDemand(() => import('./restorationFit'));

/** The restored picture in the scan's own proportions, whatever format the model answered in. */
export const restorePhoto = async (image: string, options: RestorationOptions = {}, provider: RestorationProvider = getRestorationProvider()): Promise<Restoration> => {
  // All that the check needs is there before the paid request.
  const [{ prepareFit }, scan] = await Promise.all([loadFit(), getImageDetails(image)]);
  const { fit, close } = prepareFit();
  try {
    const restored = await (provider === 'flux' ? Flux.restorePhoto : Gemini.restorePhoto)(`data:${scan.mimeType};base64,${scan.data}`, options);
    return await fit(scan, restored);
  } finally { close(); }
};

export const getRestorationErrorMessage = (error: unknown, language: Language, provider: RestorationProvider = getRestorationProvider()): string =>
  provider === 'flux' ? Flux.getFluxErrorMessage(error, language) : Gemini.getGeminiErrorMessage(error, language);
