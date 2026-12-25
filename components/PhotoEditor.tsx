import React, { useState, useRef, useEffect, useId, useMemo, MouseEvent } from 'react';
import { Photo, FaceTag, Language, FamilyTreePerson } from '../types';
import { translations } from '../utils/translations';
import { collectArchiveLocations } from '../utils/locations';
import { X, Wand2, ArrowLeftRight, ChevronDown, Download, Sparkles, RotateCcw, MousePointer2, Loader2, MapPin, Trash2, Upload, ScanFace, EyeOff } from 'lucide-react';
import * as AiService from '../services/aiProvider';
import { aiTarget, runAiRequest, useAiRequests } from '../services/aiRequests';
import { AppPartError } from '../utils/lazyLoad';
import { trackWork } from '../utils/unsavedWork';
import { PersonPicker } from './PersonPicker';
import { PhotoNavigation, type PhotoNavigationProps } from './PhotoNavigation';
import { PhotoDateField } from './PhotoDateField';
import { PhotoMetadataSuggestions } from './PhotoMetadataSuggestions';
import { JobsButton, type PhotoSimilarityJob } from './JobsPopup';
import { personNameKey } from '../utils/people';
import { UnconfirmedBadge, UnconfirmedCheckbox } from './Unconfirmed';
import { isUnconfirmedPerson, setUnconfirmedPerson, addPhotoPerson, captionContext, choiceKey, idKey, knownPerson, nameKey, removePhotoPerson, resolveFaceTag, resolvePhotoPeople, type PeopleDirectory, type PersonChoice, type PhotoPerson } from '../utils/personDirectory';
import { detectFaces, hasFaceTag, type DetectedFace } from '../services/faceDetection';
import { prepareImageUpload } from '../utils/imageUpload';
import type { PhotoAnalysis } from '../services/captionPrompt';
import type { useBackgroundFaceRecognition } from '../hooks/useBackgroundFaceRecognition';
import { buildFaceReferences, suggestFace, validFaceIndex } from '../utils/faceMatching';
import { SFACE_MODEL_ID } from '../services/faceRecognition';
import { RestoreInstructions } from './RestoreInstructions';
import { AiSuggestionBadge, isAiMetadata, isAiPerson, hasAiSuggestions } from './AiSuggestionBadge';
import { aiSuggestionTranslations } from '../utils/aiSuggestionTranslations';
import { ReviewPanel } from './ReviewPanel';
import { reviewScope } from './ReviewButton';
import { reviewItems, reviewType, type ReviewItem, type ReviewType } from '../utils/photoReview';
import { useEscapeKey } from '../hooks/useOverlay';
import { useUnsavedInput } from '../hooks/useUnsavedInput';

export type PhotoAiResult = { restoredUrl: string } | Pick<PhotoAnalysis, 'description' | 'location'>;

interface PhotoEditorProps {
  photo: Photo;
  language: Language;
  onClose: () => void;
  onView: () => void;
  navigation: PhotoNavigationProps;
  getCurrentPhoto: (id: string) => Photo | undefined;
  directory: PeopleDirectory;
  archivePhotos: Photo[];
  familyPeople: FamilyTreePerson[];
  recognition: ReturnType<typeof useBackgroundFaceRecognition>;
  onShowJobs: () => void;
  jobsOpen: boolean;
  onSimilarityJobChange: (job: PhotoSimilarityJob | null) => void;
  saveError?: string | null;
  onUpdate: (updatedPhoto: Photo) => void;
  /** Saves a result into the photo it was ordered for, also when that is not open any more. */
  onAiResult: (archive: string, source: Photo, result: PhotoAiResult) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onReplaceOriginal: (id: string, originalUrl: string) => Promise<void>;
  showFaceTags: boolean;
  onShowFaceTagsChange: (show: boolean) => void;
  reviewOthersLeft?: number; // Review mode: photos still waiting besides this one; undefined outside it.
  reviewTypes: readonly ReviewType[]; // Review mode: the kinds of details it goes through.
}

export const EditorSection: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) =>
  <section className="space-y-4 border-t border-hairline pt-5"><h3 className="font-display text-lg italic text-ink">{title}</h3>{children}</section>;

/** Why the last request failed, with a result that was paid for but not saved. */
export const AiFailure: React.FC<{ target: string; language: Language }> = ({ target, language }) => {
  const failure = useAiRequests().failure(target);
  const t = translations[language];
  if (!failure) return null;
  return <div role="alert" className="space-y-2 border border-oxblood bg-paper p-3 text-sm text-oxblood">
    <p>{failure.message[language]}</p>
    {failure.text && <p className="whitespace-pre-line text-ink">{failure.text}</p>}
    {failure.image && <img src={failure.image} alt={t.aiResultImage} className="max-h-60 max-w-full" />}
    <div className="flex flex-wrap gap-4 font-semibold underline">
      {failure.retry && <button type="button" onClick={failure.retry}>{t.aiResultSave}</button>}
      {failure.image && <a href={failure.image} download="family-time-box-restored.png">{t.download}</a>}
    </div>
  </div>;
};

// Someone working through suggestions keeps the panel open from photo to photo.
const AI_PANEL_KEY = 'ancestry-lens-ai-panel';

export const PhotoEditor: React.FC<PhotoEditorProps> = ({ photo, language, onClose, onUpdate, onAiResult, onDelete, onReplaceOriginal, directory, saveError, navigation, onView, getCurrentPhoto, archivePhotos, familyPeople, recognition, onShowJobs, jobsOpen, onSimilarityJobChange, showFaceTags, onShowFaceTagsChange, reviewOthersLeft, reviewTypes }) => {
  const { isRunning } = useAiRequests();
  const describeTarget = aiTarget('describe', photo.id), restoreTarget = aiTarget('restore', photo.id);
  const isAnalyzing = isRunning(describeTarget), isRestoring = isRunning(restoreTarget);
  const [viewOriginal, setViewOriginal] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deletingRef = useRef(false);
  const [isReplacing, setIsReplacing] = useState(false);
  const [replaceError, setReplaceError] = useState<string | null>(null);
  const [replaceSuccess, setReplaceSuccess] = useState(false);
  const replacingRef = useRef(false);
  const replacementInputRef = useRef<HTMLInputElement>(null);
  const [isTaggingMode, setIsTaggingMode] = useState<boolean>(false);
  const [detectedFaces, setDetectedFaces] = useState<DetectedFace[]>([]);
  const [dismissedFaces, setDismissedFaces] = useState<string[]>([]);
  const [isDetecting, setIsDetecting] = useState(false);
  const [detectionPhase, setDetectionPhase] = useState<'loading' | 'detecting'>('loading');
  const [detectionFailed, setDetectionFailed] = useState(false);
  const [pendingTag, setPendingTag] = useState<{x: number, y: number, detectionId?: string} | null>(null);
  
  const imageRef = useRef<HTMLImageElement>(null);
  const [restoreOptionsOpen, setRestoreOptionsOpen] = useState(false);
  const [restoreNotes, setRestoreNotes] = useState('');
  const [restoreRotation, setRestoreRotation] = useState<AiService.QuarterTurns>(0);
  useUnsavedInput(Boolean(restoreNotes.trim() || restoreRotation));
  // Notes describe one photo; never carry them over to the next one.
  useEffect(() => { setRestoreNotes(''); setRestoreRotation(0); }, [photo.id]);

  const t = translations[language];
  const aiPanelId = useId();
  const [aiOpen, setAiOpen] = useState(() => { try { return localStorage.getItem(AI_PANEL_KEY) === 'open'; } catch { return false; } });
  const toggleAi = () => {
    try { localStorage.setItem(AI_PANEL_KEY, aiOpen ? 'closed' : 'open'); } catch { /* Only a convenience. */ }
    setAiOpen(!aiOpen);
  };
  const [similarCount, setSimilarCount] = useState(0);
  const locationListId = useId();
  const notesId = useId();
  const knownLocations = useMemo(() => collectArchiveLocations(archivePhotos), [archivePhotos]);
  const ai = aiSuggestionTranslations[language];
  const recognitionResult = validFaceIndex(photo.faceRecognition, SFACE_MODEL_ID) ? photo.faceRecognition : null;
  const isRecognizingThisPhoto = recognition.running && recognition.currentPhotoId === photo.id;

  // Escape cancels a face being named first, then closes the photo.
  useEscapeKey(() => { if (pendingTag) setPendingTag(null); else onClose(); }, !isDeleting && !isReplacing);

  // Naming faces needs the face boxes, so it brings hidden tags back.
  const startTagging = () => { setIsTaggingMode(true); onShowFaceTagsChange(true); };

  const handleRestore = async () => {
    const provider = AiService.getRestorationProvider(); // may be changed in Settings meanwhile
    const used = await runAiRequest({
      target: restoreTarget, name: photo.fileName,
      order: () => AiService.restorePhoto(photo.originalUrl, { notes: restoreNotes, rotation: restoreRotation }, provider),
      deliver: (archive, restoredUrl) => onAiResult(archive, photo, { restoredUrl }),
      keep: image => ({ image }),
      explain: (error, language) => AiService.getRestorationErrorMessage(error, language, provider),
    });
    if (used) setViewOriginal(false); // Switch to restored view
  };

  const handleAutoAnalyze = () => {
    const provider = AiService.getCaptionProvider(); // may be changed in Settings meanwhile
    const caption = captionContext(photo, directory.index);
    void runAiRequest({
      target: describeTarget, name: photo.fileName,
      order: async () => {
        const analysis = await AiService.analyzePhoto(
          photo.originalUrl, caption.faceTags, photo.dateOfPhoto, photo.location, language, caption.people,
          { notes: photo.notes, unconfirmed: { date: photo.unconfirmed?.date, location: photo.unconfirmed?.location, people: caption.unconfirmedPeople } },
          provider,
        );
        if (!analysis?.description) throw new Error('No analysis data returned');
        return analysis;
      },
      deliver: (archive, analysis) => onAiResult(archive, photo, analysis),
      keep: analysis => ({ text: analysis.description }),
      explain: (error, language) => AiService.getCaptionErrorMessage(error, language, provider),
    });
  };

  const handleReplaceOriginal = (file?: File) => trackWork(async () => {
    if (!file || replacingRef.current || deletingRef.current || isRestoring || isAnalyzing) return;
    if (!window.confirm(t.replaceOriginalConfirm.replace('{fileName}', photo.fileName))) return;
    replacingRef.current = true;
    setIsReplacing(true);
    setReplaceError(null);
    setReplaceSuccess(false);
    setPendingTag(null);
    setIsTaggingMode(false);
    try {
      const prepared = await prepareImageUpload(file);
      // Validate ordinary images too before replacing a working original.
      const image = new Image();
      image.src = prepared.dataUrl;
      await image.decode();
      await onReplaceOriginal(photo.id, prepared.dataUrl);
      setViewOriginal(true);
      setReplaceSuccess(true);
    } catch (error) {
      console.error('Could not replace the original photo.', error);
      setReplaceError(error instanceof AppPartError ? `${t.partFailed} ${t.partFailedHelp}` : t.replaceOriginalFailed);
    } finally {
      replacingRef.current = false;
      setIsReplacing(false);
    }
  });

  const handleDelete = async () => {
    if (deletingRef.current || isRestoring || isAnalyzing) return;
    if (!window.confirm(t.deletePhotoConfirm.replace('{fileName}', photo.fileName))) return;
    deletingRef.current = true;
    setIsDeleting(true);
    setDeleteError(null);
    setPendingTag(null);
    setIsTaggingMode(false);
    try {
      await onDelete(photo.id);
    } catch (error) {
      console.error('Could not delete the photo from the archive.', error);
      setDeleteError(t.photoDeleteFailed);
    } finally {
      deletingRef.current = false;
      setIsDeleting(false);
    }
  };
  // --- Spatial Tagging Logic ---

  const handleImageClick = (event: MouseEvent<HTMLDivElement>) => {
    // Controls and tag labels must never start another face tag through bubbling.
    if (isDeleting || isReplacing || !isTaggingMode || !imageRef.current || event.target !== imageRef.current) return;
    const rect = imageRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    setPendingTag({
      x: Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100)),
      y: Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100)),
    });
  };

  const saveFaceTag = (choice: PersonChoice, point: { x: number; y: number }) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    const person = knownPerson(directory, choice);
    if (!person.name) return;
    const tag: FaceTag = { id: crypto.randomUUID(), name: person.name, x: point.x, y: point.y, ...(person.personId ? { personId: person.personId } : {}) };
    onUpdate({ ...addPhotoPerson(current, person), ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, faces: false } } : {}), faceTags: [...(current.faceTags || []), tag] });
    setPendingTag(null);
  };
  const confirmPendingTag = (choice: PersonChoice) => {
    if (pendingTag) saveFaceTag(choice, pendingTag);
  };
  const removeFaceTag = (id: string) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    const removed = (current.faceTags || []).find(tag => tag.id === id);
    const faceTags = (current.faceTags || []).filter(tag => tag.id !== id);
    const namesake = removed && resolvePhotoPeople(current, directory.index).some(person => personNameKey(person.name) === personNameKey(removed.name) && person.key !== resolveFaceTag(removed, current, directory.index).key);
    onUpdate({ ...current, faceTags,
      ...(removed?.aiSuggested && removed.aiAddedPerson && !namesake && !faceTags.some(tag => personNameKey(tag.name) === personNameKey(removed.name))
        ? { people: current.people.filter(name => personNameKey(name) !== personNameKey(removed.name)) } : {}),
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, faces: false } } : {}) });
  };

  const confirmAiName = (person: PhotoPerson) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    onUpdate({ ...addPhotoPerson(current, person),
      faceTags: current.faceTags.map(tag => {
        if (resolveFaceTag(tag, current, directory.index).key !== person.key) return tag;
        const confirmed = { ...tag }; delete confirmed.aiSuggested; delete confirmed.aiAddedPerson; delete confirmed.suggestedBy; return confirmed;
      }),
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, faces: false } } : {}) });
  };

  const confirmAiMetadata = (field: 'dateOfPhoto' | 'location' | 'description') => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    const aiMetadata = { ...current.aiMetadata }; delete aiMetadata[field];
    onUpdate({ ...current, aiMetadata,
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, metadata: false } } : {}) });
  };

  // --- Sidebar Logic ---

  const addPerson = (choice: PersonChoice) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    const person = knownPerson(directory, choice);
    if (!person.name || directory.onPhoto(current).some(item => item.key === choiceKey(person))) return;
    onUpdate({ ...addPhotoPerson(current, person),
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, faces: false } } : {}) });
  };

  const removePerson = (person: PhotoPerson) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    const updated = { ...removePhotoPerson(current, person.key, directory.index),
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, faces: false } } : {}) };
    onUpdate(updated);
  };

  const updateField = (field: keyof Photo, value: any) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    const updated = { ...current, [field]: value };
    if (field === 'dateOfPhoto' || field === 'location') {
      updated.aiMetadata = { ...current.aiMetadata };
      delete updated.aiMetadata[field];
      if (current.autoSuggestions) updated.autoSuggestions = { ...current.autoSuggestions, metadata: false };
      // Nothing left to be unsure about.
      if (!String(value).trim() && current.unconfirmed) updated.unconfirmed = { ...current.unconfirmed, [field === 'dateOfPhoto' ? 'date' : 'location']: false };
    }
    // Editing a suggested description makes it the family's own text.
    if (field === 'description' && current.aiMetadata?.description) {
      updated.aiMetadata = { ...current.aiMetadata };
      delete updated.aiMetadata.description;
    }
    onUpdate(updated);
  };

  const setUnconfirmed = (field: 'date' | 'location', value: boolean) => {
    const current = getCurrentPhoto(photo.id);
    if (current && current.originalUrl === photo.originalUrl) onUpdate({ ...current, unconfirmed: { ...current.unconfirmed, [field]: value } });
  };
  const togglePersonUnconfirmed = (person: PhotoPerson) => {
    const current = getCurrentPhoto(photo.id);
    if (current && current.originalUrl === photo.originalUrl) onUpdate(setUnconfirmedPerson(current, person, !isUnconfirmedPerson(current, person)));
  };

  const waitingItems = reviewItems(photo, directory.index);
  const chosenItems = waitingItems.filter(item => reviewTypes.includes(reviewType(item)));
  const confirmReviewItem = (item: ReviewItem) => {
    if (item.source === 'ai') {
      if (item.field === 'person') confirmAiName(item.person); else confirmAiMetadata(item.field);
    } else if (item.field === 'person') togglePersonUnconfirmed(item.person);
    else if (item.field !== 'description') setUnconfirmed(item.field === 'dateOfPhoto' ? 'date' : 'location', false);
  };

  const activeImage = (viewOriginal || !photo.restoredUrl) ? photo.originalUrl : photo.restoredUrl;
  const visibleFaces = recognitionResult && activeImage === photo.originalUrl ? recognitionResult.faces : detectedFaces;
  const unassignedFaces = visibleFaces.filter(face => !dismissedFaces.includes(face.id) && !hasFaceTag(face, photo.faceTags || []));
  const faceReferences = buildFaceReferences(archivePhotos, familyPeople, SFACE_MODEL_ID, photo.id);
  const faceSuggestions = recognitionResult?.faces.filter(face => !dismissedFaces.includes(face.id) && !hasFaceTag(face, photo.faceTags || [])).map(face => ({ face, match: suggestFace(face, faceReferences) })) || [];
  const suggestionCount = similarCount + faceSuggestions.filter(item => item.match).length;
  const matchLabel = (match: PersonChoice) => directory.label({ key: match.personId ? idKey(match.personId) : nameKey(match.name), name: match.name });
  const peopleOnPhoto = directory.onPhoto(photo);
  const hasFaceData = archivePhotos.some(item => Boolean(item.faceRecognition));

  useEffect(() => { setPendingTag(null); setDismissedFaces([]); }, [activeImage, photo.id, recognitionResult]);

  useEffect(() => {
    if (!isTaggingMode || isRecognizingThisPhoto || (recognitionResult && activeImage === photo.originalUrl)) {
      setDetectedFaces([]);
      setIsDetecting(false);
      setDetectionFailed(false);
      return;
    }
    const controller = new AbortController();
    setDetectedFaces([]);
    setIsDetecting(true);
    setDetectionPhase('loading');
    setDetectionFailed(false);
    detectFaces(activeImage, { signal: controller.signal, onProgress: phase => {
      if (!controller.signal.aborted) setDetectionPhase(phase);
    } }).then(faces => {
      if (!controller.signal.aborted) setDetectedFaces(faces);
    }).catch(error => {
      if (!controller.signal.aborted) {
        console.warn('Face detection unavailable; manual tagging is still available.', error);
        setDetectionFailed(true);
      }
    }).finally(() => {
      if (!controller.signal.aborted) setIsDetecting(false);
    });
    return () => controller.abort();
  }, [isTaggingMode, activeImage, photo.id, isRecognizingThisPhoto, recognitionResult]);

  return (
    <div role="dialog" aria-modal="true" aria-label={t.photoDetails} className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-4 bg-[var(--scrim)] animate-in fade-in duration-200">
      <PhotoNavigation {...navigation} disabled={isDeleting || isReplacing} />
      <div className="bg-paper border border-hairline shadow-float w-full max-w-6xl h-[100dvh] sm:h-[90vh] flex flex-col md:flex-row overflow-y-auto md:overflow-hidden border border-slate-700 shadow-2xl">
        <fieldset disabled={isDeleting || isReplacing} className="contents" aria-busy={isDeleting || isReplacing}>
        
        {/* Left: Image View */}
        <div className="rk-plate relative min-h-[35vh] shrink-0 md:shrink md:min-h-0 md:flex-1 bg-black flex items-center justify-center overflow-hidden bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjAiIGhlaWdodD0iMjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHBhdGggZD0iTTEgMWgydjJIMUMxeiIgZmlsbD0iIzMzMyIgZmlsbC1vcGFjaXR5PSIwLjEiLz48L3N2Zz4=')]">
            
            {/* Image Wrapper for relative positioning of tags */}
            <div 
                className={`relative inline-block max-w-full max-h-full ${isTaggingMode ? 'cursor-crosshair' : ''}`}
                onClick={handleImageClick}
            >
                <img 
                    ref={imageRef}
                    src={activeImage} 
                    className="max-w-full max-h-[45vh] md:max-h-[85vh] object-contain shadow-2xl" 
                    alt="Main view"
                />

                {showFaceTags && (isTaggingMode || (recognitionResult && activeImage === photo.originalUrl)) && unassignedFaces.map((face, index) => (
                  <button
                    key={face.id} type="button" aria-label={`${t.detectedFace} ${index + 1}`}
                    onClick={event => {
                      event.stopPropagation();
                      setPendingTag({ x: face.x + face.width / 2, y: face.y + face.height / 2, detectionId: face.id });
                    }}
                    className={`absolute z-10 rounded border-2 bg-cyan-400/5 hover:bg-cyan-400/20 focus:outline-none focus:ring-2 focus:ring-white ${pendingTag?.detectionId === face.id ? 'border-white' : 'border-cyan-400'}`}
                    style={{ left: `${face.x}%`, top: `${face.y}%`, width: `${face.width}%`, height: `${face.height}%` }}
                  >
                    <span aria-hidden="true" className="absolute -top-5 left-0 rounded bg-slate-900/90 px-1 text-xs text-cyan-200">{index + 1}</span>
                  </button>
                ))}
                {/* Render Existing Face Tags */}
                {showFaceTags && (photo.faceTags || []).map(tag => (
                    <div  
                        key={tag.id}
                        className="absolute w-0 h-0 group"
                        style={{ left: `${tag.x}%`, top: `${tag.y}%` }}
                    >
                         {/* Marker */}
                         <div className={`absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 border-2 rounded-full shadow-lg cursor-pointer hover:scale-125 transition-transform ${tag.aiSuggested ? 'bg-violet-500/60 border-dashed border-violet-200' : 'bg-sepia-500/50 border-white'}`} />
                         
                         {/* Label */}
                         <div className={`absolute top-4 left-1/2 -translate-x-1/2 bg-black/80 text-white text-xs px-2 py-1 rounded whitespace-nowrap transition-opacity flex items-center gap-2 pointer-events-auto ${tag.aiSuggested ? 'opacity-100 border border-dashed border-violet-400' : 'opacity-0 group-hover:opacity-100'}`}>
                            {directory.tagLabel(tag, photo)}
                            {tag.aiSuggested && <AiSuggestionBadge language={language} compact />}
                            <button aria-label={`${ai.removeFace}: ${directory.tagLabel(tag, photo)}`} type="button" onClick={(e) => { e.stopPropagation(); removeFaceTag(tag.id); }} className="hover:text-red-400">
                                <X size={10} />
                            </button>
                         </div>
                    </div>
                ))}

                {pendingTag && <div aria-hidden="true" className="absolute z-20 w-4 h-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-paper border-2 border-sepia-500" style={{ left: `${pendingTag.x}%`, top: `${pendingTag.y}%` }} />}
            </div>

            {pendingTag && (
              <div className="absolute z-40 bottom-24 left-4 right-4 mx-auto max-w-sm rounded border border-hairline shadow-float bg-slate-800 p-3 shadow-xl" onClick={event => event.stopPropagation()}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="text-sm font-medium text-white">{t.whoIsThis}</p>
                  <button type="button" onClick={() => setPendingTag(null)} aria-label={t.cancelTag} className="rounded p-1 text-slate-300 hover:text-white"><X size={16} /></button>
                </div>
                <PersonPicker key={`${pendingTag.x}-${pendingTag.y}`} people={directory.people} language={language} label={t.whoIsThis} submitLabel={t.tagPerson} onSelect={confirmPendingTag} autoFocus direction="up" />
                {pendingTag.detectionId && <button type="button" className="mt-2 text-xs text-slate-400 hover:text-white" onClick={() => {
                  setDismissedFaces(ids => [...ids, pendingTag.detectionId!]);
                  setPendingTag(null);
                }}>{t.dismissFaceBox}</button>}
              </div>
            )}
            {/* Image Controls */}
            <div className="absolute bottom-6 flex gap-4 bg-slate-900/80 p-2 rounded-full border border-slate-700 backdrop-blur z-30">
                <button 
                    onClick={() => {
                        if (isTaggingMode) setIsTaggingMode(false); else startTagging();
                        setPendingTag(null);
                    }}
                    className={`p-2 rounded-full transition-colors flex items-center gap-2 ${isTaggingMode ? 'bg-sepia-600 text-on-oxblood' : 'hover:bg-slate-700 text-white'}`}
                    title={t.tagPeopleBtn}
                    aria-label={t.tagPeopleBtn}
                    aria-pressed={isTaggingMode}
                >
                    <MousePointer2 size={20} />
                    {isTaggingMode && <span className="text-xs font-bold pr-2">{t.clickFace}</span>}
                </button>

                <button
                    type="button" onClick={() => onShowFaceTagsChange(!showFaceTags)} aria-pressed={!showFaceTags}
                    title={showFaceTags ? t.hideFaceTags : t.showFaceTags} aria-label={t.hideFaceTags}
                    className={`p-2 rounded-full transition-colors ${showFaceTags ? 'hover:bg-slate-700 text-white' : 'bg-sepia-600 text-on-oxblood'}`}
                >
                    {showFaceTags ? <ScanFace size={20} aria-hidden="true" /> : <EyeOff size={20} aria-hidden="true" />}
                </button>

                <div className="w-px h-6 bg-slate-700 my-auto mx-1" />

                {photo.restoredUrl && (
                    <button 
                        onClick={() => setViewOriginal(!viewOriginal)}
                        className="p-2 hover:bg-slate-700 rounded-full text-white transition-colors tooltip-trigger"
                        title={t.toggleOriginal}
                        type="button"
                    >
                        <ArrowLeftRight size={20} />
                    </button>
                )}
                <a 
                    href={activeImage} 
                    download={`family-time-box-${photo.id}.png`}
                    className="p-2 hover:bg-slate-700 rounded-full text-white transition-colors"
                    title={t.download}
                >
                    <Download size={20} />
                </a>
            </div>

            {photo.restoredUrl && (
                <div className="absolute top-6 left-6 bg-black/60 px-3 py-1 rounded text-white text-sm font-medium border border-white/20 z-10">
                    {viewOriginal ? t.originalScan : t.restoredByAi}
                </div>
            )}
            
            {isTaggingMode && !isRecognizingThisPhoto && (
              <div role="status" aria-live="polite" className="absolute top-4 left-4 right-4 z-30 mx-auto max-w-md rounded-lg border border-slate-600 bg-slate-900/90 px-3 py-2 text-sm text-slate-100 pointer-events-none">
                {isDetecting ? (
                  <span className="flex items-center gap-2"><Loader2 size={16} className="animate-spin shrink-0" />{detectionPhase === 'loading' ? t.faceDetectionLoading : t.faceDetectionRunning}</span>
                ) : detectionFailed ? t.faceDetectionFailed
                  : visibleFaces.length === 0 ? t.noFacesDetected
                  : unassignedFaces.length > 0 ? `${t.facesToName} ${unassignedFaces.length}. ${t.faceDetectionChoose}`
                  : t.detectedFacesNamed}
              </div>
            )}
        </div>
        {/* Right: Controls & Metadata */}
        <div className="w-full md:w-[400px] shrink-0 bg-slate-800 p-4 sm:p-6 md:overflow-y-auto flex flex-col gap-6 border-l border-slate-700">
            <div className="space-y-3">
              <div className="flex justify-between items-center gap-2">
                <h2 className="text-xl font-semibold text-white">{t.photoDetails}</h2>
                <div className="flex items-center gap-1">
                  <JobsButton language={language} onClick={onShowJobs} expanded={jobsOpen} />
                  {reviewOthersLeft === undefined && <button onClick={onView} type="button" className="rounded-lg px-3 py-2 text-sm text-sepia-300 hover:bg-slate-700">{t.viewMode}</button>}
                  <button onClick={onClose} aria-label={t.close} type="button" className="p-2 hover:bg-slate-700 rounded-full text-slate-400 hover:text-white transition-colors">
                    <X size={24} />
                  </button>
                </div>
              </div>
            </div>

            {saveError && <p role="alert" className="rounded-lg border border-red-700 bg-red-950/50 p-3 text-sm text-red-200">{saveError}</p>}

            {deleteError && <p role="alert" className="rounded-lg border border-red-700 bg-red-950/50 p-3 text-sm text-red-200">{deleteError}</p>}

            {replaceError && <p role="alert" className="rounded-lg border border-red-700 bg-red-950/50 p-3 text-sm text-red-200">{replaceError}</p>}

            {replaceSuccess && <p role="status" className="rounded-lg border border-sepia-700 bg-sepia-900/30 p-3 text-sm text-sepia-100">{t.replaceOriginalSuccess}</p>}

            {reviewOthersLeft !== undefined && <ReviewPanel photo={photo} items={chosenItems} scope={reviewScope(reviewTypes, language)} otherItems={waitingItems.length - chosenItems.length} directory={directory} language={language}
              othersLeft={reviewOthersLeft} onConfirm={confirmReviewItem} onNext={navigation.onNext} onDone={onClose} />}

            {reviewOthersLeft === undefined && hasAiSuggestions(photo) && <p className="rounded-lg border border-dashed border-violet-500/70 bg-violet-950/30 p-3 text-xs leading-relaxed text-violet-200">{ai.reviewHelp}</p>}

            <EditorSection title={t.sectionWhenWhere}>
            {/* Date */}
            <div className={isAiMetadata(photo, 'dateOfPhoto') ? 'space-y-3 rounded-lg border border-dashed border-violet-500 bg-violet-950/20 p-3' : 'space-y-2'}>
              <PhotoDateField key={photo.id} value={photo.dateOfPhoto} language={language} onChange={date => updateField('dateOfPhoto', date)} />
              {photo.dateOfPhoto && !isAiMetadata(photo, 'dateOfPhoto') && <UnconfirmedCheckbox language={language} field={t.dateTaken} checked={Boolean(photo.unconfirmed?.date)} onChange={value => setUnconfirmed('date', value)} />}
              {isAiMetadata(photo, 'dateOfPhoto') && <div className="flex flex-wrap items-center justify-between gap-2"><AiSuggestionBadge language={language} /><button type="button" aria-label={ai.confirmDate} onClick={() => confirmAiMetadata('dateOfPhoto')} className="text-xs text-violet-200 underline hover:text-white">{ai.confirmDate}</button></div>}
            </div>

            {/* Location */}
            <div className={isAiMetadata(photo, 'location') ? 'space-y-3 rounded-lg border border-dashed border-violet-500 bg-violet-950/20 p-3' : 'space-y-2'}>
                <label className="text-xs uppercase tracking-wider text-slate-500 font-bold">{t.location}</label>
                <div className="relative">
                    <MapPin className="absolute left-3 top-2.5 text-slate-400 pointer-events-none" size={16} />
                    <input 
                        type="text" 
                        value={photo.location || ''}
                        onChange={(e) => updateField('location', e.target.value)}
                        aria-label={t.location}
                        list={locationListId}
                        autoComplete="off"
                        placeholder="e.g. Grandma's Garden, Paris"
                        className="w-full bg-slate-900 border border-slate-700 rounded-lg py-2 pl-10 pr-3 text-sm text-slate-200 focus:ring-2 focus:ring-sepia-500 focus:outline-none placeholder-slate-500"
                    />
                </div>
                {/* Places already used in the archive, suggested while typing (like people's names). */}
                <datalist id={locationListId}>{knownLocations.map(place => <option key={place} value={place} />)}</datalist>
                {photo.location?.trim() && !isAiMetadata(photo, 'location') && <UnconfirmedCheckbox language={language} field={t.location} checked={Boolean(photo.unconfirmed?.location)} onChange={value => setUnconfirmed('location', value)} />}
                {isAiMetadata(photo, 'location') && <div className="flex flex-wrap items-center justify-between gap-2"><AiSuggestionBadge language={language} /><button type="button" aria-label={ai.confirmPlace} onClick={() => confirmAiMetadata('location')} className="text-xs text-violet-200 underline hover:text-white">{ai.confirmPlace}</button></div>}
            </div>
            </EditorSection>

            <EditorSection title={t.people}>
            {/* People */}
            <div className="space-y-2">
                <div className="flex flex-wrap gap-2 mb-2">
                    {peopleOnPhoto.map(person => { const suggested = isAiPerson(photo, person, directory.index), label = directory.label(person), unsure = isUnconfirmedPerson(photo, person); return (
                        <span key={person.key} className={`px-2 py-1 rounded text-xs flex flex-wrap items-center gap-1 ${suggested ? 'border border-dashed border-violet-400 bg-violet-950/40 text-violet-100' : unsure ? 'border border-dashed border-oxblood bg-paper text-ink' : 'bg-slate-700 text-slate-200'}`}>
                            <span>{label}</span>
                            {suggested && <><AiSuggestionBadge language={language} compact /><button type="button" aria-label={`${ai.confirmName}: ${label}`} onClick={() => confirmAiName(person)} className="ml-1 text-violet-200 underline hover:text-white">{ai.confirmName}</button></>}
                            {!suggested && <button type="button" aria-pressed={unsure} aria-label={`${t.unconfirmed}: ${label}`} title={unsure ? t.markConfirmed : t.markUnconfirmed} onClick={() => togglePersonUnconfirmed(person)}
                              className={unsure ? '' : 'flex h-5 w-5 items-center justify-center rounded-full border border-edge font-semibold text-ink-soft hover:border-oxblood hover:text-oxblood'}>{unsure ? <UnconfirmedBadge language={language} /> : '?'}</button>}
                            <button aria-label={`${t.removePerson}: ${label}`} onClick={() => removePerson(person)} className="hover:text-red-400" type="button"><X size={12}/></button>
                        </span>
                    ); })}
                </div>
                <PersonPicker people={directory.people} excludedKeys={peopleOnPhoto.map(person => person.key)} language={language} onSelect={addPerson} />
                <p className="text-xs text-slate-400">{t.choosePersonHint}</p>
            </div>
            </EditorSection>

            <EditorSection title={t.sectionDescription}>
            {/* Description */}
            <div className={isAiMetadata(photo, 'description') ? 'space-y-3 rounded-lg border border-dashed border-violet-500 bg-violet-950/20 p-3' : 'space-y-2'}>
                <label className="text-xs uppercase tracking-wider text-slate-500 font-bold">{t.description}</label>
                <textarea 
                    aria-label={t.description}
                    value={photo.description}
                    onChange={(e) => updateField('description', e.target.value)}
                    placeholder={language === 'en' ? "Grandma's 60th birthday at the lake house..." : "Babičkina 60-tka na chate..."}
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg p-3 text-sm text-slate-200 focus:ring-2 focus:ring-sepia-500 focus:outline-none min-h-[100px] resize-none"
                />
                <button type="button" onClick={handleAutoAnalyze} disabled={isAnalyzing}
                  className="flex min-h-[36px] w-full items-center justify-center gap-2 rounded border border-edge bg-paper px-3 text-sm font-medium text-ink hover:border-ink-soft disabled:cursor-wait disabled:opacity-60">
                  {isAnalyzing ? <Loader2 className="animate-spin" size={16} aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
                  {isAnalyzing ? t.analyzing : t.analyzeBtn}
                </button>
                <AiFailure target={describeTarget} language={language} />
                {isAiMetadata(photo, 'description') && <div className="space-y-2">
                  {(photo.aiMetadata?.description?.suggestedBy || photo.aiMetadata?.description?.reason) && <p className="text-xs leading-relaxed text-violet-200" data-testid="description-suggestion-note">
                    {photo.aiMetadata?.description?.suggestedBy && <>{ai.suggestedBy}: {photo.aiMetadata.description.suggestedBy}. </>}
                    {photo.aiMetadata?.description?.reason && <>{ai.why}: {photo.aiMetadata.description.reason}</>}
                  </p>}
                  <div className="flex flex-wrap items-center justify-between gap-2"><AiSuggestionBadge language={language} /><button type="button" aria-label={ai.confirmDescription} onClick={() => confirmAiMetadata('description')} className="text-xs text-violet-200 underline hover:text-white">{ai.confirmDescription}</button></div>
                </div>}
            </div>

            {/* Internal notes */}
            <div className="space-y-2">
                <label htmlFor={notesId} className="text-xs uppercase tracking-wider text-slate-500 font-bold">{t.internalNotes}</label>
                <textarea
                    id={notesId}
                    aria-describedby={`${notesId}-help`}
                    value={photo.notes || ''}
                    onChange={event => updateField('notes', event.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg p-3 text-sm text-slate-200 focus:ring-2 focus:ring-sepia-500 focus:outline-none min-h-[80px] resize-y"
                />
                <p id={`${notesId}-help`} className="text-xs text-slate-400">{t.internalNotesHelp}</p>
            </div>
            </EditorSection>

            {/* Recognition runs by itself; its details stay out of the way until asked for. */}
            <div className="space-y-3">
              <button type="button" aria-expanded={aiOpen} aria-controls={aiPanelId} onClick={toggleAi} className="flex min-h-[40px] w-full items-center gap-2 rounded border border-dashed border-edge px-3 text-left text-sm font-medium text-ink-soft hover:border-ink-soft hover:text-ink">
                <Sparkles size={16} aria-hidden="true" /><span className="flex-1">{t.aiSuggestions}</span>
                {suggestionCount > 0 && <span className="rounded-full bg-action px-2 py-0.5 text-xs font-semibold tabular-nums text-on-action">{suggestionCount}</span>}
                <ChevronDown size={16} aria-hidden="true" className={`transition-transform ${aiOpen ? 'rotate-180' : ''}`} />
              </button>
              <div id={aiPanelId} hidden={!aiOpen} className="space-y-3">
            <section aria-label={t.faceRecognition} className="space-y-3 rounded border border-hairline shadow-float bg-slate-900/40 p-3">
              <h3 className="text-sm font-semibold text-white">{t.faceRecognition}</h3>
              <p className="text-xs text-slate-300">{t.recognitionHelp}</p>
              <p className="text-xs text-slate-400">{t.recognitionStorage}</p>
              <div className="flex items-center justify-between gap-2">
                <button type="button" disabled={recognition.clearing} onClick={recognition.paused ? recognition.resume : recognition.pause} className="shrink-0 text-xs text-sepia-200 underline disabled:opacity-50">{recognition.paused ? t.resumeRecognition : t.pauseRecognition}</button>
              </div>
              {recognitionResult && <>
                <p role="status" className="text-xs text-slate-300">{!faceReferences.length ? t.recognitionNoReferences : !faceSuggestions.some(item => item.match) ? t.recognitionNoMatches : t.recognitionReview}</p>
                {faceSuggestions.map(({ face, match }, index) => <div key={face.id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-800 p-2 text-xs">
                  <button type="button" className="text-left text-cyan-200 hover:underline" onClick={() => {
                    setViewOriginal(true); startTagging(); setPendingTag({ x: face.x + face.width / 2, y: face.y + face.height / 2, detectionId: face.id });
                  }}>{t.detectedFace} {index + 1}{match ? ` · ${matchLabel(match)}` : ` · ${t.recognitionUnknown}`}</button>
                  {match && <button type="button" aria-label={`${t.confirmRecognition}: ${matchLabel(match)}`} className="shrink-0 rounded bg-sepia-700 px-2 py-1 text-on-oxblood hover:bg-sepia-600" onClick={() => {
                    const current = getCurrentPhoto(photo.id);
                    if (current && !hasFaceTag(face, current.faceTags || [])) { setViewOriginal(true); startTagging(); saveFaceTag(match, { x: face.x + face.width / 2, y: face.y + face.height / 2 }); }
                  }}>{t.confirmRecognition}</button>}
                </div>)}
              </>}
              {hasFaceData && <button type="button" disabled={recognition.clearing} onClick={() => { void recognition.clear(); }} className="text-xs text-slate-400 underline hover:text-white disabled:opacity-50">{t.clearFaceData}</button>}
            </section>

            <PhotoMetadataSuggestions
              photo={photo}
              archivePhotos={archivePhotos}
              language={language}
              disabled={isDeleting || isReplacing || isRestoring || isAnalyzing}
              getCurrentPhoto={getCurrentPhoto}
              onJobChange={onSimilarityJobChange}
              onCountChange={setSimilarCount}
              onApply={(field, value) => {
                const current = getCurrentPhoto(photo.id);
                if (current && current.originalUrl === photo.originalUrl && !deletingRef.current && !replacingRef.current) {
                  updateField(field, value);
                }
              }}
            />

              </div>
            </div>

            <EditorSection title={t.sectionImage}>
                 <button 
                    onClick={handleRestore}
                    disabled={isRestoring}
                    type="button"
                    className={`flex w-full items-center justify-center gap-2 py-3 px-4 rounded-lg font-medium transition-all ${
                        isRestoring
                        ? 'bg-slate-700 text-slate-400 cursor-not-allowed'
                        : 'bg-sepia-600 text-on-oxblood hover:bg-sepia-500'
                    }`}
                >
                    {isRestoring ? <RotateCcw className="animate-spin" size={18} /> : <Wand2 size={18} />}
                    {photo.restoredUrl ? t.reRestoreBtn : t.restoreBtn}
                </button>
            <AiFailure target={restoreTarget} language={language} />
            <RestoreInstructions
              language={language} open={restoreOptionsOpen} onToggle={() => setRestoreOptionsOpen(value => !value)}
              notes={restoreNotes} onNotesChange={setRestoreNotes}
              rotation={restoreRotation} onRotationChange={setRestoreRotation}
              disabled={isRestoring}
            />

            <div className="space-y-2">
              <input
                ref={replacementInputRef} type="file" accept="image/*,.tif,.tiff,image/tiff,image/x-tiff"
                aria-label={t.replaceOriginal} className="hidden" disabled={isRestoring || isAnalyzing}
                onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  void handleReplaceOriginal(file);
                }}
              />
              <button
                type="button" onClick={() => replacementInputRef.current?.click()}
                disabled={isRestoring || isAnalyzing}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-600 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isReplacing ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
                {isReplacing ? t.replacingOriginal : t.replaceOriginal}
              </button>
              <p className="text-xs text-slate-400">{t.replaceOriginalHint}</p>
              {isReplacing && <p role="status" className="text-sm text-sepia-200">{t.replacingOriginal}</p>}
            </div>
            </EditorSection>

            <div className="mt-6 space-y-2 border-t-2 border-dashed border-edge pt-6">
              <button
                type="button" onClick={handleDelete} disabled={isDeleting || isRestoring || isAnalyzing}
                className="flex min-h-[36px] items-center gap-2 rounded border border-oxblood bg-transparent px-3 text-sm font-medium text-oxblood hover:bg-oxblood hover:text-on-oxblood disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isDeleting ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                {isDeleting ? t.deletingPhoto : t.deletePhoto}
              </button>
              {(isRestoring || isAnalyzing) && <p className="text-xs text-slate-400">{t.deleteWaitForAI}</p>}
            </div>
        </div>
        </fieldset>
      </div>
    </div>
  );
};
