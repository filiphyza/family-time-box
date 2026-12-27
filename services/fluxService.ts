import type { FalClient } from '@fal-ai/client';
import { Language } from '../types';
import { FLUX_MODELS } from './fluxModels.mjs';
import { getImageDetails } from './captionPrompt';
import { getAiKey } from './aiKeys';
import { loadOnDemand } from '../utils/lazyLoad';
import { looksMonochrome, prepareImage, rotateImage } from './imagePrep';
import { asksToKeepBw, loadRestorationBrief, normalizeQuarterTurns, type RestorationOptions } from './restorationOptions';

const getApiKey = (): string => getAiKey('fal');
export const isFalConfigured = (): boolean => Boolean(getApiKey());

// The SDK is loaded with the first request; until then only its types are used.
const loadSdk = loadOnDemand(async () => { const { createFalClient } = await import('@fal-ai/client'); return createFalClient; });

const SUBMIT_PATIENCE = 15 * 60; // seconds; the upload of the scan shows no progress
const READ_PATIENCE = 60; // seconds without any data
const READ_ATTEMPTS = 5;
// How often a job may answer "not finished yet", one second apart. A count, not a time: a laptop that
// wakes up after hours asks again at once, and only a fresh answer can end the wait.
const STATUS_ANSWERS = 600;

const sleep = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
/** fal.ai may have done, and charged for, a job whose result we do not have. (Not `cause`: the SDK reads that to decide on a retry.) */
const unknownOutcome = (cause?: unknown) => Object.assign(new Error('fal.ai may have accepted and charged this restoration, but its result did not arrive.'), { unknownOutcome: true, reason: cause });

/**
 * fetch, body included, that gives up after so many seconds without data. The seconds are counted one by
 * one, so time asleep counts as one second at most.
 */
const fetchPatiently = async (seconds: number, input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const limit = new AbortController();
  let quiet = 0;
  const timer = setInterval(() => { if (++quiet >= seconds) limit.abort(); }, 1000);
  try {
    const response = await fetch(input, { ...init, signal: limit.signal });
    const body = response.body?.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) { quiet = 0; controller.enqueue(chunk); },
    }));
    return new Response(await new Response(body).blob(), { status: response.status, statusText: response.statusText, headers: response.headers });
  } finally { clearInterval(timer); }
};

/**
 * The network access of one restoration. Every submitted job is billed, and the SDK repeats a failed
 * submission on its own, also on a second host and whatever its `retry` setting says. So the limit is here,
 * below the SDK: only one request that is not a GET ever leaves. Its failure is thrown as an error that the
 * SDK does not take for a network problem.
 */
export const submitOnlyOnce = (): typeof fetch => {
  let submitted = false;
  return async (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method.toUpperCase() === 'GET') return fetchPatiently(READ_PATIENCE, input, init);
    if (submitted) throw unknownOutcome();
    submitted = true;
    let response: Response;
    try {
      response = await fetchPatiently(SUBMIT_PATIENCE, input, init);
      // Without its number an accepted job cannot be found again.
      if (response.ok && !(await response.clone().json()).request_id) throw new Error('No request_id');
    } catch (error) { throw unknownOutcome(error); }
    if (response.ok) return response;
    if (response.status === 408 || response.status >= 500) throw unknownOutcome(response.status);
    throw Object.assign(new Error(`fal.ai refused the restoration (${response.status}).`), { status: response.status });
  };
};

const createClient = async (): Promise<FalClient> => {
  const credentials = getApiKey();
  if (!credentials) throw new Error('Add your fal.ai API key in Settings > General.');
  return (await loadSdk())({ credentials, fetch: submitOnlyOnce() });
};

/**
 * Reads about an accepted job. That is free, and giving up loses a paid result: a failure is tried again.
 * `read` throws for an answer that cannot be used. `verdict`: the one status that is an answer about the photo.
 */
const readPatiently = async <T>(read: () => Promise<T>, verdict?: number): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try { return await read(); }
    catch (error) {
      const { status = 0 } = error as { status?: number };
      if (status && status === verdict) throw error;
      const refused = status >= 400 && status < 500 && ![404, 408, 422, 429].includes(status);
      if (refused || attempt === READ_ATTEMPTS) throw unknownOutcome(error);
      await sleep(1000 * 2 ** attempt);
    }
  }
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
  const response = await fetchPatiently(READ_PATIENCE, url);
  if (!response.ok) throw Object.assign(new Error('Could not download the restored photo.'), { status: response.status });
  const blob = await response.blob();
  if (!blob.size || /^(text\/|application\/(json|xml))/.test(blob.type)) throw new Error('The restored photo is not an image.');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return `data:${contentType || blob.type || 'image/jpeg'};base64,${btoa(binary)}`;
};

export const restorePhoto = async (image: string, options: RestorationOptions = {}): Promise<string> => {
  const fal = await createClient();
  const { buildRestorationPrompt } = await loadRestorationBrief();
  const scan = await rotateImage(await getImageDetails(image), normalizeQuarterTurns(options.rotation));
  const monochrome = asksToKeepBw(options) && await looksMonochrome(scan);
  const photo = await prepareImage(scan, {
    maxEdge: 2048, acceptedTypes: ['image/jpeg', 'image/png', 'image/webp'], providerName: 'FLUX Kontext',
  });
  const { request_id: requestId } = await fal.queue.submit(FLUX_MODELS.restoration, {
    input: {
      prompt: buildRestorationPrompt({ ...options, monochrome }),
      image_url: `data:${photo.mimeType};base64,${photo.data}`,
      ...(photo.width && photo.height ? { aspect_ratio: closestAspectRatio(photo.width, photo.height) } : {}),
      output_format: 'jpeg',
      num_images: 1,
      // Return the image inline: nothing is kept in fal's request history.
      sync_mode: true,
    },
  });
  // From here on the job exists: whatever fails, it is asked for again and never submitted again.
  const job = { requestId };
  const isFinished = async () => (await fal.queue.status(FLUX_MODELS.restoration, job)).status === 'COMPLETED';
  for (let answers = 1; !await readPatiently(isFinished); answers++) {
    if (answers === STATUS_ANSWERS) throw unknownOutcome();
    await sleep(1000);
  }
  const restored = await readPatiently(async () => {
    const output = (await fal.queue.result(FLUX_MODELS.restoration, job)).data;
    if (output?.has_nsfw_concepts?.[0]) return null;
    const file = output?.images?.[0];
    if (!/^(data:image\/|https:)/.test(file?.url ?? '')) throw new Error('FLUX Kontext returned no restored image.');
    return file;
  }, 422);
  if (!restored) throw Object.assign(new Error('FLUX Kontext blocked this photo with its safety filter.'), { blocked: true });
  return readPatiently(() => toDataUrl(restored.url, restored.content_type));
};

export const getFluxErrorMessage = (error: unknown, language: Language): string => {
  if ((error as { unknownOutcome?: boolean } | null)?.unknownOutcome) return language === 'sk'
    ? 'fal.ai nevrátilo výsledok. Obnova však mohla byť prijatá a účtovaná. Skôr než to skúsite znova, skontrolujte spotrebu (Usage) na fal.ai.'
    : 'fal.ai did not return a result. The restoration may still have been accepted and charged. Check your usage on fal.ai before trying again.';
  if (!isFalConfigured()) return language === 'sk'
    ? 'Chýba fal.ai API kľúč. Pridajte ho v Nastaveniach > Všeobecné.'
    : 'fal.ai API key is missing. Add it in Settings > General.';
  if ((error as { blocked?: boolean } | null)?.blocked) return language === 'sk'
    ? 'Bezpečnostný filter FLUX Kontext túto fotografiu zablokoval. Skúste Gemini.'
    : 'FLUX Kontext\'s safety filter blocked this photo. Try Gemini instead.';
  const status = (error as { status?: number } | null)?.status;
  if (status === 401 || status === 403) return language === 'sk'
    ? 'fal.ai odmietlo prístup. Skontrolujte API kľúč na fal.ai.'
    : 'fal.ai denied access. Check the API key on fal.ai.';
  if (status === 402) return language === 'sk'
    ? 'Na účte fal.ai chýba kredit. Doplňte ho na fal.ai v časti Billing.'
    : 'Your fal.ai account is out of credit. Top up under Billing on fal.ai.';
  if (status === 429) return language === 'sk'
    ? 'Limit fal.ai bol prekročený. Skúste to o chvíľu.'
    : 'fal.ai rate limit reached. Try again shortly.';
  if (status === 422) return language === 'sk'
    ? 'FLUX Kontext túto fotografiu neprijal. Skúste inú alebo Gemini.'
    : 'FLUX Kontext did not accept this photo. Try another one, or Gemini.';
  if (status && status >= 500) return language === 'sk'
    ? 'fal.ai je dočasne nedostupné. Skúste to neskôr.'
    : 'fal.ai is temporarily unavailable. Please try again later.';
  return language === 'sk'
    ? 'Obnova fotografie zlyhala. Skúste to znova.'
    : 'Photo restoration failed. Please try again.';
};
