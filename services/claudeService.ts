import type Anthropic from '@anthropic-ai/sdk';
import { FaceTag, Language, PhotoDescriptionPerson } from '../types';
import { CLAUDE_MODELS } from './claudeModels.mjs';
import { prepareImage } from './imagePrep';
import { CAPTION_SYSTEM_INSTRUCTION, DOCUMENT_SYSTEM_INSTRUCTION, buildCaptionRequest, buildDocumentRequest, finishCaption, getImageDetails, type CaptionContext, type DocumentCaptionContext, type PhotoAnalysis } from './captionPrompt';
import { getAiKey } from './aiKeys';
import { loadOnDemand } from '../utils/lazyLoad';

const getApiKey = (): string => getAiKey('claude');
export const isClaudeConfigured = (): boolean => Boolean(getApiKey());

// The SDK is loaded with the first request; until then only its types are used.
const loadSdk = loadOnDemand(async () => { const { default: Anthropic } = await import('@anthropic-ai/sdk'); return Anthropic; });
let client: Anthropic | undefined;
let clientKey = '';
const getClient = async (): Promise<Anthropic> => {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error('Add your Claude API key in Settings > General.');
  const Client = await loadSdk();
  if (!client || clientKey !== apiKey) {
    // The key belongs to the archive's own people (same model as the Gemini key), so a direct
    // browser call exposes it to nobody else.
    client = new Client({ apiKey, dangerouslyAllowBrowser: true, timeout: 60_000, maxRetries: 1 });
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

export const analyzePhoto = async (
  image: string,
  faceTags: FaceTag[] = [],
  dateContext?: string,
  locationContext?: string,
  language: Language = 'en',
  descriptionPeople: PhotoDescriptionPerson[] = [],
  context: CaptionContext = {},
): Promise<PhotoAnalysis> => {
  const caption = buildCaptionRequest(faceTags, dateContext, locationContext, language, descriptionPeople, context);
  const text = await requestAnalysis([image], CAPTION_SYSTEM_INSTRUCTION, caption.userText);
  return finishCaption('Claude', text, caption, dateContext, locationContext, language);
};

/** Describes one document from its pages, in reading order. */
export const analyzeDocument = async (pages: string[], document: DocumentCaptionContext, language: Language): Promise<string> => {
  const caption = buildDocumentRequest(document, language);
  const text = await requestAnalysis(pages, DOCUMENT_SYSTEM_INSTRUCTION, caption.userText, 120_000);
  return finishCaption('Claude', text, caption, document.date, document.location, language).description;
};

const requestAnalysis = async (sources: string[], system: string, userText: string, timeout?: number): Promise<string | undefined> => {
  const anthropic = await getClient();
  const images = [];
  for (const source of sources) images.push(await prepareImage(await getImageDetails(source), { maxEdge: MAX_EDGE, acceptedTypes: CLAUDE_IMAGE_TYPES, providerName: 'Claude' }));
  const response = await anthropic.beta.messages.create({
    model: CLAUDE_MODELS.analysis,
    max_tokens: 8000,
    // A safety-classifier decline is re-run on a suitable fallback model inside the same call.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    // Captions are a simple task: low effort keeps them fast and cheap.
    output_config: { effort: 'low', format: { type: 'json_schema', schema: CAPTION_SCHEMA } },
    system,
    messages: [{
      role: 'user',
      content: [
        ...images.map(image => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: image.mimeType as ClaudeImageType, data: image.data } })),
        { type: 'text', text: userText },
      ],
    }],
  }, timeout ? { timeout } : undefined);
  if (response.stop_reason === 'refusal') {
    throw Object.assign(new Error('Claude declined to describe this photo.'), { refusal: true });
  }
  if (response.stop_reason === 'max_tokens') throw new Error('Claude returned incomplete analysis. Please try again.');
  const text = response.content.find(block => block.type === 'text');
  return text?.type === 'text' ? text.text : undefined;
};

export const getClaudeErrorMessage = (error: unknown, language: Language): string => {
  if (!isClaudeConfigured()) return language === 'sk'
    ? 'Chýba Claude API kľúč. Pridajte ho v Nastaveniach > Všeobecné.'
    : 'Claude API key is missing. Add it in Settings > General.';
  if ((error as { refusal?: boolean } | null)?.refusal) return language === 'sk'
    ? 'Claude odmietol popísať túto fotografiu. Skúste Gemini alebo popis napíšte ručne.'
    : 'Claude declined to describe this photo. Try Gemini, or write the caption by hand.';
  // The SDK's errors carry the HTTP status.
  const { status, message = '' } = (error || {}) as { status?: number; message?: string };
  if (status === 429) return language === 'sk'
    ? 'Limit Claude API bol prekročený. Skúste to o chvíľu alebo skontrolujte limity v Claude Console.'
    : 'Claude rate limit reached. Try again shortly, or check your limits in the Claude Console.';
  if (status === 401 || status === 403) return language === 'sk'
    ? 'Claude odmietol prístup. Skontrolujte API kľúč v Claude Console.'
    : 'Claude denied access. Check the API key in the Claude Console.';
  if (status && status >= 500) return language === 'sk'
    ? 'Claude je dočasne nedostupný alebo preťažený. Skúste to neskôr.'
    : 'Claude is temporarily unavailable or overloaded. Please try again later.';
  if (status === 400 && /credit balance/i.test(message)) return language === 'sk'
    ? 'Na účte Claude Console chýba kredit. Doplňte ho v Plans & Billing.'
    : 'Your Claude Console account is out of credit. Top up under Plans & Billing.';
  return language === 'sk'
    ? 'Spracovanie fotografie zlyhalo. Skúste to znova.'
    : 'Photo processing failed. Please try again.';
};
