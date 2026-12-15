import { createFalClient, ApiError, ValidationError, type FalClient } from '@fal-ai/client';
import { Language } from '../types';
import { FLUX_MODELS } from './fluxModels.mjs';
import { getImageDetails } from './captionPrompt';
import { prepareImage, rotateImage } from './imagePrep';
import { buildRestorationPrompt, normalizeQuarterTurns, type RestorationOptions } from './restorationPrompt';

// Like the Gemini and Claude keys: the hosted site has no built-in key (anything in the bundle is
// public), so each person can paste their own fal.ai key in Settings; it stays in this browser only.
export const PERSONAL_FAL_KEY = 'ancestry-lens-fal-key';
const builtInApiKey = (): string => (import.meta.env.VITE_FAL_KEY || '').trim();
export const hasBuiltInFalKey = (): boolean => Boolean(builtInApiKey());
export const getPersonalFalKey = (): string => {
  try { return (localStorage.getItem(PERSONAL_FAL_KEY) || '').trim(); } catch { return ''; }
};
export const setPersonalFalKey = (key: string): void => {
  const value = key.trim();
  if (value) localStorage.setItem(PERSONAL_FAL_KEY, value);
  else localStorage.removeItem(PERSONAL_FAL_KEY);
};
const getApiKey = (): string => builtInApiKey() || getPersonalFalKey();
export const isFalConfigured = (): boolean => Boolean(getApiKey());

let client: FalClient | undefined;
let clientKey = '';
const getClient = (): FalClient => {
  const credentials = getApiKey();
  if (!credentials) throw new Error('Add your fal.ai API key in Settings > General (or set FAL_KEY in .env.local).');
  if (!client || clientKey !== credentials) {
    // No automatic retries: a repeated request could bill a second generation.
    client = createFalClient({ credentials, retry: { maxRetries: 0 } });
    clientKey = credentials;
  }
  return client;
};

// Kontext only offers fixed aspect ratios; pick the closest so the scan's framing changes least.
const ASPECT_RATIOS = ['21:9', '16:9', '4:3', '3:2', '1:1', '2:3', '3:4', '9:16', '9:21'] as const;
type AspectRatio = typeof ASPECT_RATIOS[number];
export const closestAspectRatio = (width: number, height: number): AspectRatio => {
  const target = Math.log(width / height);
  let best: AspectRatio = '1:1';
  let bestDistance = Infinity;
  for (const ratio of ASPECT_RATIOS) {
    const [w, h] = ratio.split(':').map(Number);
    const distance = Math.abs(Math.log(w / h) - target);
    if (distance < bestDistance) { best = ratio; bestDistance = distance; }
  }
  return best;
};

const toDataUrl = async (url: string, contentType?: string): Promise<string> => {
  if (url.startsWith('data:')) return url;
  const response = await fetch(url);
  if (!response.ok) throw new Error('Could not download the restored photo.');
  const blob = await response.blob();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return `data:${contentType || blob.type || 'image/jpeg'};base64,${btoa(binary)}`;
};

export const restorePhoto = async (image: string, options: RestorationOptions = {}): Promise<string> => {
  const fal = getClient();
  const scan = await rotateImage(await getImageDetails(image), normalizeQuarterTurns(options.rotation));
  const photo = await prepareImage(scan, {
    maxEdge: 2048, acceptedTypes: ['image/jpeg', 'image/png', 'image/webp'], providerName: 'FLUX Kontext',
  });
  const result = await fal.subscribe(FLUX_MODELS.restoration, {
    input: {
      prompt: buildRestorationPrompt(options.notes),
      image_url: `data:${photo.mimeType};base64,${photo.data}`,
      ...(photo.width && photo.height ? { aspect_ratio: closestAspectRatio(photo.width, photo.height) } : {}),
      output_format: 'jpeg',
      num_images: 1,
      // Return the image inline: nothing is kept in fal's request history.
      sync_mode: true,
    },
  });
  const output = result.data;
  if (output.has_nsfw_concepts?.[0]) {
    throw Object.assign(new Error('FLUX Kontext blocked this photo with its safety filter.'), { blocked: true });
  }
  const restored = output.images?.[0];
  if (!restored?.url) throw new Error('FLUX Kontext returned no restored image. Please try again.');
  return toDataUrl(restored.url, restored.content_type);
};

export const getFluxErrorMessage = (error: unknown, language: Language): string => {
  if (!isFalConfigured()) return language === 'sk'
    ? 'Chýba fal.ai API kľúč. Pridajte ho v Nastaveniach > Všeobecné.'
    : 'fal.ai API key is missing. Add it in Settings > General.';
  if ((error as { blocked?: boolean } | null)?.blocked) return language === 'sk'
    ? 'Bezpečnostný filter FLUX Kontext túto fotografiu zablokoval. Skúste Gemini.'
    : 'FLUX Kontext\'s safety filter blocked this photo. Try Gemini instead.';
  const status = error instanceof ApiError ? error.status : (error as { status?: number } | null)?.status;
  if (status === 401 || status === 403) return language === 'sk'
    ? 'fal.ai odmietlo prístup. Skontrolujte API kľúč na fal.ai.'
    : 'fal.ai denied access. Check the API key on fal.ai.';
  if (status === 402) return language === 'sk'
    ? 'Na účte fal.ai chýba kredit. Doplňte ho na fal.ai v časti Billing.'
    : 'Your fal.ai account is out of credit. Top up under Billing on fal.ai.';
  if (status === 429) return language === 'sk'
    ? 'Limit fal.ai bol prekročený. Skúste to o chvíľu.'
    : 'fal.ai rate limit reached. Try again shortly.';
  if (error instanceof ValidationError || status === 422) return language === 'sk'
    ? 'FLUX Kontext túto fotografiu neprijal. Skúste inú alebo Gemini.'
    : 'FLUX Kontext did not accept this photo. Try another one, or Gemini.';
  if (status && status >= 500) return language === 'sk'
    ? 'fal.ai je dočasne nedostupné. Skúste to neskôr.'
    : 'fal.ai is temporarily unavailable. Please try again later.';
  return language === 'sk'
    ? 'Obnova fotografie zlyhala. Skúste to znova.'
    : 'Photo restoration failed. Please try again.';
};
