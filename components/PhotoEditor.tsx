import React, { useState, useRef, useEffect, useId, useMemo, MouseEvent } from 'react';
import { Photo, FaceTag, Language, FamilyTreePerson, type QuarterTurns, type RestoredFrame } from '../types';
import { shownFaceTags, toOriginal } from '../utils/restoredFrame';
import { translations } from '../utils/translations';
import { duplicateTranslations } from '../utils/duplicateTranslations';
import { HistoryButton } from './HistoryButton';
import { collectArchiveLocations } from '../utils/locations';
import { X, Wand2, ArrowLeftRight, ChevronDown, Download, Sparkles, RotateCcw, Maximize2, Minimize2, MousePointer2, Loader2, MapPin, Trash2, Undo2, Upload, ScanFace, EyeOff } from 'lucide-react';
import { storageService } from '../services/storageService';
import * as AiService from '../services/aiProvider';
import { aiTarget, runAiRequest, useAiRequests } from '../services/aiRequests';
import { loadOnDemand } from '../utils/lazyLoad';
import { trackWork } from '../utils/unsavedWork';
import { PersonPicker } from './PersonPicker';
import { PhotoNavigation, swipeTargets, type PhotoNavigationProps } from './PhotoNavigation';
import { PhotoStage, UNZOOMED } from './PhotoStage';
import { PHONE_QUERY, TOUCH_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { useVisibleArea } from '../hooks/useVisibleArea';
import { PhotoDateField } from './PhotoDateField';
import { RESTORATION_PRESETS } from '../services/restorationOptions';
import { FaceCutout } from './FaceCutout';
import { faceCenter, mayBePerson, peopleById, rejectFace, rejectRemovedSuggestions, type FaceSuggester } from '../utils/recognizedFaces';
import { withPhotoDetail } from '../utils/photoDetails';
import { PhotoMetadataSuggestions } from './PhotoMetadataSuggestions';
import { JobsButton, type PhotoSimilarityJob } from './JobsButton';
import { ConfirmSuggestion } from './ConfirmSuggestion';
import { UnconfirmedBadge, UnconfirmedCheckbox } from './Unconfirmed';
import { isUnconfirmedPerson, setUnconfirmedPerson, addPhotoPerson, captionContext, choiceKey, idKey, knownPerson, nameKey, removePhotoFaceTag, removePhotoPerson, resolveFaceTag, type PeopleDirectory, type PersonChoice, type PhotoPerson } from '../utils/personDirectory';
import { detectFaces, hasFaceTag, type DetectedFace } from '../services/faceDetection';
import { isUnsure, nameKey as fileNameKey, withDetail, withoutMark, withoutYears, type EditableDetail } from '../utils/fileDetails';
import { FROM_FILE, hasScan } from '../utils/fileSource';
import { prepareImageUpload } from '../utils/imageUpload';
import type { PhotoAnalysis } from '../services/captionPrompt';
import type { useBackgroundFaceRecognition } from '../hooks/useBackgroundFaceRecognition';
import { buildFaceReferences, suggestFace, validFaceIndex } from '../utils/faceMatching';
import { SFACE_MODEL_ID } from '../services/faceRecognition';
import { RestoreInstructions } from './RestoreInstructions';
import { RotateButtons } from './RotateButtons';
import { SeparateShots } from './SeparateShots';
import { ScanProgress, ScanQuestionDialog, ScansSection } from './ScansSection';
import { useScanChange, type ScanChanges } from '../hooks/useScanChange';
import { DownloadLink } from './DownloadLink';
import { FileDetailsSection } from './lazyDialogs';
import { AiSuggestionBadge, aiPersonTag, isAiMetadata, hasAiSuggestions, suggestedOnlyBy } from './AiSuggestionBadge';
import { aiSuggestionTranslations } from '../utils/aiSuggestionTranslations';
import { ReviewPanel } from './ReviewPanel';
import type { SeriesAnswers } from './SeriesReview';
import type { SeriesSuggester } from '../utils/seriesSuggestions';
import { reviewScope } from './ReviewButton';
import { reviewItems, reviewType, withoutNewMarks, type ReviewItem, type ReviewType } from '../utils/photoReview';
import { useEscapeKey } from '../hooks/useOverlay';
import { useUnsavedInput } from '../hooks/useUnsavedInput';
import { saveTyped } from '../utils/typedText';

export type PhotoAiResult = { restoredUrl: string; restoredFrame?: RestoredFrame } | Pick<PhotoAnalysis, 'description' | 'location'>;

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
  family?: import('../hooks/useFamilySuggestions').FamilySuggestionsApi;
  suggested: import('../utils/photoReview').SuggestedFor;
  can: import('../utils/roles').Permissions;
  jobsOpen: boolean;
  onSimilarityJobChange: (job: PhotoSimilarityJob | null) => void;
  saveError?: string | null;
  /** `typing`: saved when the field is left. */
  onUpdate: (updatedPhoto: Photo, typing?: boolean) => Promise<boolean | void>; // whether it was saved
  /** Saves a result into the photo it was ordered for, also when that is not open any more. */
  onAiResult: (archive: string, source: Photo, result: PhotoAiResult) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  scanChanges: ScanChanges;
  /** Removes the AI-enhanced version, so that the original is shown again. */
  onRemoveRestored: (id: string) => Promise<void>;
  /** Returns false when a portrait in the family tree could not be turned along. */
  onRotate: (id: string, turns: QuarterTurns) => Promise<boolean>;
  /** Takes back that these two are separate shots. */
  onCompareAgain: (id: string, otherId: string) => Promise<void>;
  showFaceTags: boolean;
  onShowFaceTagsChange: (show: boolean) => void;
  tool: PhotoTool;
  onToolChange: (tool: PhotoTool) => void;
  reviewMarks?: ReadonlySet<string>; // what was marked as unconfirmed when the review began
  reviewOthersLeft?: number; // Review mode: photos still waiting besides this one; undefined outside it.
  recognized: FaceSuggester;
  seriesFor: SeriesSuggester;
  seriesAnswers: SeriesAnswers;
  reviewNotice?: React.ReactNode; // what the review just did, with its undo
  onReviewAnswer?: () => void; // that is not the latest any more
  reviewTypes: readonly ReviewType[]; // Review mode: the kinds of details it goes through.
}

/** What the photo is opened up for: naming faces, or (on a phone) just a larger look. */
export type PhotoTool = 'tag' | 'large' | null;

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
      {failure.image && <DownloadLink href={failure.image} name="family-time-box-restored">{t.download}</DownloadLink>}
    </div>
  </div>;
};

// Someone working through suggestions keeps the panel open from photo to photo.
const AI_PANEL_KEY = 'ancestry-lens-ai-panel';
const loadDownloadDetails = loadOnDemand(() => import('../utils/downloadDetails'));

export const PhotoEditor: React.FC<PhotoEditorProps> = ({ photo, language, can, family, suggested, onClose, onUpdate, onAiResult, onDelete, scanChanges, onRemoveRestored, onRotate, onCompareAgain, directory, saveError, navigation, onView, getCurrentPhoto, archivePhotos, familyPeople, recognition, onShowJobs, jobsOpen, onSimilarityJobChange, showFaceTags, tool, onToolChange, onShowFaceTagsChange, reviewOthersLeft, reviewMarks, reviewTypes, recognized, seriesFor, seriesAnswers, reviewNotice, onReviewAnswer }) => {
  const { isRunning } = useAiRequests();
  const describeTarget = aiTarget('describe', photo.id), restoreTarget = aiTarget('restore', photo.id);
  const isAnalyzing = isRunning(describeTarget), isRestoring = isRunning(restoreTarget);
  const [viewOriginal, setViewOriginal] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deletingRef = useRef(false);
  const scanChange = useScanChange({ photo, directory, getCurrentPhoto, changes: scanChanges });
  const isAddingScan = scanChange.step !== null && scanChange.action === 'add';
  const [rotation, setRotation] = useState<'running' | 'failed' | 'portraitStays' | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  const changingImages = scanChange.step !== null || isRemoving || rotation === 'running';
  const rotatingRef = useRef(false);
  const [removeResult, setRemoveResult] = useState<'done' | 'failed' | null>(null);
  const removingRef = useRef(false);
  const isChanging = () => scanChange.isRunning() || rotatingRef.current || removingRef.current || deletingRef.current;
  const replacementInputRef = useRef<HTMLInputElement>(null);
  const phone = useMediaQuery(PHONE_QUERY), touch = useMediaQuery(TOUCH_QUERY);
  const visible = useVisibleArea();
  const isTaggingMode = tool === 'tag';
  const setIsTaggingMode = (on: boolean) => onToolChange(on ? 'tag' : null);
  const large = phone && tool !== null; // the photo takes the whole phone
  const [namedTag, setNamedTag] = useState<string | null>(null); // the tag tapped to show its name
  const [detectedFaces, setDetectedFaces] = useState<DetectedFace[]>([]);
  const [dismissedFaces, setDismissedFaces] = useState<string[]>([]);
  const [isDetecting, setIsDetecting] = useState(false);
  const [detectionPhase, setDetectionPhase] = useState<'loading' | 'detecting'>('loading');
  const [detectionFailed, setDetectionFailed] = useState(false);
  const [pendingTag, setPendingTag] = useState<{x: number, y: number, detectionId?: string} | null>(null);
  
  const imageRef = useRef<HTMLImageElement>(null);
  const [restoreOptionsOpen, setRestoreOptionsOpen] = useState(false);
  const [restoreNotes, setRestoreNotes] = useState('');
  const [restorePresets, setRestorePresets] = useState<readonly AiService.RestorationPreset[]>(RESTORATION_PRESETS);
  useUnsavedInput(Boolean(restoreNotes.trim()));
  useEffect(() => saveTyped, [photo.id]); // a field that disappears is not left
  // Instructions are for one photo; the next one starts with every preset and no notes.
  useEffect(() => { setRestoreNotes(''); setRestorePresets(RESTORATION_PRESETS); }, [photo.id]);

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
  useEscapeKey(() => { if (pendingTag) setPendingTag(null); else onClose(); }, !isDeleting && !changingImages);

  // Naming faces needs the face boxes, so it brings hidden tags back.
  const startTagging = () => { setNamedTag(null); setIsTaggingMode(true); onShowFaceTagsChange(true); };

  const handleRestore = async () => {
    const provider = AiService.getRestorationProvider(); // may be changed in Settings meanwhile
    const used = await runAiRequest({
      target: restoreTarget, name: photo.fileName,
      order: () => AiService.restorePhoto(photo.originalUrl, { notes: restoreNotes, presets: restorePresets }, provider),
      deliver: (archive, { image, frame }) => onAiResult(archive, photo, { restoredUrl: image, restoredFrame: frame }),
      keep: ({ image }) => ({ image }),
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

  const changeScan = async (start: () => Promise<void>) => {
    if (isChanging() || isRestoring || isAnalyzing) return;
    setRemoveResult(null);
    setPendingTag(null);
    setIsTaggingMode(false);
    await start();
  };
  const handleAddScan = (file?: File) => {
    if (!file || isChanging() || !window.confirm(t.replaceOriginalConfirm.replace('{fileName}', photo.fileName))) return;
    void changeScan(() => scanChange.add(async () => {
      const prepared = await prepareImageUpload(file);
      // Fail on a file that is not a picture before asking anything about it.
      const image = new Image();
      image.src = prepared.dataUrl;
      await image.decode();
      return prepared;
    }));
  };

  const handleRotate = (turns: QuarterTurns) => trackWork(async () => {
    if (isChanging() || isRestoring || isAnalyzing) return;
    rotatingRef.current = true;
    setRotation('running');
    scanChange.clear();
    setRemoveResult(null);
    setPendingTag(null);
    try {
      setRotation(await onRotate(photo.id, turns) ? null : 'portraitStays');
    } catch (error) {
      console.error('Could not rotate the photo.', error);
      setRotation('failed');
    } finally { rotatingRef.current = false; }
  });

  const handleRemoveRestored = () => trackWork(async () => {
    if (isChanging() || isRestoring) return;
    if (!window.confirm(t.removeEnhancedConfirm.replace('{fileName}', photo.fileName))) return;
    removingRef.current = true;
    setIsRemoving(true);
    setRemoveResult(null);
    scanChange.clear();
    try {
      await onRemoveRestored(photo.id);
      setViewOriginal(false); // the next enhancement is shown again
      setRemoveResult('done');
    } catch (error) {
      console.error('Could not remove the enhanced version.', error);
      setRemoveResult('failed');
    } finally {
      removingRef.current = false;
      setIsRemoving(false);
    }
  });

  const handleDelete = async () => {
    if (isChanging() || isRestoring || isAnalyzing) return;
    if (!window.confirm(duplicateTranslations[language].deletePhotoConfirm(photo.fileName, storageService.getSettings().storageType || 'local', photo.otherScans?.length || 0))) return;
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
    if (event.target === imageRef.current) setNamedTag(null);
    // Controls and tag labels must never start another face tag through bubbling.
    if (isDeleting || changingImages || !isTaggingMode || !imageRef.current || event.target !== imageRef.current) return;
    const rect = imageRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    setPendingTag({
      x: Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100)),
      y: Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100)),
    });
  };

  /** `point` is on the original scan, like all stored tags. */
  const saveFaceTag = (choice: PersonChoice, point: { x: number; y: number }) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    onReviewAnswer?.();
    const person = knownPerson(directory, choice);
    if (!person.name) return;
    const tag: FaceTag = { id: crypto.randomUUID(), name: person.name, x: point.x, y: point.y, ...(person.personId ? { personId: person.personId } : {}) };
    onUpdate({ ...addPhotoPerson(current, person), ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, faces: false } } : {}), faceTags: [...(current.faceTags || []), tag] });
    setPendingTag(null);
  };
  const confirmPendingTag = (choice: PersonChoice) => {
    if (pendingTag) saveFaceTag(choice, toOriginal(pendingTag, shownFrame));
  };
  const removeFaceTag = (id: string) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    onUpdate(rejectRemovedSuggestions(current, { ...removePhotoFaceTag(current, id, directory.index),
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, faces: false } } : {}) }));
  };

  /** This face is someone else: the name is not offered for it again. */
  const rejectRecognized = (face: { x: number; y: number; width: number; height: number }, person: PersonChoice) => {
    onReviewAnswer?.();
    const current = getCurrentPhoto(photo.id);
    if (current && current.originalUrl === photo.originalUrl) onUpdate(rejectFace(current, faceCenter(face), person));
  };

  const confirmAiName = (person: PhotoPerson, certain = true) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    const named = addPhotoPerson(current, person);
    onReviewAnswer?.();
    onUpdate({ ...(certain ? setUnconfirmedPerson(named, person, false) : named),
      faceTags: current.faceTags.map(tag => {
        if (resolveFaceTag(tag, current, directory.index).key !== person.key) return tag;
        const confirmed = { ...tag }; delete confirmed.aiSuggested; delete confirmed.aiAddedPerson; delete confirmed.suggestedBy; return confirmed;
      }),
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, faces: false } } : {}) });
  };

  const confirmAiMetadata = (field: 'dateOfPhoto' | 'location' | 'description', certain = true) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    onReviewAnswer?.();
    const aiMetadata = { ...current.aiMetadata }; delete aiMetadata[field];
    const mark = field === 'dateOfPhoto' ? 'date' : field === 'location' ? field : undefined;
    onUpdate({ ...current, aiMetadata,
      ...(certain && mark && current.unconfirmed?.[mark] ? { unconfirmed: { ...current.unconfirmed, [mark]: false } } : {}),
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, metadata: false } } : {}) });
  };

  /** Takes the suggested value away. It is not suggested again by itself. */
  const rejectAiMetadata = (field: 'dateOfPhoto' | 'location' | 'description') => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl || !isAiMetadata(current, field)) return;
    const aiMetadata = { ...current.aiMetadata }; delete aiMetadata[field];
    const mark = field === 'dateOfPhoto' ? 'date' : field === 'location' ? field : undefined;
    onReviewAnswer?.();
    onUpdate({ ...current, [field]: '', aiMetadata,
      // Its series may offer the same value.
      ...(mark && current.series ? { notFromSeries: { ...current.notFromSeries, [mark]: current[field] } } : {}),
      ...(mark && current.unconfirmed?.[mark] ? { unconfirmed: { ...current.unconfirmed, [mark]: false } } : {}),
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, metadata: false } } : {}) });
  };
  const rejectAiName = (person: PhotoPerson) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    onReviewAnswer?.();
    const suggested = current.faceTags.filter(tag => tag.aiSuggested && resolveFaceTag(tag, current, directory.index).key === person.key);
    onUpdate(rejectRemovedSuggestions(current, { ...suggested.reduce((rest, { id }) => removePhotoFaceTag(rest, id, directory.index), current),
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, faces: false } } : {}) }));
  };

  // --- Sidebar Logic ---

  const [choosing, setChoosing] = useState<{ name: string; unsure: boolean }>(); // a name from the file that several people have
  const addPerson = (choice: PersonChoice & { unsure?: boolean }) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    const person = knownPerson(directory, choice);
    if (!person.name || directory.onPhoto(current).some(item => item.key === choiceKey(person))) return;
    const added = addPhotoPerson(current, person), unsure = choosing?.unsure && fileNameKey(choosing.name) === fileNameKey(person.name);
    setChoosing(undefined);
    onUpdate({ ...(choice.unsure || unsure ? setUnconfirmedPerson(added, person, true) : added),
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, faces: false } } : {}) });
  };

  const addNamed = (written: string) => {
    const unsure = isUnsure(written), name = withoutYears(withoutMark(written)), [person, ...namesakes] = familyPeople.filter(item => fileNameKey(item.name) === fileNameKey(name));
    if (namesakes.length) setChoosing({ name, unsure });
    else addPerson({ ...(person ? { name: person.name, personId: person.id } : { name }), unsure });
  };

  const removePerson = (person: PhotoPerson) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    const updated = { ...removePhotoPerson(current, person.key, directory.index),
      ...(current.autoSuggestions ? { autoSuggestions: { ...current.autoSuggestions, faces: false } } : {}) };
    onUpdate(rejectRemovedSuggestions(current, updated));
  };

  const updateField = (field: keyof Photo, value: any, typing = false) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || current.originalUrl !== photo.originalUrl) return;
    const updated = field === 'dateOfPhoto' || field === 'location' ? withPhotoDetail(current, field, String(value)) : { ...current, [field]: value };
    // Editing a suggested description makes it the family's own text.
    if (field === 'description' && current.aiMetadata?.description) {
      updated.aiMetadata = { ...current.aiMetadata };
      delete updated.aiMetadata.description;
    }
    onUpdate(updated, typing);
  };

  /** Another scan may be shown by now, so this looks for the one that the text is about. */
  const updateDetail = (scanId: string, field: EditableDetail, value: string) => {
    const current = getCurrentPhoto(photo.id);
    if (!current || !hasScan(current, scanId)) return false;
    return onUpdate(withDetail(current, scanId, field, value));
  };

  const setUnconfirmed = (field: 'date' | 'location', value: boolean) => {
    onReviewAnswer?.();
    const current = getCurrentPhoto(photo.id);
    if (current && current.originalUrl === photo.originalUrl) onUpdate({ ...current, unconfirmed: { ...current.unconfirmed, [field]: value } });
  };
  const togglePersonUnconfirmed = (person: PhotoPerson) => {
    onReviewAnswer?.();
    const current = getCurrentPhoto(photo.id);
    if (current && current.originalUrl === photo.originalUrl) onUpdate(setUnconfirmedPerson(current, person, !isUnconfirmedPerson(current, person)));
  };

  const confirmLink = 'text-xs text-violet-200 underline hover:text-white';
  const rejectLink = (field: Parameters<typeof rejectAiMetadata>[0], label: string) => <button type="button" aria-label={`${t.reviewReject}: ${label}`} onClick={() => rejectAiMetadata(field)} className={confirmLink}>{t.reviewReject}</button>;
  const describedBy = photo.aiMetadata?.description?.suggestedBy;
  const waitingItems = withoutNewMarks(photo, reviewItems(photo, directory.index, recognized, suggested, seriesFor), reviewMarks);
  const chosenItems = waitingItems.filter(item => reviewTypes.includes(reviewType(item)));
  const rejectReviewItem = (item: ReviewItem) => {
    if (item.field === 'face') rejectRecognized(item.face, item.person);
    else if (item.source !== 'ai') return;
    else if (item.field === 'person') rejectAiName(item.person);
    else if (item.field !== 'suggestion' && item.field !== 'series') rejectAiMetadata(item.field);
  };
  const confirmReviewItem = (item: ReviewItem, certain: boolean) => {
    if (item.source === 'ai') {
      if (item.field === 'person') confirmAiName(item.person, certain); else if (item.field === 'face') saveFaceTag(item.person, faceCenter(item.face)); else if (item.field !== 'suggestion' && item.field !== 'series') confirmAiMetadata(item.field, certain);
    } else if (item.field === 'person') togglePersonUnconfirmed(item.person);
    else if (item.field === 'dateOfPhoto' || item.field === 'location') setUnconfirmed(item.field === 'dateOfPhoto' ? 'date' : 'location', false);
  };

  const activeImage = (viewOriginal || !photo.restoredUrl) ? photo.originalUrl : photo.restoredUrl;
  // Everything drawn over the photo is positioned on the version that is shown.
  const showsOriginal = activeImage === photo.originalUrl;
  const shownVersion = showsOriginal ? 'original' : 'restored';
  const [savedWithoutDetails, setSavedWithoutDetails] = useState<typeof shownVersion>(); // the version that was shown at the click
  /** Of the picture that is shown at the click, with what was typed until then. */
  const detailsToSave = async () => {
    setSavedWithoutDetails(undefined);
    saveTyped();
    const current = getCurrentPhoto(photo.id);
    const same = current && (showsOriginal ? current.originalUrl : current.restoredUrl) === activeImage; // not replaced a moment ago
    const { downloadDetails } = await loadDownloadDetails();
    return downloadDetails(same ? current : photo, directory, shownVersion, language);
  };
  const shownFrame = showsOriginal ? undefined : photo.restoredFrame;
  const shownTags = shownFaceTags(photo, showsOriginal);
  const visibleFaces = recognitionResult && activeImage === photo.originalUrl ? recognitionResult.faces : detectedFaces;
  const unassignedFaces = visibleFaces.filter(face => !dismissedFaces.includes(face.id) && !hasFaceTag(face, shownTags));
  const faceReferences = useMemo(() => buildFaceReferences(archivePhotos, familyPeople, SFACE_MODEL_ID, photo.id), [archivePhotos, familyPeople, photo.id]);
  const tree = useMemo(() => peopleById(familyPeople), [familyPeople]);
  const faceSuggestions = recognitionResult?.faces.filter(face => !dismissedFaces.includes(face.id) && !hasFaceTag(face, photo.faceTags || [])).map(face => ({ face, match: suggestFace(face, faceReferences.filter(reference => mayBePerson(photo, face, reference, tree))) })) || [];
  const suggestionCount = similarCount + faceSuggestions.filter(item => item.match).length;
  const matchLabel = (match: PersonChoice) => directory.label({ key: match.personId ? idKey(match.personId) : nameKey(match.name), name: match.name });
  const peopleOnPhoto = directory.onPhoto(photo);
  const hasFaceData = archivePhotos.some(item => Boolean(item.faceRecognition));

  useEffect(() => { setPendingTag(null); setNamedTag(null); setDismissedFaces([]); }, [activeImage, photo.id, recognitionResult]);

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

  const dismissFace = pendingTag?.detectionId && <button type="button" className={`text-xs text-slate-400 hover:text-white ${phone ? 'py-1 underline' : 'mt-2'}`} onClick={() => {
    setDismissedFaces(ids => [...ids, pendingTag.detectionId!]);
    setPendingTag(null);
  }}>{t.dismissFaceBox}</button>;

  return (
    <div role="dialog" aria-modal="true" aria-label={t.photoDetails} className={`fixed inset-0 z-50 flex items-center justify-center ${phone ? '' : 'p-4'} bg-[var(--scrim)] [touch-action:pan-x_pan-y] animate-in fade-in duration-200`}>
      <PhotoNavigation {...navigation} disabled={isDeleting || changingImages} />
      <div className={`bg-paper border border-hairline shadow-float w-full max-w-6xl flex flex-col md:flex-row md:overflow-hidden border-slate-700 shadow-2xl ${phone ? 'h-[100dvh]' : 'h-[90vh]'} ${large ? 'overflow-hidden' : 'overflow-y-auto'}`}>
        <fieldset disabled={isDeleting || changingImages} className="contents" aria-busy={isDeleting || changingImages}>

        {/* Left: the photo, with everything that belongs to it above and below, never over it */}
        <div className={`rk-plate relative flex flex-col items-center bg-black ${large ? 'h-full w-full' : 'shrink-0 md:min-h-0 md:min-w-0 md:flex-1 md:shrink'}`}>
            {isTaggingMode && (
              <div className="flex min-h-[3.25rem] w-full shrink-0 items-center gap-3 border-b border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100">
                <div role="status" aria-live="polite" className="min-w-0 flex-1 leading-snug">
                {isRecognizingThisPhoto ? null : isDetecting ? (
                  <span className="flex items-center gap-2"><Loader2 size={16} className="animate-spin shrink-0" />{detectionPhase === 'loading' ? t.faceDetectionLoading : t.faceDetectionRunning}</span>
                ) : detectionFailed ? t.faceDetectionFailed
                  : visibleFaces.length === 0 ? t.noFacesDetected
                  : unassignedFaces.length > 0 ? `${t.facesToName} ${unassignedFaces.length}. ${phone ? t.tagTapFace : t.faceDetectionChoose}`
                  : t.detectedFacesNamed}
                </div>
                {phone && <button type="button" onClick={() => { setIsTaggingMode(false); setPendingTag(null); }} className="min-h-[40px] shrink-0 rounded-full bg-sepia-600 px-4 text-sm font-semibold text-on-oxblood">{t.tagPeopleDone}</button>}
              </div>
            )}

            <PhotoStage
                src={activeImage} standIn={photo.thumbnailSource === shownVersion ? photo.thumbnailUrl : undefined} alt="Main view" imageRef={imageRef} language={language}
                className={large || !phone ? 'min-h-0 w-full flex-1' : 'h-[42dvh] w-full landscape:h-[60dvh] md:h-auto md:min-h-0 md:flex-1'}
                contentClassName={isTaggingMode ? 'cursor-crosshair' : ''} onContentClick={handleImageClick}
                holdsPage={large} tapToZoom={!isTaggingMode} {...swipeTargets(navigation, isDeleting || changingImages)}
                tools={zoom => (<>
            <div aria-live="polite" className="w-full shrink-0">
                {savedWithoutDetails === shownVersion && <p className="border-t border-slate-700 bg-slate-900 px-3 py-1.5 text-center text-sm text-slate-100">{t.savedWithoutDetails}</p>}
            </div>
            <div className="flex w-full shrink-0 flex-wrap items-center justify-center gap-1 border-t border-slate-700 bg-slate-900 px-2 py-1.5 sm:gap-2">
                {photo.restoredUrl && <span className="mr-auto px-2 text-xs font-medium text-white max-sm:hidden">{viewOriginal ? t.originalScan : t.restoredByAi}</span>}
                <button 
                    onClick={() => {
                        if (isTaggingMode) setIsTaggingMode(false); else startTagging();
                        setPendingTag(null);
                    }}
                    className={`flex h-10 min-w-10 items-center justify-center gap-2 rounded-full px-2.5 transition-colors ${isTaggingMode ? 'bg-sepia-600 text-on-oxblood' : 'hover:bg-slate-700 text-white'}`}
                    title={t.tagPeopleBtn}
                    aria-label={t.tagPeopleBtn}
                    aria-pressed={isTaggingMode}
                    type="button"
                >
                    <MousePointer2 size={20} />
                    {isTaggingMode && !phone && <span className="text-xs font-bold pr-2">{t.clickFace}</span>}
                </button>

                <button
                    type="button" onClick={() => { onShowFaceTagsChange(!showFaceTags); setNamedTag(null); }} aria-pressed={!showFaceTags}
                    title={showFaceTags ? t.hideFaceTags : t.showFaceTags} aria-label={t.hideFaceTags}
                    className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors ${showFaceTags ? 'hover:bg-slate-700 text-white' : 'bg-sepia-600 text-on-oxblood'}`}
                >
                    {showFaceTags ? <ScanFace size={20} aria-hidden="true" /> : <EyeOff size={20} aria-hidden="true" />}
                </button>

                <div className="mx-1 h-6 w-px bg-slate-700" />

                {photo.restoredUrl && (
                    <button 
                        onClick={() => setViewOriginal(!viewOriginal)}
                        className="flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-slate-700"
                        title={t.toggleOriginal}
                        aria-label={`${t.toggleOriginal}: ${viewOriginal ? t.originalScan : t.restoredByAi}`}
                        type="button"
                    >
                        <ArrowLeftRight size={20} />
                    </button>
                )}
                <DownloadLink
                    href={activeImage} 
                    name={`family-time-box-${photo.id}`}
                    className="flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-slate-700 aria-busy:animate-pulse aria-busy:cursor-progress"
                    title={t.download}
                    details={detailsToSave}
                    detailsIncomplete={can.edit && storageService.fileDetailsUnavailable()}
                    onWithoutDetails={() => setSavedWithoutDetails(shownVersion)}
                >
                    <Download size={20} />
                </DownloadLink>
                {zoom}
                {phone && !isTaggingMode && <button type="button" onClick={() => onToolChange(large ? null : 'large')} aria-label={large ? t.shrinkPhoto : t.enlargePhoto} title={large ? t.shrinkPhoto : t.enlargePhoto}
                  className="flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-slate-700">{large ? <Minimize2 size={20} aria-hidden="true" /> : <Maximize2 size={20} aria-hidden="true" />}</button>}
            </div>
                </>)}
            >
                {showFaceTags && (isTaggingMode || (recognitionResult && activeImage === photo.originalUrl)) && unassignedFaces.map((face, index) => (
                  <button
                    key={face.id} type="button" aria-label={`${t.detectedFace} ${index + 1}`}
                    onClick={event => {
                      event.stopPropagation();
                      startTagging();
                      setNamedTag(null);
                      setPendingTag({ x: face.x + face.width / 2, y: face.y + face.height / 2, detectionId: face.id });
                    }}
                    className={`absolute z-10 rounded bg-cyan-400/5 hover:bg-cyan-400/20 focus:outline-none focus:ring-2 focus:ring-white ${pendingTag?.detectionId === face.id ? 'border-white' : 'border-cyan-400'}`}
                    style={{ left: `${face.x}%`, top: `${face.y}%`, width: `${face.width}%`, height: `${face.height}%`, borderWidth: 'calc(2px / var(--zoom, 1))' }}
                  >
                    {!touch && <span aria-hidden="true" className="absolute bottom-full left-0 origin-bottom-left rounded bg-slate-900/90 px-1 text-xs text-cyan-200" style={{ transform: UNZOOMED }}>{index + 1}</span>}
                  </button>
                ))}
                {/* Existing tags are small dots. The name comes on demand (hover, tap), so it hides nobody else;
                    outside tagging, suggested names wait in the open for someone with a mouse. */}
                {showFaceTags && shownTags.map(tag => {
                  const named = namedTag === tag.id, open = named || (Boolean(tag.aiSuggested) && !isTaggingMode && !touch);
                  return (
                    <div  
                        key={tag.id}
                        className={`absolute h-0 w-0 group hover:z-30 ${named ? 'z-30' : open ? 'z-20' : 'z-10'}`}
                        style={{ left: `${tag.x}%`, top: `${tag.y}%`, transform: UNZOOMED }}
                    >
                         {/* Marker, with room for a finger around it. While faces are being tapped it lets every tap through:
                             phones hand a tap to the nearest button, which would be the neighbour's dot. */}
                         <button type="button" aria-label={`${t.showTagName}: ${directory.tagLabel(tag, photo)}`} aria-expanded={named}
                           onClick={event => { event.stopPropagation(); setNamedTag(named ? null : tag.id); }}
                           className={`absolute flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full ${isTaggingMode ? touch ? 'pointer-events-none h-5 w-5' : 'h-5 w-5' : touch ? 'h-9 w-9' : 'h-6 w-6'}`}>
                           <span aria-hidden="true" className={`rounded-full border-2 shadow-lg transition-transform group-hover:scale-125 ${touch ? 'h-2.5 w-2.5' : 'h-4 w-4'} ${tag.aiSuggested ? 'bg-violet-500/60 border-dashed border-violet-200' : 'bg-sepia-500/50 border-white'}`} />
                         </button>
                         
                         {/* Label, kept inside the photo at its edges */}
                         <div className={`absolute flex items-center gap-2 whitespace-nowrap rounded bg-black/80 px-2 py-1 text-xs text-white transition-opacity ${tag.y > 85 ? 'bottom-3' : 'top-3'} ${tag.aiSuggested ? 'border border-dashed border-violet-400' : ''} ${open ? 'opacity-100' : touch ? 'pointer-events-none opacity-0' : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100'}`}
                           style={{ transform: `translateX(-${Math.max(0, Math.min(100, tag.x))}%)` }}>
                            {directory.tagLabel(tag, photo)}
                            {tag.aiSuggested && <AiSuggestionBadge by={tag.suggestedBy} language={language} compact />}
                            <button aria-label={`${ai.removeFace}: ${directory.tagLabel(tag, photo)}`} type="button" onClick={(e) => { e.stopPropagation(); removeFaceTag(tag.id); }} className={`flex items-center justify-center hover:text-red-400 ${touch ? '-my-1 -mr-2 h-9 w-9' : ''}`}>
                                <X size={touch ? 16 : 10} />
                            </button>
                         </div>
                    </div>
                  );
                })}

                {pendingTag && <div aria-hidden="true" className="absolute z-20 h-0 w-0" style={{ left: `${pendingTag.x}%`, top: `${pendingTag.y}%`, transform: UNZOOMED }}><div className="absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sepia-500 bg-paper" /></div>}
            </PhotoStage>

            {pendingTag && (
              // On a phone it hangs from the top of what the keyboard leaves free; elsewhere it floats over the photo.
              <div className={phone ? 'fixed inset-x-0 z-[70] flex flex-col border-b border-hairline bg-slate-800 p-3 shadow-float' : 'absolute z-40 bottom-24 left-4 right-4 mx-auto max-w-sm rounded border border-hairline shadow-float bg-slate-800 p-3'}
                style={phone ? { top: visible.top, maxHeight: visible.height } : undefined} data-testid="name-face" onClick={event => event.stopPropagation()}>
                <div className="mb-2 flex shrink-0 items-center gap-3">
                  {phone && <FaceCutout src={activeImage} x={pendingTag.x} y={pendingTag.y} face={visibleFaces.find(face => face.id === pendingTag.detectionId)} />}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-white">{t.whoIsThis}</p>
                    {phone && dismissFace}
                  </div>
                  <button type="button" onClick={() => setPendingTag(null)} aria-label={t.cancelTag} className="flex h-10 w-10 shrink-0 items-center justify-center rounded text-slate-300 hover:text-white"><X size={phone ? 22 : 16} /></button>
                </div>
                <PersonPicker key={`${pendingTag.x}-${pendingTag.y}`} people={directory.people} language={language} label={t.whoIsThis} submitLabel={t.tagPerson} onSelect={confirmPendingTag} autoFocus direction={phone ? 'inline' : 'up'} />
                {!phone && dismissFace}
              </div>
            )}
        </div>
        {/* Right: Controls & Metadata */}
        <div hidden={large} className={`${large ? 'hidden' : 'flex'} w-full md:w-[400px] shrink-0 bg-slate-800 p-4 sm:p-6 md:overflow-y-auto flex-col gap-6 border-l border-slate-700`}>
            <div className="sticky top-0 md:-top-6 z-30 -mx-4 -mt-4 border-b border-hairline bg-slate-800 px-4 py-2 sm:-mx-6 sm:-mt-6 sm:px-6">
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

            {removeResult === 'failed' && <p role="alert" className="rounded-lg border border-red-700 bg-red-950/50 p-3 text-sm text-red-200">{t.removeEnhancedFailed}</p>}

            {removeResult === 'done' && !photo.restoredUrl && <p role="status" className="rounded-lg border border-sepia-700 bg-sepia-900/30 p-3 text-sm text-sepia-100">{t.removeEnhancedSuccess}</p>}

            {reviewOthersLeft !== undefined && <ReviewPanel seriesAnswers={seriesAnswers} notice={reviewNotice} photo={photo} items={chosenItems} family={family && { ...family, decide: (...answer) => { onReviewAnswer?.(); return family.decide(...answer); } }} scope={reviewScope(reviewTypes, language, Boolean(suggested))} otherItems={waitingItems.length - chosenItems.length} directory={directory} language={language}
              othersLeft={reviewOthersLeft} onConfirm={confirmReviewItem} onReject={rejectReviewItem} onNext={navigation.onNext} onDone={onClose} />}

            {reviewOthersLeft === undefined && hasAiSuggestions(photo) && <p className="rounded-lg border border-dashed border-violet-500/70 bg-violet-950/30 p-3 text-xs leading-relaxed text-violet-200">{suggestedOnlyBy(photo) ? ai.fromFileHelp : ai.reviewHelp}</p>}

            <EditorSection title={t.sectionWhenWhere}>
            {/* Date */}
            <div className={isAiMetadata(photo, 'dateOfPhoto') ? 'space-y-3 rounded-lg border border-dashed border-violet-500 bg-violet-950/20 p-3' : 'space-y-2'}>
              <PhotoDateField key={photo.id} value={photo.dateOfPhoto} language={language} onChange={date => updateField('dateOfPhoto', date, true)} />
              {photo.dateOfPhoto && !isAiMetadata(photo, 'dateOfPhoto') && <UnconfirmedCheckbox language={language} field={t.dateTaken} checked={Boolean(photo.unconfirmed?.date)} onChange={value => setUnconfirmed('date', value)} />}
              {isAiMetadata(photo, 'dateOfPhoto') && <div className="flex flex-wrap items-center justify-between gap-2"><span className="flex items-center gap-2"><AiSuggestionBadge by={photo.aiMetadata?.dateOfPhoto?.suggestedBy} language={language} />{photo.unconfirmed?.date && <UnconfirmedBadge language={language} compact />}</span>
                <span className="flex items-center gap-4">{rejectLink('dateOfPhoto', t.dateTaken)}<ConfirmSuggestion label={ai.confirmDate} name={ai.confirmDate} unsure={Boolean(photo.unconfirmed?.date)} what={t.dateTaken} language={language} className={confirmLink} onConfirm={certain => confirmAiMetadata('dateOfPhoto', certain)} /></span></div>}
            </div>

            {/* Location */}
            <div className={isAiMetadata(photo, 'location') ? 'space-y-3 rounded-lg border border-dashed border-violet-500 bg-violet-950/20 p-3' : 'space-y-2'}>
                <label className="text-xs uppercase tracking-wider text-slate-500 font-bold">{t.location}</label>
                <div className="relative">
                    <MapPin className="absolute left-3 top-2.5 text-slate-400 pointer-events-none" size={16} />
                    <input 
                        type="text" 
                        value={photo.location || ''}
                        onChange={(e) => updateField('location', e.target.value, true)}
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
                {isAiMetadata(photo, 'location') && <div className="flex flex-wrap items-center justify-between gap-2"><span className="flex items-center gap-2"><AiSuggestionBadge by={photo.aiMetadata?.location?.suggestedBy} language={language} />{photo.unconfirmed?.location && <UnconfirmedBadge language={language} compact />}</span>
                <span className="flex items-center gap-4">{rejectLink('location', t.location)}<ConfirmSuggestion label={ai.confirmPlace} name={ai.confirmPlace} unsure={Boolean(photo.unconfirmed?.location)} what={t.location} language={language} className={confirmLink} onConfirm={certain => confirmAiMetadata('location', certain)} /></span></div>}
            </div>
            </EditorSection>

            <EditorSection title={t.people}>
            {/* People */}
            <div className="space-y-2">
                <div className="flex flex-wrap gap-2 mb-2">
                    {peopleOnPhoto.map(person => { const suggested = aiPersonTag(photo, person, directory.index), label = directory.label(person), unsure = isUnconfirmedPerson(photo, person); return (
                        <span key={person.key} className={`px-2 py-1 rounded text-xs flex flex-wrap items-center gap-1 ${suggested ? 'border border-dashed border-violet-400 bg-violet-950/40 text-violet-100' : unsure ? 'border border-dashed border-oxblood bg-paper text-ink' : 'bg-slate-700 text-slate-200'}`}>
                            <span>{label}</span>
                            {suggested && unsure && <UnconfirmedBadge language={language} compact />}
                            {suggested && <><AiSuggestionBadge by={suggested.suggestedBy} language={language} compact /><ConfirmSuggestion label={ai.confirmName} name={`${ai.confirmName}: ${label}`} unsure={unsure} what={label} language={language} className="ml-1 text-violet-200 underline hover:text-white" onConfirm={certain => confirmAiName(person, certain)} /></>}
                            {!suggested && <button type="button" aria-pressed={unsure} aria-label={`${t.unconfirmed}: ${label}`} title={unsure ? t.markConfirmed : t.markUnconfirmed} onClick={() => togglePersonUnconfirmed(person)}
                              className={unsure ? '' : 'flex h-5 w-5 items-center justify-center rounded-full border border-edge font-semibold text-ink-soft hover:border-oxblood hover:text-oxblood'}>{unsure ? <UnconfirmedBadge language={language} /> : '?'}</button>}
                            <button aria-label={`${t.removePerson}: ${label}`} onClick={() => removePerson(person)} className="hover:text-red-400" type="button"><X size={12}/></button>
                        </span>
                    ); })}
                </div>
                <PersonPicker offered={choosing} people={directory.people} excludedKeys={peopleOnPhoto.map(person => person.key)} language={language} onSelect={addPerson} />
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
                    onChange={(e) => updateField('description', e.target.value, true)}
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
                  {(describedBy && describedBy !== FROM_FILE || photo.aiMetadata?.description?.reason) && <p className="text-xs leading-relaxed text-violet-200" data-testid="description-suggestion-note">
                    {describedBy && describedBy !== FROM_FILE && <>{ai.suggestedBy}: {describedBy}. </>}
                    {photo.aiMetadata?.description?.reason && <>{ai.why}: {photo.aiMetadata.description.reason}</>}
                  </p>}
                  <div className="flex flex-wrap items-center justify-between gap-2"><AiSuggestionBadge by={describedBy} language={language} /><span className="flex items-center gap-4">{rejectLink('description', t.description)}<button type="button" aria-label={ai.confirmDescription} onClick={() => confirmAiMetadata('description')} className="text-xs text-violet-200 underline hover:text-white">{ai.confirmDescription}</button></span></div>
                </div>}
            </div>

            {/* Internal notes */}
            <div className="space-y-2">
                <label htmlFor={notesId} className="text-xs uppercase tracking-wider text-slate-500 font-bold">{t.internalNotes}</label>
                <textarea
                    id={notesId}
                    aria-describedby={`${notesId}-help`}
                    value={photo.notes || ''}
                    onChange={event => updateField('notes', event.target.value, true)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg p-3 text-sm text-slate-200 focus:ring-2 focus:ring-sepia-500 focus:outline-none min-h-[80px] resize-y"
                />
                <p id={`${notesId}-help`} className="text-xs text-slate-400">{t.internalNotesHelp}</p>
            </div>

            <FileDetailsSection photo={photo} language={language} onChange={updateDetail} onAddPerson={addNamed} />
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
                  {match && <button type="button" aria-label={`${t.notThisPerson}: ${matchLabel(match)}`} title={t.notThisPerson} className="ml-auto shrink-0 rounded border border-edge p-1 text-ink-soft hover:text-ink" onClick={() => rejectRecognized(face, match)}><X size={14} aria-hidden="true" /></button>}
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
              disabled={isDeleting || changingImages || isRestoring || isAnalyzing}
              getCurrentPhoto={getCurrentPhoto}
              onJobChange={onSimilarityJobChange}
              onCountChange={setSimilarCount}
              onApply={(field, value) => {
                const current = getCurrentPhoto(photo.id);
                if (current && current.originalUrl === photo.originalUrl && !isChanging()) {
                  updateField(field, value);
                }
              }}
            />

              </div>
            </div>

            <EditorSection title={t.sectionImage}>
              {can.remove && <RotateButtons language={language} onRotate={turns => { void handleRotate(turns); }} busy={rotation === 'running'} problem={rotation === 'failed' ? duplicateTranslations[language].rotateFailed : rotation === 'portraitStays' ? duplicateTranslations[language].portraitStays : undefined} disabled={isRestoring || isAnalyzing} hint={t.rotateHint} />}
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
              presets={restorePresets} onPresetsChange={setRestorePresets}
              disabled={isRestoring}
            />

            {photo.restoredUrl && <div className="space-y-2">
              <button
                type="button" onClick={() => { void handleRemoveRestored(); }}
                disabled={isRestoring}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-600 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isRemoving ? <Loader2 size={16} className="animate-spin" /> : <Undo2 size={16} />}
                {isRemoving ? t.removingEnhanced : t.removeEnhanced}
              </button>
              <p className="text-xs text-slate-400">{t.removeEnhancedHint}</p>
            </div>}

            <div className="space-y-1">
              <label className="flex min-h-[36px] cursor-pointer items-center gap-2 text-sm font-medium text-ink">
                <input type="checkbox" checked={Boolean(photo.needsRescan)} onChange={event => updateField('needsRescan', event.target.checked)} className="h-4 w-4 accent-[var(--oxblood)]" />
                {t.needsRescan}
              </label>
              <p className="text-xs text-slate-400">{duplicateTranslations[language].needsRescanHelp}</p>
            </div>

            <SeparateShots photo={photo} photos={archivePhotos} language={language} onCompareAgain={otherId => onCompareAgain(photo.id, otherId)} />

            <fieldset disabled={isRestoring || isAnalyzing} className="min-w-0 empty:hidden">
              <ScansSection photo={photo} canChange={can.remove} language={language} onShow={id => changeScan(() => scanChange.show(id))} onSeparate={id => changeScan(() => scanChange.separate(id))} onDelete={id => changeScan(() => scanChange.remove(id))} />
            </fieldset>

            {can.remove && <div className="space-y-2">
              <input
                ref={replacementInputRef} type="file" accept="image/*,.tif,.tiff,image/tiff,image/x-tiff"
                aria-label={t.replaceOriginal} className="hidden" disabled={isRestoring || isAnalyzing}
                onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  handleAddScan(file);
                }}
              />
              <button
                type="button" onClick={() => replacementInputRef.current?.click()}
                disabled={isRestoring || isAnalyzing}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-600 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isAddingScan ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
                {isAddingScan ? t.replacingOriginal : t.replaceOriginal}
              </button>
              <p className="text-xs text-slate-400">{t.replaceOriginalHint}</p>
              <ScanProgress change={scanChange} language={language} onRetry={retry => void changeScan(retry)} />
            </div>}
            </EditorSection>

            <HistoryButton family={family} owner={can.managePeople} target={`photo:${photo.id}`} language={language} className="mt-6" />

            {can.remove && <div className="mt-6 space-y-2 border-t-2 border-dashed border-edge pt-6">
              <button
                type="button" onClick={handleDelete} disabled={isDeleting || isRestoring || isAnalyzing}
                className="flex min-h-[36px] items-center gap-2 rounded border border-oxblood bg-transparent px-3 text-sm font-medium text-oxblood hover:bg-oxblood hover:text-on-oxblood disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isDeleting ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                {isDeleting ? t.deletingPhoto : t.deletePhoto}
              </button>
              {(isRestoring || isAnalyzing) && <p className="text-xs text-slate-400">{t.deleteWaitForAI}</p>}
            </div>}
        </div>
        </fieldset>
        {/* Not in the fieldset, which is disabled until this is answered. */}
        {scanChange.question && <ScanQuestionDialog question={scanChange.question.question} language={language} onAnswer={scanChange.question.answer} />}
      </div>
    </div>
  );
};
