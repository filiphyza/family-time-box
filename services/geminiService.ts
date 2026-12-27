import type { GoogleGenAI, Type, ThinkingLevel, MediaResolution, Modality, GenerateContentConfig } from '@google/genai';
import { FaceTag, Language, PhotoDescriptionPerson } from '../types';
import { GEMINI_MODELS } from './geminiModels.mjs';
import { asksToKeepBw, loadRestorationBrief, normalizeQuarterTurns, type RestorationOptions } from './restorationOptions';
import { looksMonochrome, prepareImage, rotateImage } from './imagePrep';
import { CAPTION_SYSTEM_INSTRUCTION, DOCUMENT_SYSTEM_INSTRUCTION, buildCaptionRequest, buildDocumentRequest, finishCaption, getImageDetails, type CaptionContext, type DocumentCaptionContext, type PhotoAnalysis } from './captionPrompt';
import { getAiKey } from './aiKeys';
import { loadOnDemand } from '../utils/lazyLoad';

export type { PhotoAnalysis } from './captionPrompt';

const getApiKey = (): string => getAiKey('gemini');
export const isGeminiConfigured = (): boolean => Boolean(getApiKey());

// The SDK is loaded with the first request; until then only its types are used.
const loadSdk = loadOnDemand(async () => { const { GoogleGenAI } = await import('@google/genai'); return GoogleGenAI; });
let ai: GoogleGenAI | undefined;
let aiKey = '';
const getClient = async (): Promise<GoogleGenAI> => {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error('Add your Gemini API key in Settings > General.');
  const Client = await loadSdk();
  if (!ai || aiKey !== apiKey) { ai = new Client({ apiKey }); aiKey = apiKey; }
  return ai;
};

// The SDK's enums are plain strings; TypeScript checks the spelling.
const value = <E extends string>(text: `${E}`) => text as E;

export const RESTORATION_CONFIG: GenerateContentConfig = {
  responseModalities: [value<Modality>('IMAGE')],
  imageConfig: { imageSize: '2K' },
  // Do not force a stock aspect ratio onto a historical scan.
  thinkingConfig: { thinkingLevel: value<ThinkingLevel>('MEDIUM') },
  // No maxOutputTokens: Nano Banana 3 rejects it (400 "max_output_tokens is not supported").
  // Avoid silently repeating a billed image generation after a timeout.
  httpOptions: { timeout: 120000, retryOptions: { attempts: 1 } },
};

export const ANALYSIS_CONFIG: GenerateContentConfig = {
  thinkingConfig: { thinkingLevel: value<ThinkingLevel>('MINIMAL') },
  mediaResolution: value<MediaResolution>('MEDIA_RESOLUTION_HIGH'),
  maxOutputTokens: 2048,
  httpOptions: { timeout: 45000, retryOptions: { attempts: 1 } },
  systemInstruction: CAPTION_SYSTEM_INSTRUCTION,
  responseMimeType: 'application/json',
  responseSchema: {
    type: value<Type>('OBJECT'),
    properties: {
      description: { type: value<Type>('STRING') },
      location: { type: value<Type>('STRING') },
      people_count: { type: value<Type>('INTEGER'), minimum: 0 },
    },
    required: ['description', 'people_count', 'location'],
  },
};

export const restorePhoto = async (image: string, options: RestorationOptions = {}): Promise<string> => {
  const client = await getClient();
  const { buildRestorationPrompt } = await loadRestorationBrief();
  const inlineData = await rotateImage(await getImageDetails(image), normalizeQuarterTurns(options.rotation));
  const monochrome = asksToKeepBw(options) && await looksMonochrome(inlineData);
  const response = await client.models.generateContent({
    model: GEMINI_MODELS.restoration,
    contents: { parts: [
      { inlineData },
      { text: buildRestorationPrompt({ ...options, monochrome }) },
    ] },
    config: RESTORATION_CONFIG,
  });
  for (const part of response.candidates?.[0]?.content?.parts ?? []) {
    if (!part.thought && part.inlineData?.data) {
      const mimeType = part.inlineData.mimeType || 'image/png';
      if (mimeType.startsWith('image/')) return `data:${mimeType};base64,${part.inlineData.data}`;
    }
  }
  throw new Error('Gemini returned no restored image. Try again or check model access and quota.');
};

type GeminiParts = ({ inlineData: { mimeType: string; data: string } } | { text: string })[];
const generateAnalysis = async (client: GoogleGenAI, parts: GeminiParts, config: GenerateContentConfig): Promise<string | undefined> => {
  const request = { contents: { parts }, config };
  try {
    return (await client.models.generateContent({ model: GEMINI_MODELS.analysis, ...request })).text;
  } catch (error) {
    const status = (error as { status?: number }).status;
    // A failed availability request produced no caption; retry once on the stable fallback.
    // Authentication, validation and quota failures remain visible to the caller.
    if (![404, 502, 503, 504].includes(status ?? 0)) throw error;
    return (await client.models.generateContent({ model: GEMINI_MODELS.analysisFallback, ...request })).text;
  }
};

/** Describes one document from its pages, in reading order. */
export const analyzeDocument = async (pages: string[], document: DocumentCaptionContext, language: Language): Promise<string> => {
  const client = await getClient();
  const parts: GeminiParts = [];
  for (const page of pages) {
    const { mimeType, data } = await prepareImage(await getImageDetails(page), { maxEdge: 2048, acceptedTypes: ['image/jpeg', 'image/png', 'image/webp'], providerName: 'Gemini' });
    parts.push({ inlineData: { mimeType, data } });
  }
  const caption = buildDocumentRequest(document, language);
  const text = await generateAnalysis(client, [...parts, { text: caption.userText }], {
    ...ANALYSIS_CONFIG, systemInstruction: DOCUMENT_SYSTEM_INSTRUCTION, httpOptions: { timeout: 120000, retryOptions: { attempts: 1 } },
  });
  return finishCaption('Gemini', text, caption, document.date, document.location, language).description;
};

export const analyzePhoto = async (
  image: string,
  faceTags: FaceTag[] = [],
  dateContext?: string,
  locationContext?: string,
  language: Language = 'en',
  descriptionPeople: PhotoDescriptionPerson[] = [],
  context: CaptionContext = {},
): Promise<PhotoAnalysis> => {
  const client = await getClient();
  const inlineData = await getImageDetails(image);
  const caption = buildCaptionRequest(faceTags, dateContext, locationContext, language, descriptionPeople, context);
  const text = await generateAnalysis(client, [{ inlineData }, { text: caption.userText }], ANALYSIS_CONFIG);
  return finishCaption('Gemini', text, caption, dateContext, locationContext, language);
};

export const getGeminiErrorMessage = (error: unknown, language: Language): string => {
  const status = (error as { status?: number } | null)?.status;
  if (!isGeminiConfigured()) return language === 'sk'
    ? 'Chýba Gemini API kľúč. Pridajte ho v Nastaveniach > Všeobecné; v cloudovom archíve potom funguje na všetkých zariadeniach.'
    : 'Gemini API key is missing. Add it in Settings > General; in the cloud archive it then works on all devices.';
  if (status === 429) return language === 'sk'
    ? 'Kvóta Gemini bola prekročená. Skontrolujte limity a fakturáciu projektu v Google AI Studio. Obnova fotografií môže vyžadovať platený API program.'
    : 'Gemini quota exceeded. Check this key\'s project limits and billing in Google AI Studio. Photo restoration may require a paid API tier.';
  if (status === 401 || status === 403) return language === 'sk'
    ? 'Gemini odmietlo prístup. Skontrolujte API kľúč a jeho obmedzenia v Google AI Studio.'
    : 'Gemini denied access. Check the API key and its restrictions in Google AI Studio.';
  if (status === 503 || status === 502 || status === 504) return language === 'sk'
    ? 'Gemini je dočasne nedostupné alebo preťažené. Skúste to neskôr.'
    : 'Gemini is temporarily unavailable or overloaded. Please try again later.';
  return language === 'sk'
    ? 'Spracovanie fotografie zlyhalo. Skúste to znova a skontrolujte prístup k modelu v Google AI Studio.'
    : 'Photo processing failed. Try again and check model access in Google AI Studio.';
};
