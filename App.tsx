
import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Photo, FilterState, ViewMode, Language, FamilyTreeData, FaceRecognitionIndex, QuarterTurns, ScanMatch } from './types';
import { AddToSeriesDialog, BulkEditDialog, DocumentsView, EditSeriesDialog, FamilyTree, PhotoEditor, SettingsModal } from './components/lazyViews';
import { PhotoGallerySkeleton } from './components/PhotoGallerySkeleton';
import { PhotoGallery } from './components/PhotoGallery';
import type { PhotoAiResult, PhotoTool } from './components/PhotoEditor';
import { Slideshow } from './components/Slideshow';
import { ArchiveToolbar } from './components/ArchiveToolbar';
import { useViewportEdge, type PhotoNavigationProps } from './components/PhotoNavigation';
import { UploadZone, UploadProgressPanel, type UploadProgress } from './components/UploadZone';
import { JobsButton, type PhotoSimilarityJob } from './components/JobsButton';
import { translations } from './utils/translations';
import { ArrowLeft, CheckSquare, Copy, FilterX, LayoutGrid, FileText, PlusCircle, Pencil, Play, Settings, RefreshCw, AlertTriangle, GitBranch, LogIn, LogOut, Lock, X } from 'lucide-react';
import { adoptPhoto, applyPhotoChanges, asManualEdit, photoChanges, rebasePhoto, sameValue, type PhotoChange } from './utils/photoChanges';
import { ArchiveNotOpenError, DetailsNotSaved, PhotoChangedElsewhere, storageService, storedAddress, type ArchiveProblem, type PhotoResultDecision } from './services/storageService';
import { currentFirebaseUser, onOtherUser, signInWithGoogle, signOutOfFirebase, isPermissionDenied } from './services/firebaseApp';
import { isRefused, LOCAL_OWNER, onRefusedSave } from './services/members';
import { FamilyTreeError } from './utils/familyTree';
import { NO_PERMISSIONS, permissionsOf, viewedFrom, type Member } from './utils/roles';
import { detailsOfGoneScan, fileTexts, withoutGoneDetails } from './utils/fileSource';
import { loadFileDetails, prepareImageUpload } from './utils/imageUpload';
import { collectArchivePeople } from './utils/people';
import { createPeopleDirectory, idKey, indexPeople, relinker, relinkPersonKey, resolveCorrespondent } from './utils/personDirectory';
import { getFamilyGroups } from './utils/familyRelationships';
import { collectArchiveLocations } from './utils/locations';
import { filterIds, filtersFromIds, uploadFromId, uploadId, type FilterOptions, type UploadTime } from './utils/filterIds';
import { formatRoute, parseRoute, type Route, type SettingsTab } from './utils/route';
import { clearAddress, useAddress } from './hooks/useAddress';
import { AddressLink } from './components/AddressLink';
import type { DocumentPlace } from './components/DocumentsView';
import type { TreePlace } from './components/FamilyTree';
import { emptyFilters, filterArchive, hasFilters, yearSpan } from './utils/archiveFilters';
import { documentTranslations } from './utils/documentTranslations';
import { useDocuments } from './hooks/useDocuments';
import { useFamilyTree } from './hooks/useFamilyTree';
import { useFamilySuggestions, type FamilySuggestionsApi } from './hooks/useFamilySuggestions';
import { FamilySuggestionsButton, SuggestButton } from './components/FamilySuggestions';
import { applyToDocument, applyToPerson, applyToPhoto, TargetGone, type FamilySuggestion } from './utils/familySuggestions';
import { displaySource } from './utils/thumbnails';
import { loadPhotoSort, photoComparator, savePhotoSort, type PhotoSort } from './utils/photoSort';
import { collectSeries, putInSeries, seriesDates, type PhotoSeries } from './utils/photoSeries';
import type { SaveSeries } from './components/SeriesDialogs';
import type { SayOutcome, SeriesAnswers } from './components/SeriesReview';
import { useSeriesSuggestions } from './hooks/useSeriesSuggestions';
import { SeriesDrag } from './components/SeriesDrag';
import { PhotoSortControl } from './components/PhotoSortControl';
import { useBackgroundFaceRecognition } from './hooks/useBackgroundFaceRecognition';
import { useBackgroundPhotoSimilarity } from './hooks/useBackgroundPhotoSimilarity';
import { useDuplicateCheck } from './hooks/useDuplicateCheck';
import { useRetry } from './hooks/useRetry';
import { useAutomaticPhotoSuggestions } from './hooks/useAutomaticPhotoSuggestions';
import type { SuggestionDomains } from './utils/automaticPhotoSuggestions';
import { similaritySourceRevision } from './services/sceneEmbedding';
import { turn } from './utils/restoredFrame';
import { flipMatch, movePortraits, portraitPlace } from './utils/scanPlacement';
import type { JoinChoices } from './utils/joinPhotos';
import type { ScanChanges } from './hooks/useScanChange';
import { applyStoredChanges, putScanIndex, withIndexes, withoutIndexes, type ScanIndex } from './utils/photoIndexes';
import { familyMarks, loadReviewTypes, needsReview, withoutMark, saveReviewTypes, type ReviewType } from './utils/photoReview';
import { useRecognizedFaces } from './hooks/useRecognizedFaces';
import { ReviewButton } from './components/ReviewButton';
import { DuplicatesDialog, JobsPopup } from './components/lazyDialogs';
import { currentPhotoId, matchesToKeep, validCheck, waitingPairs, withoutSeparate, withSeparate, type DuplicatePair } from './utils/duplicatePairs';
import { forgetAddress, openSignInLink, SignInGate, type LinkState } from './components/SignInGate';
import { SelectionBar } from './components/SelectionBar';
import { applyBulkEdit, photoDetails, undoBulkEdit, withTypedBack, type BulkEdit, type PhotoDetails } from './utils/photoDetails';
import { useEscapeKey, usePageScrollLock } from './hooks/useOverlay';
import { AppPartError, loadOnDemand } from './utils/lazyLoad';
import { reloadPage, trackWork } from './utils/unsavedWork';
import { leaveArchive, reloadApp } from './utils/lazyLoad';
import { AiResultUnused, archiveLoaded } from './services/aiRequests';
import { useUnsavedInput } from './hooks/useUnsavedInput';
import { saveTyped, saveWhenLeft } from './utils/typedText';

// Simple UUID generator fallback
const generateId = () => Math.random().toString(36).substr(2, 9);

const VIEW_OF_PAGE = { photos: 'gallery', documents: 'documents', tree: 'tree', upload: 'upload' } as const;
const NO_DOCUMENT: DocumentPlace = { id: null, pageId: '', adding: false };

class PhotoGone extends Error {}
const loadKeptTexts = loadOnDemand(() => import('./utils/keptTexts'));
const loadAutomaticSuggestions = loadOnDemand(() => import('./utils/automaticPhotoSuggestions'));
interface BulkChange { id: string; before: PhotoDetails; after: PhotoDetails }

const App: React.FC = () => {
  const tree = useFamilyTree((before, after) => showStoredTree(before, after));
  const familyTree = tree.stored;
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const familyTreeRef = useRef(familyTree);
  familyTreeRef.current = familyTree;
  const [treeLoadError, setTreeLoadError] = useState(false);
  const loadVersion = useRef(0);
  const openedArchive = useRef<string | null>(null); // the archive of the last load, whether or not it could be read
  const loadedArchive = useRef<string | null>(null); // where photosRef was read from; null while it is not all there
  const renderedArchiveVersion = loadVersion.current;
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [selectedPhoto, setSelectedPhoto] = useState<Photo | null>(null);
  const [photoSequence, setPhotoSequence] = useState<string[]>([]);
  // Review mode: the open photo belongs to a looping queue of photos with something to confirm.
  const [reviewing, setReviewing] = useState(false);
  const [reviewMarks, setReviewMarks] = useState<ReadonlySet<string>>(); // what the family was unsure about when the review began
  const [reviewTypes, setReviewTypes] = useState<readonly ReviewType[]>(loadReviewTypes);
  // Slideshow: the filtered gallery's photo ids when Play was pressed, or null when closed.
  const [presenting, setPresenting] = useState(false); // opened with Play, whichever mode the gallery is in
  const photosRef = useRef(photos);
  photosRef.current = photos;
  // Who opened the archive; nothing is allowed until that is known.
  const [member, setMember] = useState<Member | null>(() => storageService.getSettings().storageType === 'cloud' ? null : LOCAL_OWNER);
  const can = member ? permissionsOf(member.role) : NO_PERMISSIONS;
  const [saveRefused, setSaveRefused] = useState(false);
  useEffect(() => onRefusedSave(() => setSaveRefused(true)), []);
  const [editingChosen, setIsEditing] = useState<boolean>(true);
  const isEditing = can.edit && editingChosen;
  const [openSeriesId, setOpenSeriesId] = useState<string | null>(null);
  const [seriesDialog, setSeriesDialog] = useState<'add' | PhotoSeries | null>(null);
  const galleryPlace = useRef({ scroll: 0, seriesId: '' }); // where to come back to from an open series
  const seriesBackButton = useRef<HTMLButtonElement>(null);
  // Kept here so the choice stays while moving between photos.
  const [showFaceTags, setShowFaceTags] = useState(true);
  const [photoTool, setPhotoTool] = useState<PhotoTool>(null); // goes along from photo to photo
  const navigationEdge = useViewportEdge();
  usePageScrollLock(Boolean(selectedPhoto));
  // Where the address leads (route null: the app's own address), until the archive is there to show it.
  const [linkTo, setLinkTo] = useState<{ route: Route | null; closing: boolean; travelled?: boolean; chosen?: { filters?: boolean; edit?: boolean } } | null>(() => {
    const route = parseRoute(window.location.search);
    return route && { route, closing: false };
  });
  const [opening, setOpening] = useState<Route | null>(null); // the photo of an address, once its filters are applied
  const [linkProblem, setLinkProblem] = useState<null | 'gone' | 'filters' | 'unread'>(null);
  const [viewMode, setViewMode] = useState<ViewMode>(() => linkTo?.route ? VIEW_OF_PAGE[linkTo.route.page] : 'gallery');
  const [documentPlace, setDocumentPlace] = useState<DocumentPlace>(NO_DOCUMENT);
  const [treePlace, setTreePlace] = useState<TreePlace>({});
  const [treeGoal, setTreeGoal] = useState<TreePlace | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const showSettings = settingsTab !== null;
  const [showJobs, setShowJobs] = useState(false);
  const [similarityJob, setSimilarityJob] = useState<PhotoSimilarityJob | null>(null);
  const [isLoading, setIsLoading] = useState(true); // the archive loads on start
  // Cloud search data (face signatures, scene fingerprints) arrives after the gallery; background jobs wait for it.
  const [indexesLoading, setIndexesLoading] = useState(false);
  const [indexesMissing, setIndexesMissing] = useState(false); // they could not be read

  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const [uploadSummary, setUploadSummary] = useState<{ saved: number; failed: number; total: number; incomplete: number } | null>(null);
  // Passing news fades after 4s; what needs someone's attention stays until dismissed (Rieky v2 Toast).
  const uploadNeedsAttention = Boolean(uploadSummary && (uploadSummary.failed || uploadSummary.incomplete));
  useEffect(() => {
    if (!uploadSummary || uploadNeedsAttention) return;
    const timer = setTimeout(() => setUploadSummary(null), 4000);
    return () => clearTimeout(timer);
  }, [uploadSummary]);
  const uploadingRef = useRef(false);
  const [photoSaveErrors, setPhotoSaveErrors] = useState<Record<string, boolean | 'refused'>>({});
  const photoSaveVersions = useRef(new Map<string, number>());
  const committedPhotos = useRef(new Map<string, Photo>());
  const lastUser = useRef<string>(); // the last person who was signed in
  /** Fields being typed in, with the photo as it was before; they are on the page, but not saved yet. */
  const typedPhotos = useRef(new Map<string, { from: Photo; fields: Set<keyof Photo> }>());
  const deletedPhotoIds = useRef(new Set<string>());
  const replacingPhotoIds = useRef(new Set<string>());
  const [photoMutations, setPhotoMutations] = useState(0);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [fsNeeded, setFsNeeded] = useState(false);
  // Cloud archive access: sign-in is required, and the rules may still refuse the account.
  const [cloudGate, setCloudGate] = useState<null | 'signin' | 'denied'>(null);
  const [photoLoadError, setPhotoLoadError] = useState(false);
  const [cloudEmail, setCloudEmail] = useState<string | null>(null);
  const [cloudUser, setCloudUser] = useState<string | null>(null);
  const [signInLink, setSignInLink] = useState<LinkState>(null); // what is wrong with the link the page was opened with
  const [signInError, setSignInError] = useState(false);
  const [archiveProblem, setArchiveProblem] = useState<ArchiveProblem | null>(null);
  const archiveBlocked = fsNeeded || cloudGate !== null || archiveProblem !== null;
  
  // Initialize language from storage service
  const [language, setLanguage] = useState<Language>(storageService.getSettings().language);
  const t = translations[language];

  // Filters
  const [chosenFilters, setFilters] = useState<FilterState>(emptyFilters);
  // A relative may open an editor's address, but does not see which scans are damaged.
  const filters = useMemo(() => chosenFilters.rescan && !can.edit ? { ...chosenFilters, rescan: undefined } : chosenFilters, [chosenFilters, can.edit]);
  const [photoSort, setPhotoSort] = useState<PhotoSort>(loadPhotoSort);
  // Photos of the last import, shown on their own until the reader asks for all photos: undated scans
  // otherwise land after every dated photo, far below the screen.
  const [newUpload, setNewUpload] = useState<UploadTime | null>(null);
  // Comparing likely duplicates; `only`: just the pairs with one of these photos.
  const [comparing, setComparing] = useState<{ only?: ReadonlySet<string> } | null>(null);
  const [freshIds, setFreshIds] = useState<ReadonlySet<string>>(new Set()); // uploaded on this page, and not compared with the archive yet
  const [goneIds, setGoneIds] = useState<ReadonlySet<string>>(new Set()); // deleted elsewhere since the archive was loaded
  // Selecting photos in the gallery, to change them together; null when not selecting.
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(null);
  const [bulkIds, setBulkIds] = useState<string[] | null>(null); // the photos in the open dialog
  const bulkChanges = useRef<BulkChange[]>([]); // what the open dialog has saved so far
  const [newSeries, setNewSeries] = useState<string[] | null>(null); // photos dropped to start a series; otherwise the selected ones
  const [dropWork, setDropWork] = useState<{ left: string[]; total: number; series: PhotoSeries | null; saving: boolean } | null>(null);
  /** Set while the review adds photos to a series; `untouched` are those that somebody else had put in one. */
  const [seriesChoice, setSeriesChoice] = useState<{ leftOut: string[]; start: 'new' | 'existing'; say: SayOutcome; untouched: Set<string> } | null>(null);
  /** `note`: what the review did, or could not save all of; otherwise the message says how many photos changed. */
  const [bulkResult, setBulkResult] = useState<{ total: number; changes: BulkChange[]; state: 'done' | 'undoing' | 'failed' | 'undone'; note?: string; problem?: boolean; step?: string; /** Where the review did it. */ photoId?: string } | null>(null);
  const [documentFilters, setDocumentFilters] = useState<FilterState>(emptyFilters);
  const documents = useDocuments();
  const currentId = useMemo(() => currentPhotoId(photos), [photos]);
  const relatives = useFamilySuggestions((suggestion, certain) => applySuggestion(suggestion, certain), currentId);

  // PWA Install Prompt Listener
  useEffect(() => {
    const handler = (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setDeferredPrompt(null);
      }
    }
  };

  // Load photos from Storage Service
  const loadData = async (linkEmail?: string) => {
    saveTyped();
    const version = ++loadVersion.current;
    loadedArchive.current = null;
    photosRef.current = [];
    committedPhotos.current.clear();
    setPhotos([]);
    setPhotoSaveErrors({}); // the edits they stood for are gone from the page, whether or not the load succeeds
    setSelectedPhoto(null);
    setSelection(null); setBulkIds(null); setBulkResult(null);
    setGoneIds(new Set());
    deletedPhotoIds.current.clear();
    replacingPhotoIds.current.clear();
    setIsLoading(true);
    setIndexesLoading(false); setIndexesMissing(false);
    setPhotoLoadError(false);
    setSaveRefused(false);
    tree.reset();
    setTreeLoadError(false);
    documents.reset();
    relatives.reset();
    try {
        const problem = storageService.openArchive();
        setArchiveProblem(problem);
        setLanguage(storageService.getSettings().language); // the settings may have been read again
        const opened = storageService.archiveKey();
        if (opened !== openedArchive.current) {
          // Names, places and files of the archive before.
          openedArchive.current = opened;
          setMember(null);
          setFilters(emptyFilters); setDocumentFilters(emptyFilters); setUploadErrors([]); setNewUpload(null);
          setDocumentPlace(NO_DOCUMENT); setTreePlace({}); setTreeGoal(null); setOpenSeriesId(null); setOpening(null);
          setComparing(null); setFreshIds(new Set());
        }
        if (problem) {
          setFsNeeded(false); setCloudGate(null); setCloudEmail(null); setCloudUser(null);
          if (problem === 'reload') void reloadApp(storageService.getSettings().language);
          return;
        }
        // If filesystem, we might not be connected yet (e.g. reload)
        const settings = storageService.getSettings();
        if (settings.storageType === 'filesystem' && !await storageService.restoreFileSystem()) {
            setFsNeeded(true);
            setIsLoading(false);
            return;
        } else {
            setFsNeeded(false);
        }
        const cloudConfig = settings.storageType === 'cloud' ? storageService.cloudConfig() : null;
        if (cloudConfig) {
          const address = window.location.search;
          setSignInLink(await openSignInLink(cloudConfig, linkEmail));
          // Signed in with a link: on to where the address led before.
          const before = window.location.search !== address && parseRoute(window.location.search);
          if (before) setLinkTo({ route: before, closing: false });
          const user = await currentFirebaseUser(cloudConfig);
          if (version !== loadVersion.current) return;
          setCloudEmail(user?.email || null);
          setCloudUser(user?.uid || null);
          if (user && lastUser.current && lastUser.current !== user.uid) void loadKeptTexts().then(texts => texts.clearTexts(), () => {}); // signed out in another tab, so nothing was loaded anew
          lastUser.current = user?.uid ?? lastUser.current;
          if (!user) { setCloudGate('signin'); setMember(null); setIsLoading(false); return; }
          setCloudGate(null); // signed in: from here it loads, or says why it cannot
        } else { setCloudEmail(null); setCloudUser(null); }
        const opener = await storageService.loadMember();
        if (version !== loadVersion.current) return;
        setMember(opener);
        setCloudGate(opener ? null : 'denied');
        if (!opener) return;
        const { edit } = permissionsOf(opener.role); // what only editors use is refused to others

        // On its own: documents that cannot be read must not hold up or hide the photos.
        void documents.load();
        void relatives.load(opener);
        const archive = storageService.archiveKey(); // reading fails if another one is opened meanwhile
        const [photoResult, treeResult, suggestionResult, aiSettingsResult] = await Promise.allSettled([
          storageService.loadPhotos(), storageService.loadFamilyTree(), edit ? storageService.loadTreeSuggestions() : null, edit ? storageService.loadSharedAiSettings() : null,
        ]);
        if (version !== loadVersion.current) return;
        if (photoResult.status === 'fulfilled') {
          photosRef.current = photoResult.value;
          loadedArchive.current = archive;
          committedPhotos.current = new Map(photoResult.value.map(photo => [photo.id, photo]));
          setPhotos(photoResult.value);
          if (edit) void loadPhotoIndexes(version);
          if (edit) void storageService.backfillThumbnails(photoResult.value, prepared => {
            if (version !== loadVersion.current || deletedPhotoIds.current.has(prepared.id)) return;
            setPhotos(current => current.map(photo => photo.id === prepared.id && displaySource(photo) === displaySource(prepared)
              ? { ...photo, thumbnailUrl: prepared.thumbnailUrl, thumbnailSource: prepared.thumbnailSource } : photo));
          }, () => version !== loadVersion.current);
        }
        else {
          setPhotos([]); console.error('Failed to load photos', photoResult.reason);
          if (isPermissionDenied(photoResult.reason)) setCloudGate('denied');
          else setPhotoLoadError(true); // must not look like an empty archive
        }
        // Suggestions are optional: failing to read them must not hide the tree.
        if (treeResult.status === 'fulfilled') tree.loaded(treeResult.value, suggestionResult.status === 'fulfilled' ? suggestionResult.value?.suggestions ?? null : null, archive);
        else { setTreeLoadError(true); console.error('Failed to load family tree', treeResult.reason); }
        // Without the shared AI keys everything but captions and restoration still works.
        if (aiSettingsResult.status === 'rejected') console.error('Failed to load the shared AI settings', aiSettingsResult.reason);
        if (suggestionResult.status === 'rejected') console.error('Failed to load family tree suggestions', suggestionResult.reason);
    } catch (e) {
        console.error("Failed to load photos", e);
        if (version === loadVersion.current) setPhotoLoadError(true);
    } finally {
        if (version === loadVersion.current) setIsLoading(false);
    }
  };

  // Which load of the archive still lacks its search data, while nothing is reading it.
  const indexesWanted = useRef<number | null>(null);
  const retryIndexes = () => { if (indexesWanted.current !== null && indexesWanted.current === loadVersion.current) void loadPhotoIndexes(loadVersion.current); };
  const indexesRetry = useRetry(retryIndexes);
  // The gallery is already on screen; merge the search data into it as it arrives.
  const loadPhotoIndexes = async (version: number) => {
    indexesWanted.current = null;
    setIndexesLoading(true);
    try {
      const indexes = await storageService.loadPhotoIndexes();
      if (version !== loadVersion.current) return;
      setIndexesMissing(false);
      indexesRetry.reset();
      if (!indexes?.size) return;
      const merge = (photo: Photo): Photo => {
        const index = indexes.get(photo.id);
        return index && photo.originalUrl === index.originalUrl ? withIndexes(photo, index.indexes) : photo;
      };
      photosRef.current = photosRef.current.map(merge);
      for (const [id, photo] of committedPhotos.current) committedPhotos.current.set(id, merge(photo));
      setPhotos(current => current.map(merge));
      setSelectedPhoto(current => current ? merge(current) : current);
    } catch (error) {
      console.error('Failed to load photo search data', error);
      if (version === loadVersion.current) {
        setIndexesMissing(true);
        indexesWanted.current = version;
        if (!isPermissionDenied(error)) indexesRetry.later();
      }
    } finally {
      if (version === loadVersion.current) setIndexesLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    return () => { ++loadVersion.current; };
  }, []);

  const handleSignIn = async () => {
    const config = storageService.cloudConfig();
    if (!config) return;
    setSignInError(false);
    try { await signInWithGoogle(config); forgetAddress(); }
    catch (error) { console.error('Sign-in failed', error); setSignInError(true); return; }
    loadData();
  };

  const handleSignOut = async () => {
    const config = storageService.cloudConfig();
    if (!await leaveArchive(language, async () => { if (config) await signOutOfFirebase(config); clearAddress(); forgetAddress(); })) return;
    // The next person starts on the first page, not where this one was.
    openedArchive.current = null;
    setLinkTo(null); setLinkProblem(null); setViewMode('gallery'); setIsEditing(true);
    loadData();
  };
  // Their place in the tree is where they see everything from.
  const checkDelete = async (personId: string) => {
    if ((await storageService.listMembers()).some(item => item.personId === personId)) throw new FamilyTreeError('hasAccess');
  };
  // Someone else signed in in another tab: what is on this page, saved or not, is not theirs.
  useEffect(() => {
    const config = cloudUser && storageService.cloudConfig();
    return config ? onOtherUser(config, cloudUser, () => { clearAddress(); reloadPage(); }) : undefined;
  }, [cloudUser]);

  const handleReconnectDrive = async () => {
      const success = await storageService.reconnectFileSystem();
      if (success) {
          setFsNeeded(false);
          loadData();
      }
  };

  const handleLanguageChange = (lang: Language) => {
      setLanguage(lang);
      const currentSettings = storageService.getSettings();
      storageService.saveSettings({ ...currentSettings, language: lang });
  };

  const handleSettingsClosed = () => {
      setSettingsTab(null);
      loadData();
      setLanguage(storageService.getSettings().language);
  };

  const handleFileUpload = (files: FileList) => trackWork(async () => {
    if (uploadingRef.current || isLoading || files.length === 0) return;
    const selectedFiles = Array.from(files);
    const automatic = storageService.getSettings().suggestionMode === 'automatic';
    // Lock synchronously so two drop events cannot start competing batches.
    uploadingRef.current = true;
    setIsLoading(true);
    setUploadErrors([]);
    setUploadSummary(null);
    const failures: string[] = [];
    let imported = 0, incomplete = 0;
    let upload: UploadTime | null = null;
    setUploadProgress({ total: selectedFiles.length, completed: 0, saved: 0, failed: 0, currentFile: selectedFiles[0].name, phase: 'reading' });
    try {
      for (const [index, file] of selectedFiles.entries()) {
        let stage: 'conversion' | 'storage' = 'conversion';
        setUploadProgress({ total: selectedFiles.length, completed: index, saved: imported, failed: failures.length, currentFile: file.name, phase: 'reading' });
        try {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          const prepared = await prepareImageUpload(file, phase => setUploadProgress(current => current && ({ ...current, phase })));
          stage = 'storage';
          setUploadProgress(current => current && ({ ...current, phase: 'saving' }));
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          const id = generateId(), uploadDate = Date.now();
          await storageService.savePhoto({
            id, originalUrl: prepared.dataUrl, fileName: prepared.fileName,
            uploadDate, description: '', people: [], tags: [], faceTags: [], dateOfPhoto: prepared.dateOfPhoto || '', isRestoring: false,
            ...(automatic ? { autoSuggestions: { faces: true, metadata: true } } : {}),
            ...(prepared.details ? (await loadFileDetails()).newPhotoFrom(id, prepared.details, automatic) : {}),
            ...(prepared.brokenOff ? { needsRescan: true } : {}),
          });
          imported++;
          setFreshIds(current => new Set([...current, id]));
          if (prepared.brokenOff) incomplete++;
          upload = { from: Math.min(upload?.from ?? uploadDate, uploadDate), to: Math.max(upload?.to ?? uploadDate, uploadDate) };
        } catch (error) {
          console.error('Photo import failed', file.name, error);
          const name = (error as { name?: string })?.name;
          const reason = error instanceof AppPartError ? `${t.partFailed} ${t.partFailedHelp}` : stage === 'conversion' ? t.uploadConvertFailed
            : name === 'QuotaExceededError' ? t.uploadStorageFull
            : name === 'NotAllowedError' || name === 'SecurityError' ? t.uploadPermissionDenied : t.uploadFailed;
          failures.push(`${file.name}: ${reason}`);
        }
        setUploadProgress(current => current && ({ ...current, completed: index + 1, saved: imported, failed: failures.length }));
      }
      if (imported > 0) {
        setUploadProgress(current => current && ({ ...current, currentFile: '', phase: 'refreshing' }));
        // Filters set before the import would hide photos that have no details yet.
        setFilters(emptyFilters);
        setNewUpload(upload);
        setOpenSeriesId(null);
        await loadData();
        setViewMode('gallery');
        window.scrollTo(0, 0);
      }
    } finally {
      setUploadErrors(failures);
      setUploadSummary({ saved: imported, failed: failures.length, total: selectedFiles.length, incomplete });
      setUploadProgress(null);
      setIsLoading(false);
      uploadingRef.current = false;
    }
  });

  /** `typing`: the page shows it at once, but it is saved when the field is left. Returns whether it was saved, nothing while it is typed. */
  const handlePhotoUpdate = async (updated: Photo, typing = false): Promise<boolean | void> => {
    if (deletedPhotoIds.current.has(updated.id) || replacingPhotoIds.current.has(updated.id)) return;
    if (!typing) saveTyped();
    const previous = photosRef.current.find(photo => photo.id === updated.id);
    if (previous && previous.originalUrl === updated.originalUrl) {
      updated = asManualEdit(previous, { ...updated, originalRevision: previous.originalRevision, similarityIndex: previous.similarityIndex, duplicateCheck: previous.duplicateCheck });
    }
    const began = typing && typedPhotos.current.get(updated.id)?.from;
    if (began) updated = withTypedBack(updated, began);
    if (previous && displaySource(previous) !== displaySource(updated)) {
      updated = { ...updated, thumbnailUrl: undefined, thumbnailSource: undefined };
    }
    photoSaveVersions.current.set(updated.id, (photoSaveVersions.current.get(updated.id) || 0) + 1);
    setPhotoSaveErrors(current => ({ ...current, [updated.id]: false }));
    photosRef.current = photosRef.current.map(p => p.id === updated.id ? updated : p);
    setPhotos(prev => prev.map(p => p.id === updated.id ? updated : p));
    setSelectedPhoto(current => current?.id === updated.id ? updated : current);
    if (!typing || !previous) return storePhotoEdit(updated, previous);
    const typed = typedPhotos.current.get(updated.id) ?? { from: previous, fields: new Set<keyof Photo>() };
    for (const field of new Set([...Object.keys(previous), ...Object.keys(updated)]) as Set<keyof Photo>) if (previous[field] !== updated[field]) typed.fields.add(field);
    typedPhotos.current.set(updated.id, typed);
    saveWhenLeft(`photo:${updated.id}`, () => {
      typedPhotos.current.delete(updated.id);
      const current = getCurrentPhoto(updated.id);
      const fields = [...typed.fields].filter(field => current?.[field] !== typed.from[field]);
      // Only what was typed counts as edited, not what the photo got from elsewhere meanwhile.
      if (current && fields.length) void storePhotoEdit(current, { ...current, ...Object.fromEntries(fields.map(field => [field, typed.from[field]])) });
    });
  };

  /** Saves what is in `updated`, which the page already shows, but not in `previous`. */
  const storePhotoEdit = async (updated: Photo, previous: Photo | undefined) => {
    const committedBaseline = committedPhotos.current.get(updated.id) || previous;
    const archiveVersion = loadVersion.current, version = photoSaveVersions.current.get(updated.id);
    try {
        const saved = await trackWork(() => storageService.savePhoto(updated, previous ?? updated, committedBaseline));
        const sourceIsCurrent = archiveVersion === loadVersion.current && getCurrentPhoto(updated.id)?.originalUrl === updated.originalUrl;
        // A later optimistic edit may already be queued. Keep the last committed
        // baseline current without discarding any unsaved fields from that edit.
        if (saved && sourceIsCurrent) committedPhotos.current.set(updated.id, saved);
        if (sourceIsCurrent && version === photoSaveVersions.current.get(updated.id)) {
          if (saved) {
            photosRef.current = photosRef.current.map(photo => photo.id === updated.id ? saved : photo);
            setPhotos(current => current.map(photo => photo.id === updated.id ? saved : photo));
            setSelectedPhoto(current => current?.id === updated.id ? saved : current);
          }
          setPhotoSaveErrors(current => ({ ...current, [updated.id]: false }));
        }
        return true;
    } catch (e) {
        console.error("Failed to save update", e);
        if (e instanceof DetailsNotSaved && e.photo && archiveVersion === loadVersion.current) committedPhotos.current.set(updated.id, e.photo); // the rest is saved
        if (archiveVersion === loadVersion.current && version === photoSaveVersions.current.get(updated.id) && getCurrentPhoto(updated.id)?.originalUrl === updated.originalUrl) {
          const refused = isRefused(e), stored = committedPhotos.current.get(updated.id);
          if (refused && stored) {
            photosRef.current = photosRef.current.map(photo => photo.id === stored.id ? stored : photo);
            setPhotos(current => current.map(photo => photo.id === stored.id ? stored : photo));
            setSelectedPhoto(current => current?.id === stored.id ? stored : current);
          }
          setPhotoSaveErrors(current => ({ ...current, [updated.id]: refused ? 'refused' : true }));
        }
        if (e instanceof PhotoChangedElsewhere) {
          await refreshPhoto(updated.id); // clears the error when only details of a scan that is gone could not be saved
          const stored = committedPhotos.current.get(updated.id), current = getCurrentPhoto(updated.id);
          if (archiveVersion === loadVersion.current && version === photoSaveVersions.current.get(updated.id) && stored && current && photoChanges(stored, current).length) setPhotoSaveErrors(errors => ({ ...errors, [updated.id]: true }));
        }
        return false;
    }
  };

  // An AI result can arrive much later. It goes into the photo it was ordered for as that is stored by then; what
  // the family changed meanwhile, here or on another device, wins, and the result stays with the request.
  const handleAiResult = async (archive: string, source: Photo, result: PhotoAiResult) => {
    const typedHere = () => 'description' in result && (getCurrentPhoto(source.id) || source).description !== source.description;
    const decide: PhotoResultDecision = (stored, images) => {
      if (!stored) throw new AiResultUnused('gone');
      if (similaritySourceRevision(stored) !== similaritySourceRevision(source)) throw new AiResultUnused('replaced');
      if (!('description' in result)) {
        if (storedAddress(stored.restoredUrl) !== storedAddress(source.restoredUrl)) throw new AiResultUnused('newer');
        return { ...stored, ...images, restoredFrame: result.restoredFrame, isRestoring: false };
      }
      if (typedHere()) throw new AiResultUnused('edited here');
      if (stored.description === result.description) return stored; // saved by an earlier attempt whose answer was lost
      if ((stored.description || '') !== (source.description || '')) throw new AiResultUnused('edited');
      return asManualEdit(stored, { ...stored, description: result.description,
        location: (stored.location || '') === (source.location || '') ? result.location || stored.location : stored.location });
    };
    for (;;) {
      await archiveLoaded(archive, () => loadedArchive.current === archive && !replacingPhotoIds.current.has(source.id));
      try {
        const changes = await storageService.saveAiResult(archive, source.id, 'restoredUrl' in result ? result.restoredUrl : null, decide);
        if (loadedArchive.current !== archive) return; // it is loaded with the rest
        const committed = committedPhotos.current.get(source.id);
        if (committed) committedPhotos.current.set(source.id, applyStoredChanges(committed, changes));
        // Typed while the result was being written: that is saved next, on top of it.
        const late = typedHere();
        const merge = (photo: Photo) => photo.id === source.id ? applyStoredChanges(photo, changes.filter(({ path: [field] }) =>
          !(late && field === 'description') && !(field === 'location' && photo.location !== source.location))) : photo;
        photosRef.current = photosRef.current.map(merge);
        setPhotos(current => current.map(merge));
        setSelectedPhoto(current => current && merge(current));
        if (!changes.length) void refreshPhoto(source.id);
        if (late) throw new AiResultUnused('edited here');
        return;
      } catch (error) {
        if (error instanceof ArchiveNotOpenError) continue;
        if (error instanceof AiResultUnused) void refreshPhoto(source.id);
        throw error;
      }
    }
  };

  /** Shows what was changed in the stored photos. */
  const showChanges = (changes: Map<string, PhotoChange[]>) => {
    const merge = (photo: Photo) => changes.has(photo.id) ? applyStoredChanges(photo, changes.get(photo.id)!) : photo;
    for (const id of changes.keys()) { const committed = committedPhotos.current.get(id); if (committed) committedPhotos.current.set(id, merge(committed)); }
    photosRef.current = photosRef.current.map(merge);
    setPhotos(current => current.map(merge));
    setSelectedPhoto(current => current && merge(current));
  };

  /**
   * Changes the stored photos one after another, for edits of many photos at once. It stops at the first one that
   * cannot be saved; `left` are the photos it did not get to, `failure` why. Photos deleted meanwhile are passed over.
   */
  const changePhotos = (ids: string[], change: (stored: Photo) => Photo, onProgress: (done: number) => void) => trackWork(async () => {
    const archive = loadedArchive.current;
    const saved: BulkChange[] = [];
    const changes = new Map<string, PhotoChange[]>();
    let left: string[] = [], failure: unknown;
    setPhotoMutations(count => count + 1);
    for (const [position, id] of ids.entries()) {
      let before: PhotoDetails | null = null, after: PhotoDetails | null = null;
      try {
        if (!archive) throw new ArchiveNotOpenError('The archive is not loaded.');
        const written = await storageService.changePhoto(archive, id, stored => {
          if (!stored) throw new PhotoGone();
          const next = change(stored);
          before = photoDetails(stored); after = photoDetails(next);
          return next;
        });
        if (written.length) { changes.set(id, written); saved.push({ id, before: before!, after: after! }); }
      } catch (error) {
        if (!(error instanceof PhotoGone)) {
          console.error('Failed to change photos', error);
          left = ids.slice(position);
          failure = error;
          break;
        }
      }
      onProgress(position + 1);
    }
    if (loadedArchive.current === archive) showChanges(changes);
    setPhotoMutations(count => count - 1);
    return { saved, left, failure };
  });
  /** Saves what a relative suggested, the way an edit by hand is saved. Fails when it was not saved. */
  const applySuggestion = async (suggestion: FamilySuggestion, certain: boolean) => {
    if (suggestion.kind === 'photo') {
      // The person may have been renamed since, or be gone from the tree.
      const person = familyTree?.people.find(item => item.id === suggestion.personId);
      const current = { ...suggestion, personId: person?.id, value: person?.name ?? suggestion.value };
      let found = false;
      const { left, failure } = await changePhotos([currentPhotoId(photosRef.current)(suggestion.targetId)], stored => { found = true; return asManualEdit(stored, applyToPhoto(stored, current, { certain, index: directory.index })); }, () => {});
      if (left.length) throw failure;
      if (!found) throw new TargetGone();
      const { field } = suggestion, id = currentPhotoId(photosRef.current)(suggestion.targetId);
      if (suggestion.unsure && !certain && (field === 'date' || field === 'location')) setReviewMarks(marks => withoutMark(marks, id, field === 'date' ? 'dateOfPhoto' : field));
    } else if (suggestion.kind === 'document') {
      try { await documents.updateStored(suggestion.targetId, document => applyToDocument(document, suggestion, certain)); }
      catch (error) { throw (error as { cause?: { code?: string } }).cause?.code === 'not-found' ? new TargetGone() : error; }
    }
    else await tree.save(applyToPerson(tree.shown!, suggestion), tree.shown!);
  };
  const saveSeparate = async ({ first, second }: DuplicatePair) => {
    const { saved, left, failure } = await changePhotos([first.id], stored => withSeparate(stored, second.id), () => {});
    if (left.length) throw failure;
    if (!saved.length) await checkPair({ first, second }); // deleted meanwhile, or somebody else decided the same
  };
  const compareAgain = async (id: string, otherId: string) => {
    const currentId = currentPhotoId(photosRef.current);
    for (const [from, to] of [[id, otherId], [otherId, id]]) {
      const { left, failure } = await changePhotos([from], stored => (stored.separateFrom ?? []).filter(item => currentId(item) === to).reduce((photo, item) => withoutSeparate(photo, item), stored), () => {});
      if (left.length) throw failure;
    }
  };
  const openBulkEdit = () => {
    if (!selectedPhotos.length) return;
    bulkChanges.current = [];
    setBulkResult(null);
    setBulkIds(selectedPhotos.map(photo => photo.id));
  };
  const saveBulkEdit = async (ids: string[], edit: BulkEdit, onProgress: (done: number) => void) => {
    const { saved, left } = await changePhotos(ids, stored => asManualEdit(stored, applyBulkEdit(stored, edit)), onProgress);
    bulkChanges.current.push(...saved);
    setSelection(left.length ? new Set(left) : null);
    return left;
  };
  const openSeriesDialog = (dialog: 'add' | PhotoSeries) => { setDropWork(null); bulkChanges.current = []; setBulkResult(null); setSeriesDialog(dialog); };
  const saveSeries: SaveSeries = async (ids, change, onProgress) => {
    const { saved, left } = await changePhotos(ids, change, onProgress);
    bulkChanges.current.push(...saved);
    if (seriesChoice) {
      const untouched = ids.filter(id => !left.includes(id) && !saved.some(item => item.id === id));
      for (const id of untouched) seriesChoice.untouched.add(id);
      await Promise.all(untouched.map(refreshPhoto));
      return left;
    }
    if (seriesDialog === 'add') setSelection(current => current && left.length ? new Set(left) : null);
    return left;
  };
  const closeBulkEdit = () => {
    setBulkIds(null);
    setSeriesDialog(null);
    setNewSeries(null);
    setSeriesChoice(null);
    const changes = bulkChanges.current;
    if (seriesChoice) {
      const note = seriesChoice.say({ saved: changes.map(({ id }) => id), untouched: [...seriesChoice.untouched], failed: 0, series: changes.find(({ after }) => after.series)?.after.series?.name });
      if (note) setBulkResult({ total: changes.length, changes, state: 'done', note, photoId: selectedPhoto?.id });
    } else if (changes.length) setBulkResult({ total: changes.length, changes, state: 'done' });
  };
  const movePhotos = async (ids: string[], total: number, series: PhotoSeries | null) => {
    setDropWork({ left: ids, total, series, saving: true });
    const { saved, left } = await changePhotos(ids, stored => putInSeries(stored, series), () => {});
    bulkChanges.current.push(...saved);
    setSelection(current => current && (left.length ? new Set(left) : null));
    if (left.length) return setDropWork({ left, total, series, saving: false });
    setDropWork(null);
    closeBulkEdit();
  };
  const dropPhotos = (ids: string[], series: PhotoSeries | null) => {
    const moving = photos.filter(photo => ids.includes(photo.id) && putInSeries(photo, series) !== photo).map(photo => photo.id);
    if (!moving.length) return;
    bulkChanges.current = [];
    setBulkResult(null);
    void movePhotos(moving, moving.length, series);
  };
  // The answers of the review about series.
  const seriesAnswers: SeriesAnswers = {
    undoing: bulkResult?.state === 'undoing',
    save: async (step, ids, change, say) => {
      const photoId = selectedPhoto?.id;
      saveTyped();
      // What an earlier try of the same saved can still be undone.
      const earlier = bulkResult?.problem && bulkResult.step === step && bulkResult.state !== 'undone' ? bulkResult : null;
      setBulkResult(null);
      const { saved, left } = await changePhotos(ids, stored => asManualEdit(stored, change(stored)), () => {});
      const untouched = ids.filter(id => !left.includes(id) && !saved.some(item => item.id === id)), all = new Map<string, BulkChange>(earlier?.changes.map(item => [item.id, item]));
      for (const item of saved) all.set(item.id, { ...item, before: all.get(item.id)?.before ?? item.before });
      const changes = [...all.values()], note = say({ saved: [...all.keys()], untouched: untouched.filter(id => !all.has(id)), failed: left.length });
      if (note) setBulkResult({ total: changes.length, changes, state: 'done', note, problem: left.length > 0, step, photoId });
      // Somebody else was faster: show what they did.
      await Promise.all(untouched.map(refreshPhoto));
    },
    choose: (ids, leftOut, start, say) => { saveTyped(); bulkChanges.current = []; setNewSeries(ids); setSeriesChoice({ leftOut, start, say, untouched: new Set() }); setSeriesDialog('add'); },
  };
  /** On another photo it would seem to be about that one, unless it is a failure, which has to be seen. */
  const showReviewNotice = bulkResult && (bulkResult.photoId === selectedPhoto?.id || bulkResult.state === 'failed' || bulkResult.state === 'done' && bulkResult.problem);
  /** Something else was answered on the photo. */
  const endReviewNotice = () => setBulkResult(current => current && (current.state === 'undone' || current.state === 'done' && !current.problem) ? null : current);
  const undoBulk = async () => {
    if (!bulkResult) return;
    setBulkResult({ ...bulkResult, state: 'undoing' });
    const known = new Map<string, BulkChange>(bulkResult.changes.map(item => [item.id, item]));
    const { left } = await changePhotos([...known.keys()], stored => { const { before, after } = known.get(stored.id)!; return undoBulkEdit(stored, before, after); }, () => {});
    setBulkResult(current => current && (left.length ? { ...current, state: 'failed', changes: left.map(id => known.get(id)!) } : { ...current, state: 'undone', changes: [] }));
  };
  useEffect(() => {
    if (bulkResult?.state !== 'undone') return;
    const timer = setTimeout(() => setBulkResult(null), 4000);
    return () => clearTimeout(timer);
  }, [bulkResult]);
  useEffect(() => { if (!isEditing) setSelection(null); }, [isEditing]); // selecting is for editing

  const handleFaceIndexSave = async (source: Photo, index: FaceRecognitionIndex | null) => {
    if (renderedArchiveVersion !== loadVersion.current) throw new Error('Archive changed during recognition');
    const before = getCurrentPhoto(source.id);
    if (!before || before.originalUrl !== source.originalUrl) throw new Error('Photo changed during recognition');
    await storageService.saveFaceRecognition(source, index);
    if (renderedArchiveVersion !== loadVersion.current) return;
    const current = getCurrentPhoto(source.id);
    if (!current || current.originalUrl !== source.originalUrl) return;
    const merge = (photo: Photo): Photo => {
      if (photo.id !== source.id || photo.originalUrl !== source.originalUrl) return photo;
      const next = { ...photo };
      if (index) next.faceRecognition = index; else delete next.faceRecognition;
      return next;
    };
    photosRef.current = photosRef.current.map(merge);
    setPhotos(photos => photos.map(merge));
    setSelectedPhoto(photo => photo ? merge(photo) : photo);
  };

  /** Nothing else edits these photos or saves an old record of them while `work` changes them. It gets them as they are now. */
  const guardPhotos = async <T,>(ids: string[], work: (photos: Photo[]) => Promise<T>): Promise<T> => {
    const current = ids.map(getCurrentPhoto);
    if (!current.every((photo): photo is Photo => Boolean(photo))) throw new Error('Photo unavailable');
    for (const id of ids) {
      replacingPhotoIds.current.add(id);
      photoSaveVersions.current.set(id, (photoSaveVersions.current.get(id) || 0) + 1);
    }
    setPhotoMutations(count => count + 1);
    try { return await work(current); }
    finally {
      for (const id of ids) replacingPhotoIds.current.delete(id);
      setPhotoMutations(count => count - 1);
    }
  };
  const revokePictures = (photo: Photo | undefined, used?: Photo) => {
    const addresses = (item?: Photo) => [item?.originalUrl, item?.restoredUrl, item?.thumbnailUrl];
    for (const source of addresses(photo)) if (source?.startsWith('blob:') && !addresses(used).includes(source)) URL.revokeObjectURL(source);
  };
  /** Shows what was saved in place of `before`. */
  const showSaved = (before: Photo, saved: Photo) => {
    const put = (photo: Photo) => photo.id === saved.id ? saved : photo;
    committedPhotos.current.set(saved.id, saved);
    photosRef.current = photosRef.current.map(put);
    setPhotoSaveErrors(errors => ({ ...errors, [saved.id]: false }));
    setPhotos(photos => photos.map(put));
    setSelectedPhoto(photo => photo && put(photo));
    revokePictures(before, saved);
  };
  /** `make` saves the photo with other images or scans and returns it. `known`: how the page knows it as stored; what differs is not saved yet. */
  const changeImages = (id: string, make: (photo: Photo, known?: Photo) => Promise<Photo>) => guardPhotos([id], async ([current]) => {
    const archiveVersion = loadVersion.current;
    const saved = await make(current, committedPhotos.current.get(id));
    // Publish the new image only after it and its metadata have committed.
    if (archiveVersion === loadVersion.current) showSaved(current, saved);
    return { before: current, saved };
  });

  /** Family tree portraits cut from a photo keep showing the same face. */
  const savePortraits = async (fromId: string, toId: string, move: Parameters<typeof movePortraits>[3]) => {
    const before = treeRef.current.shown;
    return before ? treeRef.current.save(movePortraits(before, fromId, toId, move), before) : 'stored';
  };
  /** The same after a photo got another picture. False: a portrait could not be moved along, which the owner has to know. */
  const portraitsFollow = (id: string, move: Parameters<typeof movePortraits>[3]) => savePortraits(id, id, move).then(() => true, error => {
    console.error('Could not move the family tree portraits.', error);
    return false;
  });
  /** Before `removedId` is deleted. An edit that only waits on this page may still be lost, and an earlier try may have left one. */
  const portraitsJoined = async (removedId: string, keptId: string, move: Parameters<typeof movePortraits>[3]) => {
    const saved = await savePortraits(removedId, keptId, move);
    const tree = treeRef.current.storedNow(); // null while it is loaded again: then nobody knows. An archive without a tree has an empty one.
    if (saved === 'waiting' || !tree || tree.people.some(person => person.avatarPhotoId === removedId)) throw new Error('The family tree does not have the portraits yet.');
  };

  const handleRotatePhoto = async (id: string, turns: QuarterTurns) => {
    try { await changeImages(id, (photo, known) => storageService.rotatePhoto(photo, turns, known)); }
    catch (error) {
      await refreshPhoto(id);
      throw error;
    }
    return portraitsFollow(id, point => turn(point, turns));
  };

  /** `source` is the photo the owner saw and answered about. */
  const changeScans = async (source: Photo, make: (archive: string, photo: Photo, known?: Photo) => Promise<Photo>) => {
    const archive = loadedArchive.current;
    if (!archive) throw new ArchiveNotOpenError('No archive is open.');
    try {
      return await changeImages(source.id, (photo, known) => {
        if ((['originalUrl', 'otherScans', 'faceTags', 'rejectedFaces'] as const).some(field => !sameValue(photo[field], source[field]))) throw new PhotoChangedElsewhere();
        return make(archive, photo, known);
      });
    } catch (error) {
      await refreshPhoto(source.id);
      throw error;
    }
  };
  const showOtherScan = async (source: Photo, match: ScanMatch | null, make: Parameters<typeof changeScans>[1]) => {
    const { before, saved } = await changeScans(source, make);
    return portraitsFollow(source.id, portraitPlace(before, saved, match, 'first'));
  };
  const scanChanges: ScanChanges = {
    add: (source, picture, match, options) => showOtherScan(source, match, (archive, photo, known) => storageService.addScan(archive, photo, picture, match, options, known)),
    show: (source, scanId, match, options) => showOtherScan(source, match, (archive, photo, known) => storageService.showScan(archive, photo, scanId, match, options, known)),
    separate: async (source, scanId, match) => {
      const version = loadVersion.current;
      await changeScans(source, async (archive, stored, known) => {
        const { photo, separate } = await storageService.separateScan(archive, stored, scanId, generateId(), match, known);
        if (version === loadVersion.current) {
          committedPhotos.current.set(separate.id, separate);
          const add = (photos: Photo[]) => [...photos.filter(({ id }) => id !== separate.id), separate];
          photosRef.current = add(photosRef.current);
          setPhotos(add);
        }
        return photo;
      });
    },
    remove: async (source, scanId) => { await changeScans(source, (archive, photo, known) => storageService.deleteScan(archive, photo, scanId, known)); },
  };

  /** `pair` as the owner saw it: if one of them is not that any more, nothing is joined. */
  const handleJoin = ({ first, second, match }: DuplicatePair, keptId: string, choices: JoinChoices) => trackWork(async () => {
    const archive = loadedArchive.current, version = loadVersion.current, keepsFirst = keptId === first.id;
    const seen = keepsFirst ? [first, second] : [second, first], keptMatch = keepsFirst || !match ? match : flipMatch(match);
    if (!archive || !treeRef.current.shown) throw new Error('The archive is not loaded.');
    // It may have waited for other pairs. What was computed about a photo since then does not matter, and file details are joined as they are stored.
    const computed = ['thumbnailUrl', 'thumbnailSource', 'serverAnalysis', 'fileDetails'];
    const [kept, removed] = seen.map(photo => {
      const now = getCurrentPhoto(photo.id);
      return now && photoChanges(withoutIndexes(photo) as Photo, withoutIndexes(now) as Photo).every(({ path }) => computed.includes(path[0])) ? now : photo;
    });
    const known = [kept, removed].map(({ id }) => committedPhotos.current.get(id));
    try {
      if ([kept, removed].some(photo => getCurrentPhoto(photo.id) !== photo)) throw new PhotoChangedElsewhere(); // read again, but not on screen yet
      // Its search data goes with it. Without these, a third scan would never be compared with the kept one, but that must not stop the joining.
      for (const { photo, check } of matchesToKeep(photosRef.current, getCurrentPhoto(removed.id) ?? removed)) {
        if (photo.id === kept.id) continue;
        try { await handleScanIndexSave(photo, () => storageService.saveDuplicateCheck(photo, check)); }
        catch (error) { console.warn('Could not keep what was found similar to a photo.', error); }
      }
      await guardPhotos([kept.id, removed.id], async () => {
        const photo = await storageService.joinPhotos(archive, kept, removed, keptMatch, choices, () => portraitsJoined(removed.id, kept.id, portraitPlace(removed, kept, keptMatch, 'second')), known);
        if (version !== loadVersion.current) return;
        showSaved(kept, photo);
        await takeJoined(removed.id, photo);
      });
    } catch (error) {
      if (version !== loadVersion.current) throw error;
      const there = await checkPair({ first: kept, second: removed });
      // It was finished after all: only the answer did not arrive, or another device did it.
      const into = getCurrentPhoto(kept.id);
      if (there[0] && !there[1] && into?.mergedIds?.includes(removed.id) && !(error as { unsaved?: boolean }).unsaved) return takeJoined(removed.id, into);
      throw error;
    }
  });

  const handleRemoveRestored = async (id: string) => {
    const archive = loadedArchive.current;
    const source = getCurrentPhoto(id);
    if (!archive || !source || replacingPhotoIds.current.has(id)) throw new Error('Photo unavailable');
    setPhotoMutations(count => count + 1);
    try {
      const changes = await storageService.removeRestored(archive, source, (stored, images) => {
        if (!stored) throw new PhotoGone();
        // Remove only the version that is shown here, not one made meanwhile on another device.
        if (similaritySourceRevision(stored) !== similaritySourceRevision(source) ||
          (stored.restoredUrl && storedAddress(stored.restoredUrl) !== storedAddress(source.restoredUrl))) throw new Error('The photo changed meanwhile.');
        return { ...stored, ...images };
      });
      if (loadedArchive.current !== archive) return;
      // It may already be gone from the stored photo, but it was still shown here.
      const merge = (photo: Photo) => photo.id === id ? applyStoredChanges(photo, [...changes, { path: ['restoredUrl'], value: undefined }, { path: ['restoredFrame'], value: undefined }]) : photo;
      const committed = committedPhotos.current.get(id);
      if (committed) committedPhotos.current.set(id, merge(committed));
      photosRef.current = photosRef.current.map(merge);
      setPhotos(current => current.map(merge));
      setSelectedPhoto(current => current && merge(current));
    } catch (error) {
      void refreshPhoto(id);
      throw error;
    } finally { setPhotoMutations(count => count - 1); }
  };

  const handleScanIndexSave = async (source: Photo, save: () => Promise<ScanIndex>) => {
    if (renderedArchiveVersion !== loadVersion.current) throw new Error('Archive changed during indexing');
    const before = getCurrentPhoto(source.id);
    if (!before || before.originalUrl !== source.originalUrl || similaritySourceRevision(before) !== similaritySourceRevision(source)) throw new Error('Photo changed during indexing');
    const index = await save();
    if (renderedArchiveVersion !== loadVersion.current) return;
    const merge = (photo: Photo): Photo => {
      if (photo.id !== source.id || photo.originalUrl !== source.originalUrl || similaritySourceRevision(photo) !== similaritySourceRevision(source) || !getCurrentPhoto(source.id)) return photo;
      const next = { ...photo };
      putScanIndex(next, index);
      return next;
    };
    photosRef.current = photosRef.current.map(merge);
    setPhotos(photos => photos.map(merge));
    setSelectedPhoto(photo => photo ? merge(photo) : photo);
  };

  /** The background check found that the scan breaks off. Someone may have decided about the mark meanwhile, or replaced the scan. */
  const handleBrokenOff = async (source: Photo) => {
    const archive = loadedArchive.current;
    if (!archive || renderedArchiveVersion !== loadVersion.current) throw new Error('Archive changed during indexing');
    const changes = await storageService.changePhoto(archive, source.id, stored => {
      if (!stored) throw new PhotoGone();
      return stored.needsRescan === undefined && similaritySourceRevision(stored) === similaritySourceRevision(source) ? { ...stored, needsRescan: true } : stored;
    });
    if (loadedArchive.current === archive) showChanges(new Map([[source.id, changes]]));
  };

  /** After a join. When the texts that were not saved cannot be kept, the photo stays on the page. */
  const takeJoined = async (id: string, into: Photo) => {
    const photo = photosRef.current.find(item => item.id === id), saved = committedPhotos.current.get(id), version = loadVersion.current;
    if (photo && saved && !sameValue(saved.fileDetails, photo.fileDetails)) {
      const texts = await loadKeptTexts();
      if (version !== loadVersion.current) return;
      texts.keepJoinedTexts(into, saved, photo);
    }
    takeOffPage(id, into.id);
  };
  /** The archive does not have it any more. `joinedId`: the photo that has its scans now. */
  const takeOffPage = (id: string, joinedId?: string) => {
    const removed = photosRef.current.find(photo => photo.id === id);
    deletedPhotoIds.current.add(id);
    photoSaveVersions.current.delete(id);
    committedPhotos.current.delete(id);
    photosRef.current = photosRef.current.filter(photo => photo.id !== id);
    setPhotoSaveErrors(current => ({ ...current, [id]: false }));
    setPhotos(current => current.filter(photo => photo.id !== id));
    setFreshIds(current => current.has(id) ? new Set([...current].filter(item => item !== id)) : current);
    setSelectedPhoto(current => current?.id === id ? null : current);
    revokePictures(removed);
    void loadKeptTexts().then(texts => texts.moveTexts(id, joinedId), () => {}); // when it was never loaded, there are none
  };
  const handlePhotoDelete = async (id: string) => {
    const archiveVersion = loadVersion.current;
    if (deletedPhotoIds.current.has(id)) return;
    // Ignore stale editor/AI callbacks while deletion is queued and after it succeeds.
    deletedPhotoIds.current.add(id);
    setPhotoMutations(count => count + 1);
    try {
      await trackWork(() => storageService.deletePhoto(id));
      if (archiveVersion === loadVersion.current) takeOffPage(id);
    } catch (error) {
      deletedPhotoIds.current.delete(id);
      throw error;
    } finally { setPhotoMutations(count => count - 1); }
  };
  const handlePhotoClick = (photo: Photo) => {
      setLinkTo(null); setLinkProblem(null);
      // Keep the visible gallery order stable while dates or filtered metadata are edited.
      const sequence = shownPhotos.map(item => item.id);
      setPhotoSequence(sequence.includes(photo.id) ? sequence : photos.map(item => item.id));
      setReviewing(false);
      setSelectedPhoto(photo);
  };

  const viewer = member?.personId;
  // Who is in the tree and on which photos; names are shown and compared through this.
  const directory = useMemo(() => {
    const index = indexPeople(familyTree?.people || []);
    return createPeopleDirectory(familyTree && viewedFrom(familyTree, viewer), photos, language, documents.people.map(entry => resolveCorrespondent(entry, index)));
  }, [familyTree, viewer, photos, language, documents.people]);

  // Faces the app recognizes but nobody tagged; found in the background, for the review.
  const familyPeople = useMemo(() => familyTree?.people || [], [familyTree]);
  const recognized = useRecognizedFaces({ photos, familyPeople, enabled: can.edit && !isLoading && !indexesLoading && !archiveBlocked && !presenting, archiveKey: renderedArchiveVersion });

  const seriesFor = useSeriesSuggestions({ photos, enabled: can.edit && !isLoading && !indexesLoading && !indexesMissing && !archiveBlocked && !presenting, archiveKey: renderedArchiveVersion });

  const newUploads = useMemo(() => newUpload ? photos.filter(({ uploadDate }) => uploadDate >= newUpload.from && uploadDate <= newUpload.to) : [], [photos, newUpload]);
  const showingNewUploads = newUploads.length > 0; // once all of them are deleted, the whole gallery is back
  // Searching or filtering is about the whole archive, so it leaves the new uploads.
  // Chosen while a link is still waiting for its data: this counts, not what the link says about it.
  const chosenMeanwhile = (what: 'filters' | 'edit') => setLinkTo(current => current && { ...current, chosen: { ...current.chosen, [what]: true } });
  const handleFiltersChange: typeof setFilters = next => { chosenMeanwhile('filters'); setNewUpload(null); setFilters(next); galleryPlace.current.scroll = 0; };
  const filteredPhotos = useMemo(() => filterArchive<Photo>(showingNewUploads ? newUploads : photos, filters, photo => ({
    texts: [photo.fileName, photo.description, photo.notes, photo.location, photo.series?.name, ...fileTexts(photo), ...collectArchivePeople([photo])],
    personKeys: directory.onPhoto(photo).map(person => person.key), location: photo.location, date: photo.dateOfPhoto, needsRescan: photo.needsRescan,
  })).sort(photoComparator(photoSort, language)), [photos, newUploads, showingNewUploads, filters, directory, photoSort, language]);
  const selectedPhotos = useMemo(() => selection ? photos.filter(photo => selection.has(photo.id)) : [], [photos, selection]);

  // Photo series: one item each in the gallery; an open one narrows the page to its photos.
  const groupSeries = storageService.getSettings().groupSeries !== false;
  // A series opened by its address is shown also when the gallery does not group them.
  const withSeries = groupSeries || openSeriesId !== null;
  const allSeries = useMemo(() => withSeries ? collectSeries(photos) : [], [photos, withSeries]);
  const openSeries = allSeries.find(series => series.id === openSeriesId);
  const shownPhotos = useMemo(() => openSeries ? filteredPhotos.filter(photo => photo.series?.id === openSeries.id) : filteredPhotos, [filteredPhotos, openSeries]);
  const handleSeriesClick = (series: PhotoSeries) => { galleryPlace.current = { scroll: window.scrollY, seriesId: series.id }; setOpenSeriesId(series.id); };
  const closeSeries = () => setOpenSeriesId(null);
  const seriesShown = openSeries?.id;
  const seriesBefore = useRef(seriesShown);
  useLayoutEffect(() => {
    if (seriesShown === seriesBefore.current) return;
    seriesBefore.current = seriesShown;
    if (seriesShown) { window.scrollTo(0, 0); seriesBackButton.current?.focus({ preventScroll: true }); return; }
    const { scroll, seriesId } = galleryPlace.current;
    window.scrollTo(0, scroll);
    document.querySelector<HTMLElement>(`[data-series="${CSS.escape(seriesId)}"]`)?.focus({ preventScroll: true });
  }, [seriesShown]);
  useEffect(() => { if (openSeriesId && !seriesShown && !isLoading) setOpenSeriesId(null); }, [openSeriesId, seriesShown, isLoading]);
  useEscapeKey(closeSeries, Boolean(openSeries) && viewMode === 'gallery' && !selectedPhoto && !selection && !showSettings && !showJobs);
  const openPage = (mode: ViewMode) => {
    setLinkTo(null); setLinkProblem(null);
    if (mode === 'gallery' && viewMode === 'gallery') closeSeries();
    if (mode !== viewMode) { setDocumentPlace(NO_DOCUMENT); setTreePlace({}); setTreeGoal(null); }
    setViewMode(mode);
  };
  const openGallery = () => openPage('gallery');
  const changeEditing = (next: boolean) => { chosenMeanwhile('edit'); setIsEditing(next); };

  const shownSelected = selection ? shownPhotos.filter(photo => selection.has(photo.id)).length : 0;
  const selectPhotos = (ids: string[], selected: boolean) => setSelection(current => {
    const next = new Set(current);
    for (const id of ids) if (selected) next.add(id); else next.delete(id);
    return next;
  });
  const handleSortChange = (next: PhotoSort) => { setPhotoSort(next); savePhotoSort(next); galleryPlace.current.scroll = 0; window.scrollTo(0, 0); };

  // What relatives suggest about photos; undefined where nobody can.
  const suggested = useMemo(() => {
    if (!relatives.canDecide) return undefined;
    const byPhoto = new Map<string, FamilySuggestion[]>();
    for (const item of relatives.waiting('photo')) byPhoto.set(item.targetId, [...byPhoto.get(item.targetId) ?? [], item]);
    return (photo: Photo) => byPhoto.get(photo.id) ?? [];
  }, [relatives.canDecide, relatives.suggestions]);

  const photosById = useMemo(() => new Map(photos.map(photo => [photo.id, photo])), [photos]);
  const navigationPhotos = photoSequence
    .map(id => photosById.get(id))
    .filter((photo): photo is Photo => Boolean(photo))
    // Reviewed photos leave the queue once you move on from them.
    .filter(photo => !reviewing || photo.id === selectedPhoto?.id || needsReview(photo, directory.index, reviewTypes, recognized, suggested, seriesFor, reviewMarks));
  const selectedIndex = navigationPhotos.findIndex(photo => photo.id === selectedPhoto?.id);
  const navigatePhoto = (direction: -1 | 1) => {
    const total = navigationPhotos.length;
    const next = navigationPhotos[reviewing ? (selectedIndex + direction + total) % total : selectedIndex + direction];
    if (selectedIndex >= 0 && next) setSelectedPhoto(next);
  };
  const editorOpen = Boolean(selectedPhoto) && !presenting && (isEditing || reviewing);
  useEffect(() => { if (!selectedPhoto) setPresenting(false); }, [selectedPhoto]);
  useEffect(() => { if (!editorOpen) setPhotoTool(null); }, [editorOpen]);
  // What the review did can be undone until it ends.
  const reviewOpen = editorOpen && reviewing;
  useEffect(() => { if (!reviewOpen) return; setBulkResult(null); return () => setBulkResult(null); }, [reviewOpen]);
  const reviewQueue = useMemo(() => {
    const waiting = shownPhotos.filter(photo => needsReview(photo, directory.index, reviewTypes, recognized, suggested, seriesFor));
    const first = (photo: Photo) => Number(reviewTypes.includes('relative:suggestion') && Boolean(suggested?.(photo).length));
    return waiting.sort((a, b) => first(b) - first(a)); // relatives wait for an answer
  }, [shownPhotos, directory, reviewTypes, recognized, suggested, seriesFor]);
  const handleReviewTypesChange = (next: readonly ReviewType[]) => { setReviewTypes(next); saveReviewTypes(next); };
  const startSlideshow = () => {
    if (!shownPhotos.length) return;
    setPhotoSequence(shownPhotos.map(photo => photo.id));
    setPresenting(true);
    setSelectedPhoto(shownPhotos[0]);
  };
  const startReview = () => {
    if (!reviewQueue.length) return;
    setPhotoSequence(reviewQueue.map(photo => photo.id));
    setReviewMarks(familyMarks(photos, directory.index));
    setReviewing(true);
    setSelectedPhoto(reviewQueue[0]);
  };
  const navigation: PhotoNavigationProps = {
    loop: reviewing,
    activeEdge: navigationEdge,
    index: selectedIndex,
    total: navigationPhotos.length,
    language,
    onPrevious: () => navigatePhoto(-1),
    onNext: () => navigatePhoto(1),
  };
  const getCurrentPhoto = (id: string) => replacingPhotoIds.current.has(id) || deletedPhotoIds.current.has(id) ? undefined : photosRef.current.find(photo => photo.id === id);

  // Show the photo at once, then pick up what was saved elsewhere since the archive was loaded. False: it was deleted there.
  const refreshPhoto = async (id: string) => {
    const version = loadVersion.current;
    try {
      const here = () => version === loadVersion.current && getCurrentPhoto(id);
      let latest = await storageService.refreshPhoto(id), kept: Awaited<ReturnType<typeof loadKeptTexts>> | undefined, shown = here();
      if (latest && shown && detailsOfGoneScan(latest, photoChanges(committedPhotos.current.get(id) || shown, shown))) {
        // Loaded before anything is taken out of the photo: a text that cannot be kept stays there. Read again, as loading takes time.
        kept = await loadKeptTexts();
        latest = await storageService.refreshPhoto(id);
      }
      if (!here()) return true;
      if (!latest) return false;
      if (kept) saveTyped(); // all of a text that is still being typed
      const base = committedPhotos.current.get(id) || getCurrentPhoto(id)!;
      if (kept) kept.keepGoneTexts(latest, base, getCurrentPhoto(id)!);
      committedPhotos.current.set(id, latest);
      // Edits still waiting to be saved stay on top.
      const merge = (photo: Photo) => photo.id === id ? adoptPhoto(photo, withoutGoneDetails(latest, rebasePhoto(latest, base, photo))) : photo;
      const merged = merge(getCurrentPhoto(id)!);
      if (!photoChanges(latest, merged).length) setPhotoSaveErrors(current => current[id] === true ? { ...current, [id]: false } : current); // nothing is left to save
      if (merged === getCurrentPhoto(id)) return true;
      photosRef.current = photosRef.current.map(merge);
      setPhotos(current => current.map(merge));
      setSelectedPhoto(current => current && merge(current));
    } catch (error) {
      // Offline, for example: the loaded copy stays usable, and saving writes only what changed.
      console.warn('Could not refresh the photo', error);
    }
    return true;
  };
  /** What others did to the two photos of a pair since the archive was loaded. Returns whether each is still there. */
  const checkPair = ({ first, second }: Pick<DuplicatePair, 'first' | 'second'>) => Promise.all([first, second].map(async ({ id }) => {
    const there = await refreshPhoto(id);
    if (!there) setGoneIds(current => new Set([...current, id]));
    return there;
  }));
  // While the search data is on its way, nobody knows how the two scans of a pair lie on each other.
  const duplicatePairs = useMemo(() => can.edit ? waitingPairs(photos).filter(({ first, second, match }) => (match || !indexesLoading) && !goneIds.has(first.id) && !goneIds.has(second.id)) : [], [photos, can.edit, goneIds, indexesLoading]);
  const openPhotoId = selectedPhoto?.id;
  useEffect(() => { if (openPhotoId && !presenting) void refreshPhoto(openPhotoId); }, [openPhotoId, presenting]);

  // Storage updated the photos of renamed people and of names that became shared; show the same here.
  const showStoredTree = ({ people: previous }: FamilyTreeData, { people: next }: FamilyTreeData) => {
    const relink = relinker(previous, next);
    if (relink.needed) {
      photosRef.current = photosRef.current.map(relink);
      for (const [id, photo] of committedPhotos.current) committedPhotos.current.set(id, relink(photo));
      setPhotos(current => current.map(relink));
      setSelectedPhoto(current => current && relink(current));
    }
    documents.relink(previous, next);
    const relinkFilters = (current: FilterState) => {
      const people = [...new Set(current.people.map(key => relinkPersonKey(key, previous, next)))];
      return people.length === current.people.length && people.every((key, position) => key === current.people[position]) ? current : { ...current, people };
    };
    setFilters(relinkFilters);
    setDocumentFilters(relinkFilters);
  };
  // A portrait of a photo that was joined with another one, if it could not be moved: its place was on the other scan.
  const shownTree = useMemo(() => tree.shown?.people.some(({ avatarPhotoId }) => avatarPhotoId && currentId(avatarPhotoId) !== avatarPhotoId) ? { ...tree.shown, people: tree.shown.people.map(person => {
    if (!person.avatarPhotoId || currentId(person.avatarPhotoId) === person.avatarPhotoId) return person;
    const { avatarCrop: _crop, ...rest } = person;
    return { ...rest, avatarPhotoId: currentId(person.avatarPhotoId) };
  }) } : tree.shown, [tree.shown, currentId]);
  // With edits that are not stored yet, the tree is ahead of the names on the photos.
  const treeDirectory = useMemo(() => tree.shown && familyTree && tree.shown !== familyTree
    ? createPeopleDirectory(viewedFrom(tree.shown, viewer), photos.map(relinker(familyTree.people, tree.shown.people)), language, documents.people.map(entry => resolveCorrespondent(entry, directory.index))) : directory,
  [tree.shown, familyTree, viewer, photos, language, documents.people, directory]);

  const family = useMemo<FamilySuggestionsApi | undefined>(() => relatives.canSuggest || relatives.canDecide ? { ...relatives, targets: {
    photos: isLoading || photoLoadError ? undefined : photos, documents: documents.loading || documents.loadError ? undefined : documents.documents, people: tree.shown?.people, directory: treeDirectory,
  } } : undefined, [relatives.suggestions, relatives.canSuggest, relatives.canDecide, isLoading, photoLoadError, photos, documents.loading, documents.loadError, documents.documents, tree.shown, treeDirectory]);
  // The review only gets to photos that exist.
  const orphaned = family?.canDecide && family.targets.photos ? family.waiting('photo').filter(item => !photosById.has(item.targetId)) : [];

  const photoLocations = useMemo(() => collectArchiveLocations(photos), [photos]);
  const allLocations = useMemo(() => collectArchiveLocations([...photos, ...documents.documents]), [photos, documents.documents]);

  // People filter shortcuts from the family tree, seen from the person who is signed in; members are filter options.
  const familyGroups = useMemo(() => {
    if (!familyTree) return [];
    const { groups, spouseGender } = getFamilyGroups(viewedFrom(familyTree, viewer));
    const labels = {
      all: t.familyGroupAll, mother: t.familyGroupMother, father: t.familyGroupFather, own: t.familyGroupOwn,
      spouse: spouseGender === 'female' ? t.familyGroupWife : spouseGender === 'male' ? t.familyGroupHusband : t.familyGroupPartner,
    };
    return groups.map(group => ({ label: labels[group.key], members: group.members.map(idKey) }));
  }, [familyTree, viewer, t]);

  // Without the search data every photo would look as if no job had been done.
  const jobsAllowed = can.edit && !isLoading && !indexesLoading && !indexesMissing && !archiveBlocked && !showSettings && !uploadProgress && photoMutations === 0 && !presenting; // the slideshow gets the device to itself
  const recognition = useBackgroundFaceRecognition({
    photos,
    enabled: jobsAllowed,
    archiveKey: renderedArchiveVersion,
    priorityPhotoId: selectedPhoto?.id,
    getCurrentPhoto,
    onSaveIndex: handleFaceIndexSave,
  });
  const similarityIndexing = useBackgroundPhotoSimilarity({
    photos,
    enabled: jobsAllowed,
    archiveKey: renderedArchiveVersion,
    priorityPhotoId: selectedPhoto?.id,
    getCurrentPhoto,
    onSaveIndex: (photo, index) => handleScanIndexSave(photo, () => storageService.savePhotoSimilarity(photo, index)),
  });
  // Last, so that only one job loads pictures.
  const finished = (job: { paused: boolean; running: boolean; completed: number; failed: number; total: number }) => job.paused || !job.running && job.completed + job.failed >= job.total;
  const duplicateCheck = useDuplicateCheck({
    photos,
    enabled: jobsAllowed && finished(recognition) && finished(similarityIndexing),
    archiveKey: renderedArchiveVersion,
    priorityPhotoId: selectedPhoto?.id,
    getCurrentPhoto,
    onSaveIndex: (photo, index, dropped) => handleScanIndexSave(photo, () => storageService.saveDuplicateCheck(photo, index, dropped)),
    onBrokenOff: handleBrokenOff,
  });

  // The notice after an upload comes once all of its photos are loaded and were compared. Of two new ones that look alike, one counts.
  const freshPhotos = photos.filter(photo => freshIds.has(photo.id));
  const freshCompared = freshIds.size > 0 && !isLoading && !photoLoadError && !indexesLoading && freshPhotos.length === freshIds.size &&
    (!duplicateCheck.paused && finished(duplicateCheck) || freshPhotos.every(photo => validCheck(photo)?.matches));
  const freshDuplicates = useMemo(() => new Set(duplicatePairs.flatMap(({ first, second }) =>
    [first, second].filter(photo => freshIds.has(photo.id)).sort((a, b) => b.uploadDate - a.uploadDate).slice(0, 1).map(photo => photo.id))).size, [duplicatePairs, freshIds]);
  useEffect(() => { if (freshCompared && !freshDuplicates) setFreshIds(new Set()); }, [freshCompared, freshDuplicates]);
  const openDuplicates = (only?: ReadonlySet<string>) => {
    if (viewMode !== 'gallery') openPage('gallery');
    setLinkTo(null); setLinkProblem(null);
    setComparing({ only });
  };
  const showDuplicates = comparing !== null && viewMode === 'gallery' && can.edit && !selectedPhoto;

  const handleAutomaticSuggestions = async (source: Photo, domains: SuggestionDomains, isCurrent: () => boolean) => {
    const archiveVersion = loadVersion.current;
    const valid = () => archiveVersion === loadVersion.current && isCurrent();
    const { applyAutomaticPhotoSuggestions } = await loadAutomaticSuggestions(); // tried again when it cannot be loaded; nothing is unsaved then
    try {
      const result = await storageService.saveAutomaticSuggestions(source, current => applyAutomaticPhotoSuggestions(
        current, photosRef.current, familyTreeRef.current?.people || [], domains,
      ), valid);
      if (!result || archiveVersion !== loadVersion.current) return;
      if (getCurrentPhoto(source.id)?.originalUrl === source.originalUrl) committedPhotos.current.set(source.id, result.photo);
      const merge = (photo: Photo): Photo => {
        if (photo.id !== source.id || photo.originalUrl !== source.originalUrl || !getCurrentPhoto(photo.id)) return photo;
        const next = { ...photo };
        // User edits made during the commit take precedence over this result.
        if (JSON.stringify(photo.faceTags) === JSON.stringify(result.before.faceTags) && JSON.stringify(photo.people) === JSON.stringify(result.before.people)) {
          next.faceTags = result.photo.faceTags;
          next.people = result.photo.people;
          if (result.photo.unconfirmed?.people) next.unconfirmed = { ...next.unconfirmed, people: result.photo.unconfirmed.people };
        }
        for (const field of ['dateOfPhoto', 'location'] as const) {
          if (photo[field] !== result.before[field]) continue;
          next[field] = result.photo[field];
          next.aiMetadata = { ...next.aiMetadata };
          if (result.photo.aiMetadata?.[field]) next.aiMetadata[field] = result.photo.aiMetadata[field];
          else delete next.aiMetadata[field];
        }
        if (photo.autoSuggestions && result.photo.autoSuggestions) next.autoSuggestions = {
          faces: photo.autoSuggestions.faces && result.photo.autoSuggestions.faces,
          metadata: photo.autoSuggestions.metadata && result.photo.autoSuggestions.metadata,
          ...('file' in photo.autoSuggestions ? { file: photo.autoSuggestions.file && result.photo.autoSuggestions.file } : {}),
        };
        return next;
      };
      photosRef.current = photosRef.current.map(merge);
      setPhotos(current => current.map(merge));
      setSelectedPhoto(current => current ? merge(current) : current);
      setPhotoSaveErrors(current => ({ ...current, [source.id]: false }));
    } catch (error) {
      if (archiveVersion === loadVersion.current && getCurrentPhoto(source.id)) setPhotoSaveErrors(current => ({ ...current, [source.id]: true }));
      throw error;
    }
  };
  useAutomaticPhotoSuggestions({
    photos, familyPeople: familyTree?.people || [],
    automatic: storageService.getSettings().suggestionMode === 'automatic',
    enabled: can.edit && !isLoading && !indexesLoading && !indexesMissing && !archiveBlocked && !showSettings && !uploadProgress && !tree.saving && !treeLoadError && photoMutations === 0 && !presenting, // the slideshow gets the device to itself
    archiveKey: renderedArchiveVersion, faceIndexing: recognition, sceneIndexing: similarityIndexing,
    getCurrentPhoto, onApply: handleAutomaticSuggestions,
  });

  // Search and filters as ids, for the address.
  const viewerId = useMemo(() => familyTree && viewedFrom(familyTree, viewer).rootId || undefined, [familyTree, viewer]);
  const groupsOf = useMemo<FilterOptions['groupsOf']>(() => id => familyTree?.people.some(person => person.id === id)
    ? getFamilyGroups(viewedFrom(familyTree, id)).groups.map(group => ({ key: group.key, members: group.members.map(idKey) })) : [], [familyTree]);
  const photoFilterIds = useMemo(() => filterIds(filters, { viewerId, groupsOf }), [filters, viewerId, groupsOf]);
  const documentFilterIds = useMemo(() => filterIds(documentFilters, { viewerId, groupsOf }), [documentFilters, viewerId, groupsOf]);

  const openDocument = documentPlace.id ? documents.documents.find(document => document.id === documentPlace.id) : undefined;
  const onUploadPage = viewMode === 'upload' && can.edit;
  const route: Route = {
    ...(viewMode === 'documents' ? {
      page: 'documents', document: openDocument?.id, p: openDocument && openDocument.pages.findIndex(page => page.id === documentPlace.pageId) + 1,
      add: documentPlace.adding && can.edit && !openDocument, edit: isEditing, filters: documentFilterIds,
    } : viewMode === 'tree' ? { page: 'tree', ...treePlace } : onUploadPage ? { page: 'upload' } : {
      page: 'photos', photo: selectedPhoto?.id, series: seriesShown, mode: selectedPhoto && (presenting ? 'play' : reviewing ? 'review' : undefined),
      edit: isEditing, filters: photoFilterIds, uploaded: showingNewUploads && newUpload ? uploadId(newUpload) : undefined, duplicates: showDuplicates,
    }),
    settings: settingsTab ?? undefined,
  };
  // As the app opens on its own: this has the app's own address.
  const homeAddress = formatRoute({ page: 'photos', edit: can.edit });
  const photosAddress = isEditing === can.edit ? '' : formatRoute({ page: 'photos', edit: isEditing });
  const routeAddress = formatRoute(route);
  const archiveOpen = !isLoading && !archiveBlocked && member !== null;
  useAddress(route, routeAddress === homeAddress ? '' : routeAddress, archiveOpen && !linkTo && !opening && !(documentPlace.id && viewMode === 'documents' && documents.loading), t.leaveConfirm,
    (next, closing) => setLinkTo({ route: next, closing, travelled: true }));

  const busy = Boolean(uploadProgress || documents.progress) || tree.saving; // Settings stays closed meanwhile
  useLayoutEffect(() => {
    if (!linkTo || !archiveOpen) return;
    const next: Route = { ...(linkTo.route || { page: 'photos', edit: true }) }, { chosen } = linkTo;
    if (chosen?.filters) { next.filters = next.page === 'documents' ? documentFilterIds : photoFilterIds; next.uploaded = newUpload ? uploadId(newUpload) : undefined; }
    if (chosen?.edit) next.edit = editingChosen;
    const view = VIEW_OF_PAGE[next.page];
    if (view !== viewMode) { setDocumentPlace(NO_DOCUMENT); setTreePlace({}); setTreeGoal(null); setViewMode(view); }
    // What it needs may still be loading, or could not be read; the page then says so, and "Try again" comes back here.
    const documentsReady = !documents.loading && !documents.loadError;
    if (next.page === 'photos' && photoLoadError && (next.photo || next.series || next.filters || next.uploaded)) return;
    if (next.page === 'documents' && !documentsReady && (next.document || next.filters)) return;
    const people = next.filters?.people || [], inDocuments = people.some(id => id.startsWith('~'));
    if (inDocuments && documents.loading) return;
    if (inDocuments && documents.loadError || treeLoadError && people.some(id => !id.startsWith('~'))) { setLinkProblem('unread'); return; }
    if (next.page === 'tree' && next.person && (treeLoadError || !tree.shown)) return;

    setLinkTo(null);
    setShowJobs(false);
    setComparing(next.duplicates && can.edit ? {} : null);
    let problem: typeof linkProblem = null;
    // Going back out of something keeps the mode chosen in there, as closing it does.
    if ((next.page === 'photos' || next.page === 'documents') && !next.mode && !linkTo.closing) setIsEditing(Boolean(next.edit));
    if (next.page === 'photos' || next.page === 'documents') {
      const onPhotos = next.page === 'photos';
      if (formatRoute({ page: next.page, filters: next.filters }) !== formatRoute({ page: next.page, filters: onPhotos ? photoFilterIds : documentFilterIds })) {
        const { filters: found, missing } = filtersFromIds(next.filters, {
          people: directory.people.map(person => person.key), places: collectArchiveLocations(onPhotos ? photos : documents.documents), viewerId, groupsOf,
        });
        if (missing) problem = 'filters';
        if (onPhotos) handleFiltersChange(found); else setDocumentFilters(found);
      }
    }
    if (next.page === 'photos') {
      const seriesThere = !next.series || collectSeries(photos).some(series => series.id === next.series);
      if (!seriesThere) problem = 'gone';
      setOpenSeriesId(seriesThere && next.series || null);
      const upload = next.uploaded ? uploadFromId(next.uploaded) : null;
      const uploadThere = upload && photos.some(({ uploadDate }) => uploadDate >= upload.from && uploadDate <= upload.to);
      if (next.uploaded && !uploadThere) problem = 'gone';
      setNewUpload(uploadThere ? upload : null);
      if (!next.photo) setSelectedPhoto(null);
      else setOpening(next);
    } else setSelectedPhoto(null);
    if (next.page === 'documents') {
      const document = next.document ? documents.documents.find(item => item.id === next.document) : undefined;
      if (next.document && !document) problem = 'gone';
      setDocumentPlace({ id: document?.id ?? null, pageId: document ? (document.pages[(next.p || 1) - 1] || document.pages[0]).id : '', adding: Boolean(next.add) && can.edit });
    }
    if (next.page === 'tree') {
      const there = !next.person || tree.shown!.people.some(person => person.id === next.person);
      if (!there) problem = 'gone';
      const place: TreePlace = { person: there ? next.person : undefined, edit: there && Boolean(next.person && next.edit) && can.edit, chart: next.chart };
      setTreePlace(place); setTreeGoal(place);
    }
    setLinkProblem(problem);
    // Settings opened while a link was waiting for its data stay open; only Back and Forward close them.
    if (showSettings && !next.settings) { if (linkTo.travelled) handleSettingsClosed(); }
    else setSettingsTab(!busy && next.settings || null);
  });
  // The photo comes a render later, when the gallery it is part of has the filters of the address.
  useLayoutEffect(() => {
    if (!opening || !archiveOpen) return;
    setOpening(null);
    const photo = photosById.get(currentId(opening.photo!));
    if (!photo) { setSelectedPhoto(null); setLinkProblem('gone'); return; }
    const review = opening.mode === 'review' && can.edit;
    const among = (review ? reviewQueue : shownPhotos).map(item => item.id);
    setPhotoSequence(among.includes(photo.id) ? among : review ? [photo.id, ...among] : photos.map(item => item.id));
    setReviewing(review);
    if (review) setReviewMarks(familyMarks(photos, directory.index));
    setPresenting(opening.mode === 'play');
    setSelectedPhoto(photo);
  });

  // Edits that failed to save exist only on this page.
  useUnsavedInput(Object.values(photoSaveErrors).includes(true)); // a refused one was taken back

  // The other pages' code comes once the gallery is up, so opening them does not wait for it.
  const archiveShown = !isLoading && !archiveBlocked;
  useEffect(() => {
    if (!archiveShown) return;
    const timer = setTimeout(() => {
      const preload = () => { PhotoEditor.preload(); FamilyTree.preload(); DocumentsView.preload(); SettingsModal.preload(); BulkEditDialog.preload(); AddToSeriesDialog.preload(); EditSeriesDialog.preload(); JobsPopup.preload(); };
      if ('requestIdleCallback' in window) requestIdleCallback(preload); else preload(); // Safari has none
    }, 1500);
    return () => clearTimeout(timer);
  }, [archiveShown]);

  // Facts under the gallery title: how many photos the filters show, the years they span, and how many people are on them.
  // Loading the archive (not an upload, which keeps the gallery on screen) with nothing to show yet.
  const galleryLoading = isLoading && !uploadProgress && photos.length === 0;
  const galleryMeta = useMemo(() => {
    const span = openSeries ? seriesDates(shownPhotos, language) : yearSpan(shownPhotos.map(photo => photo.dateOfPhoto));
    const peopleTotal = openSeries ? 0 : new Set(shownPhotos.flatMap(photo => directory.onPhoto(photo).map(person => person.key))).size;
    return [`${shownPhotos.length} ${t.photosCount}`, span, peopleTotal ? `${peopleTotal} ${t.peopleCount}` : ''].filter(Boolean).join(' · ');
  }, [shownPhotos, openSeries, directory, language, t]);

  const photosUnavailable = (
    <div role="alert" className="space-y-4 border border-oxblood bg-vellum p-6 text-ink">
      <p>{archiveProblem ? t.archiveNotOpened : t.photosLoadFailed}</p>
      {archiveProblem && <p className="text-sm text-ink-soft">{t.archiveHelp[archiveProblem]}</p>}
      {storageService.getSettings().storageType === 'filesystem' && <p className="text-sm text-ink-soft">{t.photosFileHelp}</p>}
      <button type="button" onClick={() => void loadData()} className="rounded border border-edge bg-paper px-4 py-2 text-sm font-semibold">{t.treeRetry}</button>
      {archiveProblem && <button type="button" onClick={() => setSettingsTab('general')} className="ml-3 rounded border border-edge bg-paper px-4 py-2 text-sm font-semibold">{t.settings}</button>}
    </div>
  );

  const galleryProps = {
    onPhotoClick: handlePhotoClick, isEditing, selection: selection ?? undefined, onSelect: selectPhotos, language,
    peopleLabels: (photo: Photo) => directory.onPhoto(photo).map(directory.label), showPlaces: storageService.getSettings().showPlaces !== false,
  };
  const iconButton = 'inline-flex h-11 w-11 items-center justify-center rounded text-ink-soft transition-colors hover:text-ink disabled:text-sepia sm:h-10 sm:w-10'; // header: hover darkens the ink, no background
  const upload = can.edit ? () => openPage('upload') : undefined;
  const selectButton = isEditing && !galleryLoading && !photoLoadError && !archiveBlocked && photos.length > 0 && (
    <button type="button" aria-pressed={Boolean(selection)} title={t.selectPhotos} onClick={() => setSelection(current => current ? null : new Set())}
      className={`flex h-10 items-center gap-1.5 rounded border px-2.5 text-sm font-semibold sm:gap-2 sm:px-3 lg:h-9 ${selection ? 'border-action bg-action text-on-action' : 'border-edge bg-paper text-ink hover:bg-vellum'}`}>
      <CheckSquare size={16} strokeWidth={1.5} aria-hidden="true" />{/* Only the icon where the toolbar would otherwise need another row. */}<span className="sm:max-md:sr-only lg:max-[1365px]:sr-only">{t.select}</span>
    </button>
  );
  const duplicatesButton = duplicatePairs.length > 0 && !archiveBlocked && (
    <button type="button" onClick={() => openDuplicates()} aria-label={`${t.duplicates} (${duplicatePairs.length})`} title={t.duplicates}
      className="flex h-10 items-center gap-1.5 rounded border border-edge bg-paper px-2 text-sm font-semibold text-ink hover:bg-vellum sm:gap-2 sm:px-3 lg:h-9">
      <Copy size={16} strokeWidth={1.5} aria-hidden="true" /><span className="hidden sm:inline">{t.duplicates}</span> <span className="tabular-nums text-oxblood">({duplicatePairs.length})</span>
    </button>
  );
  const pageTabs = [
    { mode: 'gallery', to: photosAddress, label: t.gallery, Icon: LayoutGrid },
    { mode: 'documents', to: formatRoute({ page: 'documents', edit: isEditing }), label: documentTranslations[language].title, Icon: FileText },
    { mode: 'tree', to: formatRoute({ page: 'tree' }), label: t.familyTree, Icon: GitBranch },
  ] as const;

  const bulkMessage = bulkResult && <div role={bulkResult.problem ? 'alert' : 'status'} className={`pointer-events-auto flex items-center gap-3 rounded border ${bulkResult.problem && bulkResult.state !== 'undone' ? 'border-oxblood' : 'border-hairline'} bg-paper px-4 py-2 text-sm text-ink ${reviewOpen ? '' : 'shadow-float'}`}>
    <span className="min-w-0 flex-1 break-words">{bulkResult.state === 'undone' ? t.bulkUndone : bulkResult.state === 'failed' ? `${t.bulkUndoFailed}: ${bulkResult.changes.length}` : bulkResult.note ?? `${t.bulkDone}: ${bulkResult.total}`}</span>
    {bulkResult.state !== 'undone' && bulkResult.changes.length > 0 && <button type="button" disabled={bulkResult.state === 'undoing'} onClick={undoBulk} className="min-h-[44px] shrink-0 px-2 font-semibold text-oxblood underline underline-offset-2 disabled:opacity-60 sm:min-h-[32px]">
      {bulkResult.state === 'undoing' ? t.bulkUndoing : bulkResult.state === 'failed' ? t.bulkRetry : t.bulkUndo}
    </button>}
    <button type="button" disabled={bulkResult.state === 'undoing'} onClick={() => setBulkResult(null)} className="-mr-2 flex h-11 w-9 shrink-0 items-center justify-center rounded text-ink-soft hover:text-ink disabled:opacity-45 sm:h-8" aria-label={t.dismiss} title={t.dismiss}>
      <X size={16} strokeWidth={1.5} aria-hidden="true" />
    </button>
  </div>;

  return (
    <div className={`${viewMode === 'tree' ? 'flex h-dvh flex-col overflow-hidden' : 'min-h-screen'} pb-[calc(57px+env(safe-area-inset-bottom))] text-ink font-sans sm:pb-0`}>
      {/* App header (Rieky v2 AppHeader): brand, underlined page tabs, quiet icon buttons */}
      <header className="app-header rk-painted sticky top-0 z-30 shrink-0">
        <span aria-hidden="true" className="rk-backdrop rk-backdrop-header" />
        <div className="flex h-[var(--header-height)] items-center gap-2 px-4 sm:gap-4 sm:px-6 lg:px-8">
          <button type="button" className="flex shrink-0 items-center gap-2 ftb-brand" data-brand="family-time-box" onClick={openGallery} aria-label={t.appTitle}>
            <span aria-hidden="true" className="ftb-brand-symbol" />
            <span className="ftb-brand-wordmark">{t.appTitle}</span>
          </button>

          <nav className="ml-auto hidden h-full items-stretch gap-1 sm:flex" aria-label={t.appTitle}>
            {pageTabs.map(({ mode, to, label, Icon }) => (
              <AddressLink key={mode} to={to} onOpen={() => openPage(mode)} aria-current={viewMode === mode ? 'page' : undefined}
                className={`flex items-center gap-2 border-b-2 px-3 pt-0.5 text-sm font-semibold transition-colors ${viewMode === mode ? 'border-oxblood text-ink' : 'border-transparent text-ink-soft hover:text-ink'}`}>
                <Icon size={18} strokeWidth={1.5} aria-hidden="true" />{label}
              </AddressLink>
            ))}
          </nav>

          <div className="app-header-actions ml-auto flex shrink-0 items-center gap-0.5 sm:ml-2">
            {(isLoading || uploadProgress) && !(viewMode === 'gallery' && galleryLoading) && <RefreshCw className="mx-2 animate-spin text-ink-soft" size={18} aria-hidden="true" />}
            {can.edit && <JobsButton language={language} onClick={() => setShowJobs(true)} expanded={showJobs}
              active={!isLoading && !archiveBlocked && ((recognition.running && !recognition.paused) || (similarityIndexing.running && !similarityIndexing.paused) || (duplicateCheck.running && !duplicateCheck.paused))} />}
            <button type="button" onClick={() => setSettingsTab('general')} className={iconButton} title={t.settings} aria-label={t.settings} disabled={Boolean(uploadProgress || documents.progress) || tree.saving}>
              <Settings size={20} strokeWidth={1.5} aria-hidden="true" />
            </button>
            {cloudEmail && (
              <button type="button" onClick={handleSignOut} className={iconButton}
                title={`${t.signOut} (${cloudEmail})`} aria-label={`${t.signOut} (${cloudEmail})`} disabled={Boolean(uploadProgress || documents.progress) || tree.saving}>
                <LogOut size={20} strokeWidth={1.5} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className={viewMode === 'tree' ? 'flex min-h-0 flex-1 flex-col' : 'w-full px-4 pb-8 pt-6 sm:px-6 sm:pt-8 lg:px-8'}>
        
        {uploadProgress && viewMode !== 'upload' && (
          <div className="mb-6 flex justify-center border border-hairline bg-vellum p-5">
            <UploadProgressPanel progress={uploadProgress} language={language} />
          </div>
        )}
        {uploadErrors.length > 0 && (
          <div role="alert" className="mb-6 border-l-[3px] border-oxblood bg-vellum px-6 py-4 text-ink">
            {uploadErrors.map((message, index) => <p key={index}>{message}</p>)}
          </div>
        )}
        {saveRefused && <p role="alert" className="mb-6 border-l-[3px] border-oxblood bg-vellum px-6 py-4 text-ink">{t.noPermission}</p>}
        {linkProblem && <div role="status" className="mb-6 flex items-center justify-between gap-3 border-l-[3px] border-oxblood bg-vellum px-6 py-2 text-ink">
          <p>{linkProblem === 'gone' ? t.linkGone : linkProblem === 'unread' ? t.linkUnread : t.linkFiltersGone}</p>
          <button type="button" onClick={() => { setLinkTo(null); setLinkProblem(null); }} className="-mr-3 flex h-11 w-11 shrink-0 items-center justify-center rounded text-ink-soft hover:text-ink" aria-label={t.dismiss} title={t.dismiss}><X size={16} strokeWidth={1.5} aria-hidden="true" /></button>
        </div>}
        {/* Drive Reconnection Alert */}
        {fsNeeded && (
            <div className="bg-amber-900/20 border border-amber-700/50 rounded-xl p-6 text-center mb-8 flex flex-col items-center gap-4">
                <div className="bg-amber-900/40 p-3 rounded-full">
                    <AlertTriangle className="text-amber-500" size={32} />
                </div>
                <div>
                    <h3 className="text-lg font-semibold text-amber-200">{t.reconnectDrive}</h3>
                    <p className="text-amber-400/70 text-sm mt-1">{t.reconnectDriveDesc}</p>
                </div>
                <button 
                    onClick={handleReconnectDrive}
                    className="bg-amber-700 hover:bg-amber-600 text-on-oxblood px-6 py-2 rounded-lg font-medium transition-colors shadow-lg"
                >
                    {t.reconnectDrive}
                </button>
            </div>
        )}

        {cloudGate && (
            <div role={cloudGate === 'denied' ? 'alert' : undefined} className="mx-auto mb-8 flex max-w-lg flex-col items-center gap-4 rounded-xl border border-slate-700 bg-slate-800/60 p-8 text-center">
                <div className="rounded-full bg-slate-900 p-3"><Lock className="text-sepia-400" size={32} aria-hidden="true" /></div>
                <div>
                    <h2 className="text-lg font-semibold text-slate-100">{cloudGate === 'denied' ? t.accessDeniedTitle : t.signInTitle}</h2>
                    <p className="mt-1 text-sm text-slate-400">{cloudGate === 'denied' ? t.accessDeniedDesc : t.signInDesc}</p>
                    {cloudGate === 'denied' && cloudEmail && <p className="mt-2 text-sm text-slate-300">{t.signedInAs} {cloudEmail}</p>}
                </div>
                {cloudGate === 'signin' ? (
                  <SignInGate language={language} config={storageService.cloudConfig()} link={signInLink} onGoogle={handleSignIn} onLink={loadData} />
                ) : (
                  <button type="button" onClick={handleSignOut} className="flex items-center gap-2 rounded-lg bg-slate-700 px-6 py-2 font-medium text-white transition-colors hover:bg-slate-600">
                    <LogOut size={18} aria-hidden="true" />{t.signOut}
                  </button>
                )}
                {signInError && <p role="alert" className="text-sm text-red-300">{t.signInFailed}</p>}
            </div>
        )}

        {cloudGate ? null : archiveProblem ? photosUnavailable : viewMode === 'tree' ? (
          !archiveBlocked && (treeLoadError ? (
            <div role="alert" className="rounded-xl border border-red-800 bg-red-950/30 p-6 space-y-4">
              <p>{t.treeLoadFailed}</p>
              <button type="button" onClick={() => void loadData()} className="rounded-lg bg-slate-700 px-4 py-2">{t.treeRetry}</button>
            </div>
          ) : tree.shown ? (
            <FamilyTree place={treePlace} goal={treeGoal} onPlaceChange={setTreePlace} tree={shownTree!} can={can} viewerId={viewer} checkDelete={checkDelete} family={family} directory={treeDirectory} photos={photos} language={language} onSave={tree.save} suggestions={tree.suggestions} onSuggestion={tree.handleSuggestions} waiting={tree.waiting} lost={tree.lost} onDismissLost={tree.dismissLost} />
          ) : <p role="status" className="py-20 text-center text-slate-400">{t.uploadLoadingArchive}</p>)
        ) : viewMode === 'documents' ? (
          !archiveBlocked && <DocumentsView place={documentPlace} onPlaceChange={setDocumentPlace} api={documents} can={can} family={family} directory={directory} familyGroups={familyGroups} knownLocations={allLocations}
            filters={documentFilters} onFiltersChange={next => { chosenMeanwhile('filters'); setDocumentFilters(next); }} isEditing={isEditing} onEditingChange={changeEditing} navigationEdge={navigationEdge} language={language} />
        ) : viewMode === 'upload' && can.edit ? (
          <div className="max-w-3xl mx-auto space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="text-center space-y-2">
              <h1 className="text-3xl font-bold text-white">{t.uploadTitle}</h1>
              <p className="text-slate-400">{t.uploadDesc}</p>
            </div>
            {photoLoadError ? photosUnavailable : <UploadZone onFileSelect={handleFileUpload} language={language} disabled={isLoading || archiveBlocked} progress={uploadProgress} />}
          </div>
        ) : (
          <div className="rk-gallery">
            <div className={`rk-titleband flex items-center gap-4 sm:gap-5 ${openSeries ? 'flex-wrap sm:flex-nowrap' : ''}`}>
              {/* Play: the gallery's hero action, a slideshow of the photos the filters show */}
              <button type="button" className="rk-hero-play" aria-label={t.playSlideshow}
                title={shownPhotos.length ? t.playSlideshow : t.playNoPhotos} aria-disabled={shownPhotos.length === 0}
                onClick={startSlideshow}>
                <Play size={22} fill="currentColor" strokeWidth={1.5} aria-hidden="true" />
              </button>
              <div className={`rk-titleblock ${openSeries ? 'order-first basis-full sm:order-none sm:basis-auto' : ''}`}>
                {openSeries && <button ref={seriesBackButton} type="button" onClick={closeSeries} aria-label={t.seriesBack} className="-ml-1 flex min-h-[44px] items-center gap-1.5 px-1 text-sm font-semibold text-ink-soft hover:text-ink sm:min-h-[28px]">
                  <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />{t.gallery}
                </button>}
                <div className="rk-title-line">
                  <h1>{openSeries ? openSeries.name : t.gallery}</h1>
                  {galleryMeta && !galleryLoading && !photoLoadError && <span className="rk-title-meta">{galleryMeta}</span>}
                </div>
              </div>
              {/* Review: like Play, it goes through the photos the filters show */}
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {openSeries && isEditing && <button type="button" onClick={() => openSeriesDialog(openSeries)} aria-label={t.seriesEdit} title={t.seriesEdit}
                  className="flex h-10 items-center gap-2 rounded border border-edge bg-paper px-3 text-sm font-semibold text-ink hover:bg-vellum lg:h-9">
                  <Pencil size={16} strokeWidth={1.5} aria-hidden="true" /><span className="hidden lg:inline">{t.seriesEdit}</span>
                </button>}
                {!archiveBlocked && <FamilySuggestionsButton family={family} suggestions={orphaned} language={language} />}
                <div className="hidden sm:block">{duplicatesButton}</div>
                {can.edit && !galleryLoading && !archiveBlocked && <ReviewButton photos={shownPhotos} index={directory.index} recognized={recognized} suggested={suggested} seriesFor={seriesFor} types={reviewTypes} onTypesChange={handleReviewTypesChange}
                  waiting={reviewQueue.length} onStart={startReview} language={language} />}
              </div>
            </div>

            <ArchiveToolbar filters={filters} onFiltersChange={handleFiltersChange} directory={directory} familyGroups={familyGroups} locations={photoLocations} language={language}
              isEditing={isEditing} onEditingChange={can.edit ? changeEditing : undefined} searchPlaceholder={t.searchPlaceholder} addLabel={t.uploadBtn} onAdd={upload} missingFilter rescanFilter={can.edit}
              sortControl={<PhotoSortControl sort={photoSort} onChange={handleSortChange} language={language} />} action={<>{selectButton}{duplicatesButton && <div className="sm:hidden">{duplicatesButton}</div>}</>} />

            <div className="pt-6 sm:pt-8">
            {showingNewUploads && (
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded border border-hairline bg-vellum px-4 py-2.5 text-sm text-ink">
                <span>{t.newUploads}: <span className="tabular-nums">{newUploads.length}</span></span>
                <button type="button" onClick={() => { chosenMeanwhile('filters'); setNewUpload(null); window.scrollTo(0, 0); }} className="min-h-[44px] rounded border border-edge bg-paper px-4 font-semibold hover:border-ink-soft sm:min-h-[36px]">{t.showAllPhotos}</button>
              </div>
            )}
            {/* Gallery Grid: a skeleton while the archive loads, then the prints */}
            {galleryLoading ? <PhotoGallerySkeleton label={t.loadingPhotos} /> : photoLoadError ? photosUnavailable : !archiveBlocked && shownPhotos.length === 0 ? (
                <div className="flex flex-col items-center gap-4 py-20 text-center">
                    <h2 className="text-[26px] leading-8 text-ink">{t.noPhotos}</h2>
                    {hasFilters(filters) && <button type="button" onClick={() => handleFiltersChange(emptyFilters)} className="flex min-h-[44px] items-center gap-2 rounded border border-edge bg-paper px-4 text-sm font-semibold text-ink hover:border-ink-soft sm:min-h-[36px]">
                      <FilterX size={16} strokeWidth={1.5} aria-hidden="true" />{t.resetFilters}
                    </button>}
                    {upload && <button type="button" onClick={upload} className="flex min-h-[44px] items-center gap-2 rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover sm:min-h-[36px]">
                      <PlusCircle size={16} strokeWidth={1.5} aria-hidden="true" />{t.uploadSome}
                    </button>}
                </div>
            ) : (
              <SeriesDrag enabled={groupSeries && isEditing && !dropWork?.saving && bulkResult?.state !== 'undoing'} photos={photos} selection={selection} series={allSeries} language={language} onDrop={dropPhotos}
                onNew={ids => { openSeriesDialog('add'); setNewSeries(ids); }} pairs={!openSeries}>
                {openSeries && <PhotoGallery key={`${openSeries.id}${JSON.stringify([filters, photoSort])}`} photos={shownPhotos} {...galleryProps} />}
                {/* Stays behind an open series, so that coming back finds it as it was. */}
                <div hidden={Boolean(openSeries)}>
                  <PhotoGallery key={JSON.stringify([showingNewUploads && newUpload, filters, photoSort])} photos={filteredPhotos} onSeriesClick={groupSeries ? handleSeriesClick : undefined} {...galleryProps} />
                </div>
              </SeriesDrag>
            )}
            </div>
            {/* The last prints can be scrolled clear of the bar. */}
            {selection && <div aria-hidden="true" className="h-32 sm:h-20" />}
          </div>
        )}
      </main>

      {selection && viewMode === 'gallery' && !archiveBlocked && !cloudGate && (
        <SelectionBar count={selectedPhotos.length} hidden={selectedPhotos.length - shownSelected} shown={shownPhotos.length}
          allShownSelected={shownPhotos.length > 0 && shownSelected === shownPhotos.length}
          onSelectAll={() => selectPhotos(shownPhotos.map(photo => photo.id), true)} onClear={() => setSelection(new Set())}
          onEdit={openBulkEdit} onSeries={groupSeries ? () => openSeriesDialog('add') : undefined} onDone={() => setSelection(null)} language={language} />
      )}
      {/* The dialogs are modal; this only places the message when their script is missing. */}
      {(bulkIds || seriesDialog) && <div className="fixed inset-x-0 bottom-[calc(57px+env(safe-area-inset-bottom))] z-50 mx-auto max-w-xl sm:bottom-6">
        {bulkIds && <BulkEditDialog photos={photos.filter(photo => bulkIds.includes(photo.id))} knownLocations={allLocations} language={language} onSave={saveBulkEdit} onClose={closeBulkEdit} />}
        {seriesDialog === 'add' && <AddToSeriesDialog photos={newSeries ? photos.filter(photo => newSeries.includes(photo.id)) : selectedPhotos} leftOut={photos.filter(photo => seriesChoice?.leftOut.includes(photo.id))} start={seriesChoice?.start} withoutSeries={Boolean(seriesChoice)} series={withSeries ? allSeries : collectSeries(photos)} language={language} onSave={saveSeries} onClose={closeBulkEdit} />}
        {seriesDialog && seriesDialog !== 'add' && <EditSeriesDialog series={seriesDialog} language={language} onSave={saveSeries} onClose={closeBulkEdit} />}
      </div>}
      {showDuplicates && <div className="fixed inset-x-0 bottom-[calc(57px+env(safe-area-inset-bottom))] z-50 mx-auto max-w-xl sm:bottom-6">
        <DuplicatesDialog pairs={duplicatePairs} only={comparing.only} canJoin={can.remove} owner={can.remove} state={isLoading || indexesLoading ? 'loading' : indexesMissing ? 'unread' : undefined} language={language}
          directory={directory} onShow={pair => void checkPair(pair)} onSeparate={saveSeparate} onJoin={handleJoin} onClose={() => setComparing(null)} />
      </div>}
      {dropWork && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(72px+env(safe-area-inset-bottom))] z-40 flex justify-center px-4 sm:bottom-6">
          <div role={dropWork.saving ? 'status' : 'alert'} className="pointer-events-auto flex items-center gap-3 rounded border border-hairline bg-paper px-4 py-2 text-sm text-ink shadow-float">
            <span className="min-w-0">{dropWork.saving ? t.bulkSaving : `${t.bulkFailed}: ${dropWork.left.length} / ${dropWork.total}. ${t.bulkFailedHelp}`}</span>
            {!dropWork.saving && <>
              <button type="button" onClick={() => movePhotos(dropWork.left, dropWork.total, dropWork.series)} className="min-h-[44px] shrink-0 px-2 font-semibold text-oxblood underline underline-offset-2 sm:min-h-[32px]">{t.bulkRetry}</button>
              <button type="button" onClick={() => { setDropWork(null); closeBulkEdit(); }} className="-mr-2 flex h-11 w-9 shrink-0 items-center justify-center rounded text-ink-soft hover:text-ink sm:h-8" aria-label={t.dismiss} title={t.dismiss}>
                <X size={16} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </>}
          </div>
        </div>
      )}
      {bulkResult && !selection && !reviewOpen && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(72px+env(safe-area-inset-bottom))] z-40 flex justify-center px-4 sm:bottom-6">
          {bulkMessage}
        </div>
      )}

      {/* Phone page tabs (Rieky v2 bottom bar) */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-3 border-t border-hairline bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md sm:hidden" aria-label={t.appTitle}>
        {pageTabs.map(({ mode, to, label, Icon }) => (
          <AddressLink key={mode} to={to} onOpen={() => openPage(mode)} aria-current={viewMode === mode ? 'page' : undefined}
            className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 border-t-2 text-xs font-semibold ${viewMode === mode ? 'border-oxblood text-oxblood' : 'border-transparent text-ink-soft'}`}>
            <Icon size={20} strokeWidth={1.5} aria-hidden="true" />{label}
          </AddressLink>
        ))}
      </nav>

      {/* Toast (Rieky v2): passing news, bottom centre */}
      {uploadSummary && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(72px+env(safe-area-inset-bottom))] z-40 flex justify-center px-4 sm:bottom-6">
          <div role="status" className="pointer-events-auto flex items-center gap-3 rounded border border-hairline bg-paper px-4 py-2.5 text-sm text-ink shadow-float animate-[rk-fade_.2s_ease-out]">
            <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${uploadNeedsAttention ? 'bg-oxblood' : 'bg-poplar'}`} />
            <span>
              {t.uploadComplete} · {t.uploadSaved}: {uploadSummary.saved} / {uploadSummary.total}
              {uploadSummary.failed > 0 && ` · ${t.uploadFailedCount}: ${uploadSummary.failed}`}
              {uploadSummary.incomplete > 0 && ` · ${t.scansIncomplete(uploadSummary.incomplete)}`}
            </span>
            <button type="button" onClick={() => setUploadSummary(null)} className="-mr-1 rounded p-1 text-ink-soft hover:text-ink" aria-label={t.dismiss} title={t.dismiss}>
              <X size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Waits for the other messages, which stand in the same place. */}
      {freshCompared && freshDuplicates > 0 && !uploadSummary && !bulkResult && !dropWork && !selection && !comparing && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(72px+env(safe-area-inset-bottom))] z-40 flex justify-center px-4 sm:bottom-6">
          <div role="status" className="pointer-events-auto flex items-center gap-3 rounded border border-hairline bg-paper px-4 py-2 text-sm text-ink shadow-float">
            <span>{t.duplicatesFound(freshDuplicates)}</span>
            <button type="button" onClick={() => { openDuplicates(freshIds); setFreshIds(new Set()); }} className="min-h-[44px] shrink-0 px-2 font-semibold text-oxblood underline underline-offset-2 sm:min-h-[32px]">{t.compare}</button>
            <button type="button" onClick={() => setFreshIds(new Set())} className="-mr-2 flex h-11 w-9 shrink-0 items-center justify-center rounded text-ink-soft hover:text-ink sm:h-8" aria-label={t.dismiss} title={t.dismiss}>
              <X size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Settings Modal */}
      {showSettings && (
        <div className="fixed inset-x-0 top-[var(--header-height)] z-50 mx-auto max-w-xl">
          <SettingsModal tab={settingsTab} onTabChange={setSettingsTab} can={member ? can : permissionsOf('owner')} family={cloudUser && can.managePeople && familyTree ? { people: familyTree.people, directory } : undefined} historyOf={cloudUser && member && can.edit ? family?.targets : undefined} language={language} onLanguageChange={handleLanguageChange} onClose={handleSettingsClosed} />
        </div>
      )}

      {/* Viewing / Editing Modals */}
      {selectedPhoto && (
          // An editor that could not be loaded says so on top of the page.
          <div className="[&>[role=alert]]:fixed [&>[role=alert]]:inset-x-0 [&>[role=alert]]:top-[var(--header-height)] [&>[role=alert]]:z-50 [&>[role=alert]]:mx-auto [&>[role=alert]]:max-w-xl">
            {editorOpen ? (
                <PhotoEditor
                    can={can}
                    family={family}
                    suggested={suggested}
                    key={selectedPhoto.id}
                    photo={selectedPhoto}
                    language={language}
                    onClose={() => setSelectedPhoto(null)} 
                    onUpdate={handlePhotoUpdate}
                    onAiResult={handleAiResult}
                    onDelete={handlePhotoDelete}
                    scanChanges={scanChanges}
                    onRemoveRestored={handleRemoveRestored}
                    onRotate={handleRotatePhoto}
                    onCompareAgain={compareAgain}
                    archivePhotos={photos}
                    familyPeople={familyTree?.people || []}
                    recognition={recognition}
                    onShowJobs={() => setShowJobs(true)}
                    jobsOpen={showJobs}
                    onSimilarityJobChange={setSimilarityJob}
                    directory={directory}
                    saveError={{ refused: t.noPermission, true: t.photoSaveFailed }[String(photoSaveErrors[selectedPhoto.id])]}
                    navigation={navigation}
                    onView={() => setIsEditing(false)}
                    showFaceTags={showFaceTags}
                    onShowFaceTagsChange={setShowFaceTags}
                    tool={photoTool}
                    onToolChange={setPhotoTool}
                    getCurrentPhoto={getCurrentPhoto}
                    reviewOthersLeft={reviewing ? navigationPhotos.length - 1 : undefined}
                    reviewMarks={reviewMarks}
                    reviewTypes={reviewTypes}
                    recognized={recognized}
                    seriesFor={seriesFor}
                    seriesAnswers={seriesAnswers}
                    reviewNotice={reviewOpen && showReviewNotice ? bulkMessage : undefined}
                    onReviewAnswer={endReviewNotice}
                />
            ) : (
                <Slideshow
                    photos={navigationPhotos}
                    photoId={selectedPhoto.id}
                    onPhotoChange={setSelectedPhoto}
                    autoPlay={presenting}
                    seconds={storageService.getSettings().slideSeconds}
                    directory={directory}
                    language={language}
                    onClose={() => setSelectedPhoto(null)}
                    onEdit={can.edit ? () => { setPresenting(false); setIsEditing(true); } : undefined}
                    action={family?.canSuggest ? (photo, onOpen) => <SuggestButton key={photo.id} family={family} kind="photo" targetId={photo.id} language={language} onOpen={onOpen} className="hover:text-on-plate" /> : undefined}
                />
            )}
          </div>
      )}
      {showJobs && <JobsPopup language={language} recognition={recognition} similarity={similarityJob} similarityIndexing={similarityIndexing} duplicateCheck={duplicateCheck} searchDataMissing={indexesMissing} onRetrySearchData={retryIndexes} readingSearchData={indexesLoading}
        waitingForArchive={isLoading || indexesLoading || indexesMissing || archiveBlocked || photoLoadError} onClose={() => setShowJobs(false)} />}
    </div>
  );
};

export default App;
