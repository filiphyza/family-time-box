import { isBrokenOff } from './brokenScan';
import { loadOnDemand } from './lazyLoad';
import { convertedTiffName, decodeFirstTiffPage, decodeTiffPages, ORIENTATION_TRANSFORMS, UNSUPPORTED_TIFF, uploadKind, type DecodedTiff } from './imageUploadCore';

export interface PreparedUpload {
  dataUrl: string;
  fileName: string;
  dateOfPhoto?: string;
  /** The scan breaks off. Only known for a TIFF: other files are looked at in the background. */
  brokenOff?: boolean;
}

const readDataUrl = (file: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => typeof reader.result === 'string'
    ? resolve(reader.result)
    : reject(new Error('Could not read the image.'));
  reader.onerror = () => reject(new Error('Could not read the image.'));
  reader.onabort = () => reject(new Error('Image reading was cancelled.'));
  reader.readAsDataURL(file);
});

const tiffPageToJpeg = ({ width, height, rgba, orientation }: DecodedTiff): string => {
  const source = document.createElement('canvas');
  source.width = width;
  source.height = height;
  const sourceContext = source.getContext('2d');
  if (!sourceContext) throw new Error('Image conversion is not supported in this browser.');
  sourceContext.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);

  const canvas = document.createElement('canvas');
  canvas.width = orientation >= 5 ? height : width;
  canvas.height = orientation >= 5 ? width : height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Image conversion is not supported in this browser.');
  // JPEG has no alpha channel: transparent scan margins should be white.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.setTransform(...ORIENTATION_TRANSFORMS(width, height)[orientation]);
  context.drawImage(source, 0, 0);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
  // Release large scan buffers between sequential uploads.
  source.width = source.height = canvas.width = canvas.height = 0;
  if (!dataUrl.startsWith('data:image/jpeg;base64,')) throw new Error('Could not convert the TIFF to JPEG.');
  return dataUrl;
};

// Only for TIFF uploads; ordinary image uploads stay lightweight.
const loadTiffDecoder = loadOnDemand(() => import('utif2'));

export const prepareImageUpload = async (file: File, onProgress?: (phase: 'reading' | 'converting') => void): Promise<PreparedUpload> => {
  onProgress?.('reading');
  const signature = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const kind = uploadKind(signature, file.name, file.type);
  if (kind === 'image') return { dataUrl: await readDataUrl(file), fileName: file.name };
  if (kind === 'unsupportedTiff' || file.size < 8) throw new Error(UNSUPPORTED_TIFF);

  const UTIF = await loadTiffDecoder();
  const buffer = await file.arrayBuffer();
  onProgress?.('converting');
  // Give React and the browser a chance to paint before synchronous TIFF decoding.
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  const page = decodeFirstTiffPage(UTIF, buffer);
  return { dataUrl: tiffPageToJpeg(page), fileName: convertedTiffName(file.name), dateOfPhoto: page.dateOfPhoto, brokenOff: isBrokenOff(page) };
};

/** Every page in a file added to a document: a TIFF may hold several, any other image is one page. */
export async function* prepareDocumentPages(file: File, onProgress?: (phase: 'reading' | 'converting') => void): AsyncGenerator<PreparedUpload> {
  onProgress?.('reading');
  const signature = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (uploadKind(signature, file.name, file.type) !== 'tiff') { yield await prepareImageUpload(file, onProgress); return; }
  const UTIF = await loadTiffDecoder();
  const buffer = await file.arrayBuffer();
  onProgress?.('converting');
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  for (const page of decodeTiffPages(UTIF, buffer)) {
    yield { dataUrl: tiffPageToJpeg(page), fileName: convertedTiffName(file.name), dateOfPhoto: page.dateOfPhoto };
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
}
