import { GoogleGenAI, Type, ThinkingLevel, MediaResolution, Modality, type GenerateContentConfig } from '@google/genai';
import { FaceTag, Language, PhotoDescriptionPerson } from '../types';
import { GEMINI_MODELS } from './geminiModels.mjs';
import { CAPTION_SYSTEM_INSTRUCTION, buildCaptionRequest, finishCaption, getImageDetails, type PhotoAnalysis } from './captionPrompt';

export type { PhotoAnalysis } from './captionPrompt';

// The hosted site has no built-in key (anything in the bundle is public), so each person can
// paste their own Google AI Studio key in Settings; it stays in this browser only.
export const PERSONAL_GEMINI_KEY = 'ancestry-lens-gemini-key';
const builtInApiKey = (): string => (import.meta.env.VITE_GEMINI_API_KEY || '').trim();
export const hasBuiltInGeminiKey = (): boolean => Boolean(builtInApiKey());
export const getPersonalGeminiKey = (): string => {
  try { return (localStorage.getItem(PERSONAL_GEMINI_KEY) || '').trim(); } catch { return ''; }
};
export const setPersonalGeminiKey = (key: string): void => {
  const value = key.trim();
  if (value) localStorage.setItem(PERSONAL_GEMINI_KEY, value);
  else localStorage.removeItem(PERSONAL_GEMINI_KEY);
};
const getApiKey = (): string => builtInApiKey() || getPersonalGeminiKey();
export const isGeminiConfigured = (): boolean => Boolean(getApiKey());

let ai: GoogleGenAI | undefined;
let aiKey = '';
const getClient = (): GoogleGenAI => {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error('Add your Gemini API key in Settings > General (or set GEMINI_API_KEY in .env.local).');
  if (!ai || aiKey !== apiKey) { ai = new GoogleGenAI({ apiKey }); aiKey = apiKey; }
  return ai;
};

export const RESTORATION_CONFIG: GenerateContentConfig = {
  responseModalities: [Modality.IMAGE],
  imageConfig: { imageSize: '2K' },
  // Do not force a stock aspect ratio onto a historical scan.
  thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
  maxOutputTokens: 16384,
  // Avoid silently repeating a billed image generation after a timeout.
  httpOptions: { timeout: 120000, retryOptions: { attempts: 1 } },
};

export const ANALYSIS_CONFIG: GenerateContentConfig = {
  thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
  mediaResolution: MediaResolution.MEDIA_RESOLUTION_HIGH,
  maxOutputTokens: 2048,
  httpOptions: { timeout: 45000, retryOptions: { attempts: 1 } },
  systemInstruction: CAPTION_SYSTEM_INSTRUCTION,
  responseMimeType: 'application/json',
  responseSchema: {
    type: Type.OBJECT,
    properties: {
      description: { type: Type.STRING },
      location: { type: Type.STRING },
      people_count: { type: Type.INTEGER, minimum: 0 },
    },
    required: ['description', 'people_count', 'location'],
  },
};

export const restorePhoto = async (image: string): Promise<string> => {
  const client = getClient();
  const inlineData = await getImageDetails(image);
  const response = await client.models.generateContent({
    model: GEMINI_MODELS.restoration,
    contents: { parts: [
      { inlineData },
      { text: `Conservatively restore and, if monochrome, naturally colorize this original family photograph.
Remove scratches, dust, tears, scanning marks and fading. Correct exposure and color casts gently; preserve the original photographic texture and natural skin detail.
Preserve every person's identity, facial geometry, age, expression and pose. Preserve clothing, objects, visible text, background, framing, orientation and the original aspect ratio.
Do not beautify, de-age, modernize, add or remove people or objects, crop, recompose, or invent fine detail in damaged or unclear areas. Prefer faithful imperfect detail over fabricated detail.
Use restrained, plausible colors throughout monochrome scenes; retain existing colors in color photographs. Avoid oversaturation, halos, plastic skin and excessive sharpening.
Return one restored image only.` },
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

export const analyzePhoto = async (
  image: string,
  faceTags: FaceTag[] = [],
  dateContext?: string,
  locationContext?: string,
  language: Language = 'en',
  descriptionPeople: PhotoDescriptionPerson[] = [],
): Promise<PhotoAnalysis> => {
  const client = getClient();
  const inlineData = await getImageDetails(image);
  const caption = buildCaptionRequest(faceTags, dateContext, locationContext, language, descriptionPeople);
  const request = {
    contents: { parts: [{ inlineData }, { text: caption.userText }] },
    config: ANALYSIS_CONFIG,
  };
  let response;
  try {
    response = await client.models.generateContent({ model: GEMINI_MODELS.analysis, ...request });
  } catch (error) {
    const status = (error as { status?: number }).status;
    // A failed availability request produced no caption; retry once on the stable fallback.
    // Authentication, validation and quota failures remain visible to the caller.
    if (![404, 502, 503, 504].includes(status ?? 0)) throw error;
    response = await client.models.generateContent({ model: GEMINI_MODELS.analysisFallback, ...request });
  }
  return finishCaption('Gemini', response.text, caption, dateContext, locationContext, language);
};

export const getGeminiErrorMessage = (error: unknown, language: Language): string => {
  const status = (error as { status?: number } | null)?.status;
  if (!isGeminiConfigured()) return language === 'sk'
    ? 'Chýba Gemini API kľúč. Nastavte GEMINI_API_KEY v .env.local a obnovte aplikáciu.'
    : 'Gemini API key is missing. Set GEMINI_API_KEY in .env.local and reload the app.';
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
