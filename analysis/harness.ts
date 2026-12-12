// Runs the app's own on-device analysis (the same workers, models and preprocessing as the browser jobs)
// inside the photo-analysis Cloud Function's headless browser, so server results match the app's exactly.
import { createFaceRecognizer, type RecognitionFace } from '../services/faceRecognition';
import { createSceneEmbedder } from '../services/sceneEmbedding';
import type { Photo, SceneDescriptor } from '../types';

export interface AnalysisRequest { source: string; faces: boolean; scene: boolean }
export interface AnalysisResult { faces?: RecognitionFace[]; descriptor?: SceneDescriptor }

declare global { interface Window { analyzePhoto?: (request: AnalysisRequest) => Promise<AnalysisResult> } }

window.analyzePhoto = async ({ source, faces, scene }) => {
  const signal = new AbortController().signal;
  const result: AnalysisResult = {};
  if (faces) {
    const recognizer = createFaceRecognizer();
    try { result.faces = await recognizer.recognize(source, { signal }); }
    finally { recognizer.dispose(); }
  }
  if (scene) {
    const embedder = createSceneEmbedder();
    // A fresh revision keeps the embedder's in-memory cache from answering for another photo.
    const photo = { id: 'server', originalUrl: source, originalRevision: crypto.randomUUID() } as Photo;
    try { result.descriptor = await embedder.describe(photo, signal); }
    finally { embedder.dispose(); }
  }
  return result;
};
