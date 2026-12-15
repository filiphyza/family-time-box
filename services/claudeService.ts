import Anthropic from '@anthropic-ai/sdk';
import { FaceTag, Language, PhotoDescriptionPerson } from '../types';
import { CLAUDE_MODELS } from './claudeModels.mjs';
import { CAPTION_SYSTEM_INSTRUCTION, buildCaptionRequest, finishCaption, getImageDetails, type PhotoAnalysis } from './captionPrompt';

// Like Gemini: the hosted site has no built-in key (anything in the bundle is public), so each
// person can paste their own Claude Console key in Settings; it stays in this browser only.
export const PERSONAL_CLAUDE_KEY = 'ancestry-lens-claude-key';
const builtInApiKey = (): string => (import.meta.env.VITE_ANTHROPIC_API_KEY || '').trim();
export const hasBuiltInClaudeKey = (): boolean => Boolean(builtInApiKey());
export const getPersonalClaudeKey = (): string => {
  try { return (localStorage.getItem(PERSONAL_CLAUDE_KEY) || '').trim(); } catch { return ''; }
};
export const setPersonalClaudeKey = (key: string): void => {
  const value = key.trim();
  if (value) localStorage.setItem(PERSONAL_CLAUDE_KEY, value);
  else localStorage.removeItem(PERSONAL_CLAUDE_KEY);
};
const getApiKey = (): string => builtInApiKey() || getPersonalClaudeKey();
export const isClaudeConfigured = (): boolean => Boolean(getApiKey());

let client: Anthropic | undefined;
let clientKey = '';
const getClient = (): Anthropic => {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error('Add your Claude API key in Settings > General (or set ANTHROPIC_API_KEY in .env.local).');
  if (!client || clientKey !== apiKey) {
    // The key belongs to the person using this browser (same model as the Gemini key), so a
    // direct browser call exposes it to nobody else.
    client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, timeout: 60_000, maxRetries: 1 });
    clientKey = apiKey;
  }
  return client;
};

const CAPTION_SCHEMA = {
  type: 'object',
  properties: {
    description: { type: 'string' },
    location: { type: 'string' },
    people_count: { type: 'integer' },
  },
  required: ['description', 'location', 'people_count'],
  additionalProperties: false,
} as const;

type ClaudeImageType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
const CLAUDE_IMAGE_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
// Larger scans add cost without helping a caption; the API also caps base64 images at 5 MB.
const MAX_EDGE = 1568;

const fitImageForClaude = async (image: { mimeType: string; data: string }): Promise<{ mimeType: ClaudeImageType; data: string }> => {
  const supported = CLAUDE_IMAGE_TYPES.includes(image.mimeType);
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    if (!supported) throw new Error('Claude accepts JPEG, PNG, GIF or WebP photos only.');
    return image as { mimeType: ClaudeImageType; data: string };
  }
  const bytes = Uint8Array.from(atob(image.data), char => char.charCodeAt(0));
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(new Blob([bytes], { type: image.mimeType })); }
  catch {
    if (!supported) throw new Error('Claude accepts JPEG, PNG, GIF or WebP photos only.');
    return image as { mimeType: ClaudeImageType; data: string };
  }
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    if (supported && scale === 1) return image as { mimeType: ClaudeImageType; data: string };
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    return { mimeType: 'image/jpeg', data: dataUrl.slice(dataUrl.indexOf(',') + 1) };
  } finally {
    bitmap.close();
  }
};

export const analyzePhoto = async (
  image: string,
  faceTags: FaceTag[] = [],
  dateContext?: string,
  locationContext?: string,
  language: Language = 'en',
  descriptionPeople: PhotoDescriptionPerson[] = [],
): Promise<PhotoAnalysis> => {
  const anthropic = getClient();
  const photo = await fitImageForClaude(await getImageDetails(image));
  const caption = buildCaptionRequest(faceTags, dateContext, locationContext, language, descriptionPeople);
  const response = await anthropic.beta.messages.create({
    model: CLAUDE_MODELS.analysis,
    max_tokens: 8000,
    // A safety-classifier decline is re-run on a suitable fallback model inside the same call.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    // Captions are a simple task: low effort keeps them fast and cheap.
    output_config: { effort: 'low', format: { type: 'json_schema', schema: CAPTION_SCHEMA } },
    system: CAPTION_SYSTEM_INSTRUCTION,
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: photo.mimeType, data: photo.data } },
        { type: 'text', text: caption.userText },
      ],
    }],
  });
  if (response.stop_reason === 'refusal') {
    throw Object.assign(new Error('Claude declined to describe this photo.'), { refusal: true });
  }
  if (response.stop_reason === 'max_tokens') throw new Error('Claude returned incomplete analysis. Please try again.');
  const text = response.content.find(block => block.type === 'text');
  return finishCaption('Claude', text?.type === 'text' ? text.text : undefined, caption, dateContext, locationContext, language);
};

export const getClaudeErrorMessage = (error: unknown, language: Language): string => {
  if (!isClaudeConfigured()) return language === 'sk'
    ? 'Chýba Claude API kľúč. Pridajte ho v Nastaveniach > Všeobecné.'
    : 'Claude API key is missing. Add it in Settings > General.';
  if ((error as { refusal?: boolean } | null)?.refusal) return language === 'sk'
    ? 'Claude odmietol popísať túto fotografiu. Skúste Gemini alebo popis napíšte ručne.'
    : 'Claude declined to describe this photo. Try Gemini, or write the caption by hand.';
  if (error instanceof Anthropic.RateLimitError) return language === 'sk'
    ? 'Limit Claude API bol prekročený. Skúste to o chvíľu alebo skontrolujte limity v Claude Console.'
    : 'Claude rate limit reached. Try again shortly, or check your limits in the Claude Console.';
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return language === 'sk'
    ? 'Claude odmietol prístup. Skontrolujte API kľúč v Claude Console.'
    : 'Claude denied access. Check the API key in the Claude Console.';
  if (error instanceof Anthropic.APIError && (error.status === 529 || (error.status ?? 0) >= 500)) return language === 'sk'
    ? 'Claude je dočasne nedostupný alebo preťažený. Skúste to neskôr.'
    : 'Claude is temporarily unavailable or overloaded. Please try again later.';
  if (error instanceof Anthropic.BadRequestError && /credit balance/i.test(error.message)) return language === 'sk'
    ? 'Na účte Claude Console chýba kredit. Doplňte ho v Plans & Billing.'
    : 'Your Claude Console account is out of credit. Top up under Plans & Billing.';
  return language === 'sk'
    ? 'Spracovanie fotografie zlyhalo. Skúste to znova.'
    : 'Photo processing failed. Please try again.';
};
