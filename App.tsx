
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Photo, FilterState, ViewMode, Language, FamilyTreeData, FamilyTreeSuggestion, FaceRecognitionIndex, PhotoSimilarityIndex } from './types';
import { applyTreeSuggestions } from './utils/treeSuggestions';
import { FamilyTree } from './components/FamilyTree';
import { PhotoGallerySkeleton } from './components/PhotoGallerySkeleton';
import { PhotoGallery } from './components/PhotoGallery';
import { PhotoEditor } from './components/PhotoEditor';
import { PhotoPresentation } from './components/PhotoPresentation';
import { Slideshow } from './components/Slideshow';
import { MultiFilter } from './components/MultiFilter';
import { useViewportEdge, type PhotoNavigationProps } from './components/PhotoNavigation';
import { UploadZone, UploadProgressPanel, type UploadProgress } from './components/UploadZone';
import { SettingsModal } from './components/SettingsModal';
import { JobsButton, JobsPopup, type PhotoSimilarityJob } from './components/JobsPopup';
import { translations } from './utils/translations';
import { Search, LayoutGrid, PlusCircle, Play, ListChecks, Users, Filter, MapPin, Settings, RefreshCw, AlertTriangle, GitBranch, LogIn, LogOut, Lock, X } from 'lucide-react';
import { storageService } from './services/storageService';
import { currentFirebaseUser, signInWithGoogle, signOutOfFirebase, isPermissionDenied } from './services/firebaseApp';
import { prepareImageUpload } from './utils/imageUpload';
import { collectArchivePeople } from './utils/people';
import { createPeopleDirectory, idKey, relinker, relinkPersonKey } from './utils/personDirectory';
import { getFamilyGroups } from './utils/familyRelationships';
import { collectArchiveLocations, locationKey } from './utils/locations';
import { displaySource } from './utils/thumbnails';
import { comparePhotoDates } from './utils/photoDates';
import { useBackgroundFaceRecognition } from './hooks/useBackgroundFaceRecognition';
import { useBackgroundPhotoSimilarity } from './hooks/useBackgroundPhotoSimilarity';
import { useAutomaticPhotoSuggestions } from './hooks/useAutomaticPhotoSuggestions';
import { applyAutomaticPhotoSuggestions, type SuggestionDomains } from './utils/automaticPhotoSuggestions';
import { similaritySourceRevision } from './services/sceneEmbedding';
import { withIndexes } from './utils/photoIndexes';
import { needsReview } from './utils/photoReview';
import { searchMatcher } from './utils/textSearch';
import { usePageScrollLock } from './hooks/useOverlay';

// Simple UUID generator fallback
const generateId = () => Math.random().toString(36).substr(2, 9);

const App: React.FC = () => {
  const [familyTree, setFamilyTree] = useState<FamilyTreeData | null>(null);
  const familyTreeRef = useRef(familyTree);
  familyTreeRef.current = familyTree;
  const [treeLoadError, setTreeLoadError] = useState(false);
  const [treeSuggestions, setTreeSuggestions] = useState<FamilyTreeSuggestion[]>([]);
  const [treeSaving, setTreeSaving] = useState(false);
  const loadVersion = useRef(0);
  const renderedArchiveVersion = loadVersion.current;
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [selectedPhoto, setSelectedPhoto] = useState<Photo | null>(null);
  const [photoSequence, setPhotoSequence] = useState<string[]>([]);
  // Review mode: the open photo belongs to a looping queue of photos with something to confirm.
  const [reviewing, setReviewing] = useState(false);
  // Slideshow: the filtered gallery's photo ids when Play was pressed, or null when closed.
  const [slideshowIds, setSlideshowIds] = useState<string[] | null>(null);
  const photosRef = useRef(photos);
  photosRef.current = photos;
  const [isEditing, setIsEditing] = useState<boolean>(true);
  // Kept here so the choice stays while moving between photos.
  const [showFaceTags, setShowFaceTags] = useState(true);
  const navigationEdge = useViewportEdge();
  usePageScrollLock(Boolean(selectedPhoto || slideshowIds));
  const [viewMode, setViewMode] = useState<ViewMode>('gallery');
  const [showSettings, setShowSettings] = useState(false);
  const [showJobs, setShowJobs] = useState(false);
  const [similarityJob, setSimilarityJob] = useState<PhotoSimilarityJob | null>(null);
  const [isLoading, setIsLoading] = useState(true); // the archive loads on start
  // Cloud search data (face signatures, scene fingerprints) arrives after the gallery; background jobs wait for it.
  const [indexesLoading, setIndexesLoading] = useState(false);

  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const [uploadSummary, setUploadSummary] = useState<{ saved: number; failed: number; total: number } | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Passing news fades after 4s; failures stay until dismissed (Rieky v2 Toast).
  useEffect(() => {
    if (!uploadSummary || uploadSummary.failed > 0) return;
    const timer = setTimeout(() => setUploadSummary(null), 4000);
    return () => clearTimeout(timer);
  }, [uploadSummary]);
  const uploadingRef = useRef(false);
  const [photoSaveErrors, setPhotoSaveErrors] = useState<Record<string, boolean>>({});
  const photoSaveVersions = useRef(new Map<string, number>());
  const committedPhotos = useRef(new Map<string, Photo>());
  const deletedPhotoIds = useRef(new Set<string>());
  const replacingPhotoIds = useRef(new Set<string>());
  const [photoMutations, setPhotoMutations] = useState(0);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [fsNeeded, setFsNeeded] = useState(false);
  // Cloud archive access: sign-in is required, and the rules may still refuse the account.
  const [cloudGate, setCloudGate] = useState<null | 'signin' | 'denied'>(null);
  const [cloudEmail, setCloudEmail] = useState<string | null>(null);
  const [signInError, setSignInError] = useState(false);
  const archiveBlocked = fsNeeded || cloudGate !== null;
  
  // Initialize language from storage service
  const [language, setLanguage] = useState<Language>(storageService.getSettings().language);
  const t = translations[language];

  // Filters
  const [filters, setFilters] = useState<FilterState>({
    searchTerm: '',
    people: [],
    locations: [],
    startDate: '',
    endDate: '',
  });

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
  const loadData = async () => {
    const version = ++loadVersion.current;
    photosRef.current = [];
    committedPhotos.current.clear();
    setPhotos([]);
    setSelectedPhoto(null);
    deletedPhotoIds.current.clear();
    replacingPhotoIds.current.clear();
    setIsLoading(true);
    setIndexesLoading(false);
    setFamilyTree(null);
    setTreeLoadError(false);
    setTreeSuggestions([]);
    try {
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
          const user = await currentFirebaseUser(cloudConfig);
          if (version !== loadVersion.current) return;
          setCloudEmail(user?.email || null);
          if (!user) { setCloudGate('signin'); setIsLoading(false); return; }
        } else setCloudEmail(null);
        setCloudGate(null);

        const [photoResult, treeResult, suggestionResult, aiSettingsResult] = await Promise.allSettled([
          storageService.loadPhotos(), storageService.loadFamilyTree(), storageService.loadTreeSuggestions(), storageService.loadSharedAiSettings(),
        ]);
        if (version !== loadVersion.current) return;
        if (photoResult.status === 'fulfilled') {
          photosRef.current = photoResult.value;
          committedPhotos.current = new Map(photoResult.value.map(photo => [photo.id, photo]));
          setPhotos(photoResult.value);
          void loadPhotoIndexes(version);
          void storageService.backfillThumbnails(photoResult.value, prepared => {
            if (version !== loadVersion.current || deletedPhotoIds.current.has(prepared.id)) return;
            setPhotos(current => current.map(photo => photo.id === prepared.id && displaySource(photo) === displaySource(prepared)
              ? { ...photo, thumbnailUrl: prepared.thumbnailUrl, thumbnailSource: prepared.thumbnailSource } : photo));
          }, () => version !== loadVersion.current);
        }
        else {
          setPhotos([]); console.error('Failed to load photos', photoResult.reason);
          if (isPermissionDenied(photoResult.reason)) setCloudGate('denied');
        }
        if (treeResult.status === 'fulfilled') setFamilyTree(treeResult.value);
        else { setTreeLoadError(true); console.error('Failed to load family tree', treeResult.reason); }
        // Without the shared AI keys everything but captions and restoration still works.
        if (aiSettingsResult.status === 'rejected') console.error('Failed to load the shared AI settings', aiSettingsResult.reason);
        // Suggestions are optional: failing to read them must not hide the tree.
        if (suggestionResult.status === 'fulfilled') setTreeSuggestions(suggestionResult.value.suggestions);
        else console.error('Failed to load family tree suggestions', suggestionResult.reason);
    } catch (e) {
        console.error("Failed to load photos", e);
    } finally {
        if (version === loadVersion.current) setIsLoading(false);
    }
  };

  // The gallery is already on screen; merge the search data into it as it arrives.
  const loadPhotoIndexes = async (version: number) => {
    setIndexesLoading(true);
    try {
      const indexes = await storageService.loadPhotoIndexes();
      if (version !== loadVersion.current || !indexes?.size) return;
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
    try { await signInWithGoogle(config); }
    catch (error) { console.error('Sign-in failed', error); setSignInError(true); return; }
    loadData();
  };

  const handleSignOut = async () => {
    const config = storageService.cloudConfig();
    if (config) await signOutOfFirebase(config);
    loadData();
  };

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
      setShowSettings(false);
      loadData();
      setLanguage(storageService.getSettings().language);
  };

  const handleFileUpload = async (files: FileList) => {
    if (uploadingRef.current || isLoading || files.length === 0) return;
    const selectedFiles = Array.from(files);
    const automatic = storageService.getSettings().suggestionMode === 'automatic';
    // Lock synchronously so two drop events cannot start competing batches.
    uploadingRef.current = true;
    setIsLoading(true);
    setUploadErrors([]);
    setUploadSummary(null);
    const failures: string[] = [];
    let imported = 0;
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
          await storageService.savePhoto({
            id: generateId(), originalUrl: prepared.dataUrl, fileName: prepared.fileName,
            uploadDate: Date.now(), description: '', people: [], tags: [], faceTags: [], dateOfPhoto: prepared.dateOfPhoto || '', isRestoring: false,
            ...(automatic ? { autoSuggestions: { faces: true, metadata: true } } : {}),
          });
          imported++;
        } catch (error) {
          console.error('Photo import failed', file.name, error);
          const name = (error as { name?: string })?.name;
          const reason = stage === 'conversion' ? t.uploadConvertFailed
            : name === 'QuotaExceededError' ? t.uploadStorageFull
            : name === 'NotAllowedError' || name === 'SecurityError' ? t.uploadPermissionDenied : t.uploadFailed;
          failures.push(`${file.name}: ${reason}`);
        }
        setUploadProgress(current => current && ({ ...current, completed: index + 1, saved: imported, failed: failures.length }));
      }
      if (imported > 0) {
        setUploadProgress(current => current && ({ ...current, currentFile: '', phase: 'refreshing' }));
        await loadData();
        setViewMode('gallery');
      }
    } finally {
      setUploadErrors(failures);
      setUploadSummary({ saved: imported, failed: failures.length, total: selectedFiles.length });
      setUploadProgress(null);
      setIsLoading(false);
      uploadingRef.current = false;
    }
  };

  const handlePhotoUpdate = async (updated: Photo) => {
    if (deletedPhotoIds.current.has(updated.id) || replacingPhotoIds.current.has(updated.id)) return;
    const previous = photosRef.current.find(photo => photo.id === updated.id);
    const committedBaseline = committedPhotos.current.get(updated.id) || previous;
    const archiveVersion = loadVersion.current;
    if (previous && previous.originalUrl === updated.originalUrl) {
      updated = { ...updated, originalRevision: previous.originalRevision, similarityIndex: previous.similarityIndex };
      const metadataChanged = previous.dateOfPhoto !== updated.dateOfPhoto || previous.location !== updated.location;
      const facesChanged = JSON.stringify(previous.faceTags) !== JSON.stringify(updated.faceTags) || JSON.stringify(previous.people) !== JSON.stringify(updated.people) || JSON.stringify(previous.personIds) !== JSON.stringify(updated.personIds);
      if (updated.autoSuggestions && (metadataChanged || facesChanged)) updated.autoSuggestions = { ...updated.autoSuggestions,
        ...(metadataChanged ? { metadata: false } : {}), ...(facesChanged ? { faces: false } : {}) };
      if (metadataChanged && updated.aiMetadata) {
        updated.aiMetadata = { ...updated.aiMetadata };
        if (previous.dateOfPhoto !== updated.dateOfPhoto) delete updated.aiMetadata.dateOfPhoto;
        if (previous.location !== updated.location) delete updated.aiMetadata.location;
      }
      if (previous.description !== updated.description && updated.aiMetadata?.description) {
        updated.aiMetadata = { ...updated.aiMetadata };
        delete updated.aiMetadata.description;
      }
    }
    if (previous && displaySource(previous) !== displaySource(updated)) {
      updated = { ...updated, thumbnailUrl: undefined, thumbnailSource: undefined };
    }
    const version = (photoSaveVersions.current.get(updated.id) || 0) + 1;
    photoSaveVersions.current.set(updated.id, version);
    setPhotoSaveErrors(current => ({ ...current, [updated.id]: false }));
    photosRef.current = photosRef.current.map(p => p.id === updated.id ? updated : p);
    setPhotos(prev => prev.map(p => p.id === updated.id ? updated : p));
    setSelectedPhoto(current => current?.id === updated.id ? updated : current);
    try {
        const saved = await storageService.savePhoto(updated, previous, committedBaseline);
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
    } catch (e) {
        console.error("Failed to save update", e);
        if (archiveVersion === loadVersion.current && version === photoSaveVersions.current.get(updated.id) && getCurrentPhoto(updated.id)?.originalUrl === updated.originalUrl) {
          setPhotoSaveErrors(current => ({ ...current, [updated.id]: true }));
        }
    }
  };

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

  const handleReplaceOriginal = async (id: string, originalUrl: string) => {
    const archiveVersion = loadVersion.current;
    const current = photosRef.current.find(photo => photo.id === id);
    if (!current || deletedPhotoIds.current.has(id) || replacingPhotoIds.current.has(id)) throw new Error('Photo unavailable');
    replacingPhotoIds.current.add(id);
    setPhotoMutations(count => count + 1);
    const version = (photoSaveVersions.current.get(id) || 0) + 1;
    photoSaveVersions.current.set(id, version);
    // Publish the new image only after it and its metadata have committed.
    try {
      const saved = await storageService.replaceOriginal(current, originalUrl);
      if (archiveVersion === loadVersion.current) committedPhotos.current.set(id, saved);
      photosRef.current = photosRef.current.map(photo => photo.id === id ? saved : photo);
      setPhotoSaveErrors(errors => ({ ...errors, [id]: false }));
      setPhotos(photos => photos.map(photo => photo.id === id ? saved : photo));
      setSelectedPhoto(photo => photo?.id === id ? saved : photo);
      for (const source of [current.originalUrl, current.restoredUrl, current.thumbnailUrl]) {
        if (source?.startsWith('blob:')) URL.revokeObjectURL(source);
      }
    } finally {
      replacingPhotoIds.current.delete(id);
      setPhotoMutations(count => count - 1);
    }
  };

  const handleSimilarityIndexSave = async (source: Photo, index: PhotoSimilarityIndex | null) => {
    if (renderedArchiveVersion !== loadVersion.current) throw new Error('Archive changed during similarity indexing');
    const before = getCurrentPhoto(source.id);
    if (!before || before.originalUrl !== source.originalUrl || similaritySourceRevision(before) !== similaritySourceRevision(source)) throw new Error('Photo changed during similarity indexing');
    await storageService.savePhotoSimilarity(source, index);
    if (renderedArchiveVersion !== loadVersion.current) return;
    const merge = (photo: Photo): Photo => {
      if (photo.id !== source.id || photo.originalUrl !== source.originalUrl || similaritySourceRevision(photo) !== similaritySourceRevision(source) || !getCurrentPhoto(source.id)) return photo;
      const next = { ...photo };
      if (index) next.similarityIndex = index; else delete next.similarityIndex;
      return next;
    };
    photosRef.current = photosRef.current.map(merge);
    setPhotos(photos => photos.map(merge));
    setSelectedPhoto(photo => photo ? merge(photo) : photo);
  };

  const handlePhotoDelete = async (id: string) => {
    const archiveVersion = loadVersion.current;
    if (deletedPhotoIds.current.has(id)) return;
    // Ignore stale editor/AI callbacks while deletion is queued and after it succeeds.
    deletedPhotoIds.current.add(id);
    setPhotoMutations(count => count + 1);
    try {
      await storageService.deletePhoto(id);
      photoSaveVersions.current.delete(id);
      if (archiveVersion === loadVersion.current) committedPhotos.current.delete(id);
      setPhotoSaveErrors(current => ({ ...current, [id]: false }));
      setPhotos(current => current.filter(photo => photo.id !== id));
      setSelectedPhoto(current => current?.id === id ? null : current);
      const removed = photos.find(photo => photo.id === id);
      for (const source of [removed?.originalUrl, removed?.restoredUrl, removed?.thumbnailUrl]) {
        if (source?.startsWith('blob:')) URL.revokeObjectURL(source);
      }
    } catch (error) {
      deletedPhotoIds.current.delete(id);
      throw error;
    } finally { setPhotoMutations(count => count - 1); }
  };
  const handlePhotoClick = (photo: Photo) => {
      // Keep the visible gallery order stable while dates or filtered metadata are edited.
      const sequence = filteredPhotos.map(item => item.id);
      setPhotoSequence(sequence.includes(photo.id) ? sequence : photos.map(item => item.id));
      setReviewing(false);
      setSelectedPhoto(photo);
  };

  // Who is in the tree and on which photos; names are shown and compared through this.
  const directory = useMemo(() => createPeopleDirectory(familyTree, photos, language), [familyTree, photos, language]);

  const filteredPhotos = useMemo(() => {
    let result = photos;

    if (filters.searchTerm.trim()) {
      const matches = searchMatcher(filters.searchTerm);
      result = result.filter(p => matches(p.description, p.notes, p.location, ...collectArchivePeople([p])));
    }

    // Several people or places: a photo matches when it has any of them.
    if (filters.people.length) {
      const keys = new Set(filters.people);
      result = result.filter(p => directory.onPhoto(p).some(person => keys.has(person.key)));
    }

    if (filters.locations.length) {
      const keys = new Set(filters.locations.map(locationKey));
      result = result.filter(p => !!p.location && keys.has(locationKey(p.location)));
    }

    // Year range: photos whose known year falls inside it; undated photos drop out once a bound is set.
    const fromYear = /^\d{4}$/.test(filters.startDate) ? Number(filters.startDate) : null;
    const toYear = /^\d{4}$/.test(filters.endDate) ? Number(filters.endDate) : null;
    if (fromYear !== null || toYear !== null) {
      result = result.filter(p => {
        const year = Number(/^(\d{4})/.exec(p.dateOfPhoto || '')?.[1]);
        return !!year && (fromYear === null || year >= fromYear) && (toYear === null || year <= toYear);
      });
    }
    
    const sortedResult = [...result].sort(comparePhotoDates);

    return sortedResult;
  }, [photos, filters, directory]);

  const photosById = useMemo(() => new Map(photos.map(photo => [photo.id, photo])), [photos]);
  const navigationPhotos = photoSequence
    .map(id => photosById.get(id))
    .filter((photo): photo is Photo => Boolean(photo))
    // Reviewed photos leave the queue once you move on from them.
    .filter(photo => !reviewing || photo.id === selectedPhoto?.id || needsReview(photo, directory.index));
  const selectedIndex = navigationPhotos.findIndex(photo => photo.id === selectedPhoto?.id);
  const navigatePhoto = (direction: -1 | 1) => {
    const total = navigationPhotos.length;
    const next = navigationPhotos[reviewing ? (selectedIndex + direction + total) % total : selectedIndex + direction];
    if (selectedIndex >= 0 && next) setSelectedPhoto(next);
  };
  const reviewQueue = useMemo(() => filteredPhotos.filter(photo => needsReview(photo, directory.index)), [filteredPhotos, directory]);
  const startReview = () => {
    if (!reviewQueue.length) return;
    setPhotoSequence(reviewQueue.map(photo => photo.id));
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

  const peopleOptions = useMemo(() => {
    const options = directory.people.map(person => ({ value: person.key, label: person.label, search: person.search }));
    // A chosen name that is no longer on any photo can still be unticked.
    const missing = filters.people.filter(key => !options.some(option => option.value === key));
    return [...missing.map(key => ({ value: key, label: key.replace(/^\w+:/, '') })), ...options];
  }, [directory, filters.people]);

  // Storage updated the photos of renamed people and of names that became shared; show the same here.
  const saveTree = async (next: FamilyTreeData, save: () => Promise<void>) => {
    const previous = familyTree?.people || [];
    setTreeSaving(true);
    try {
      await save();
      const relink = relinker(previous, next.people);
      if (relink.needed) {
        photosRef.current = photosRef.current.map(relink);
        for (const [id, photo] of committedPhotos.current) committedPhotos.current.set(id, relink(photo));
        setPhotos(current => current.map(relink));
        setSelectedPhoto(current => current && relink(current));
      }
      setFilters(current => {
        const people = [...new Set(current.people.map(key => relinkPersonKey(key, previous, next.people)))];
        return people.length === current.people.length && people.every((key, position) => key === current.people[position]) ? current : { ...current, people };
      });
      setFamilyTree(next);
    } finally { setTreeSaving(false); }
  };
  const handleTreeSave = (next: FamilyTreeData) => saveTree(next, () => storageService.saveFamilyTree(next));
  const handlePersonSave = (next: FamilyTreeData, personId: string) => saveTree(next, () => storageService.savePersonDetails(next, personId));

  // Confirming applies the suggestion like a manual edit; either way it then leaves the queue.
  // Several at once are saved as one change: a new person together with the relatives that build on them.
  const handleTreeSuggestion = async (suggestions: FamilyTreeSuggestion[], confirm: boolean) => {
    if (confirm) {
      if (!familyTree) return;
      await handleTreeSave(applyTreeSuggestions(familyTree, suggestions));
    }
    const latest = await storageService.loadTreeSuggestions();
    const done = new Set(suggestions.map(item => item.id));
    const remaining = latest.suggestions.filter(item => !done.has(item.id));
    await storageService.saveTreeSuggestions({ suggestions: remaining });
    setTreeSuggestions(remaining);
  };

  const locationOptions = useMemo(() => collectArchiveLocations(photos).map(place => ({ value: place, label: place })), [photos]);

  // People filter shortcuts from the family tree, seen from its starting person; members are filter options.
  const familyGroups = useMemo(() => {
    if (!familyTree) return [];
    const { groups, spouseGender } = getFamilyGroups(familyTree);
    const labels = {
      all: t.familyGroupAll, mother: t.familyGroupMother, father: t.familyGroupFather, own: t.familyGroupOwn,
      spouse: spouseGender === 'female' ? t.familyGroupWife : spouseGender === 'male' ? t.familyGroupHusband : t.familyGroupPartner,
    };
    return groups.map(group => ({ label: labels[group.key], members: group.members.map(idKey) }));
  }, [familyTree, t]);

  const recognition = useBackgroundFaceRecognition({
    photos,
    enabled: !isLoading && !indexesLoading && !archiveBlocked && !showSettings && !uploadProgress && photoMutations === 0 && !slideshowIds, // the slideshow gets the device to itself
    archiveKey: renderedArchiveVersion,
    priorityPhotoId: selectedPhoto?.id,
    getCurrentPhoto,
    onSaveIndex: handleFaceIndexSave,
  });
  const similarityIndexing = useBackgroundPhotoSimilarity({
    photos,
    enabled: !isLoading && !indexesLoading && !archiveBlocked && !showSettings && !uploadProgress && photoMutations === 0 && !slideshowIds, // the slideshow gets the device to itself
    archiveKey: renderedArchiveVersion,
    priorityPhotoId: selectedPhoto?.id,
    getCurrentPhoto,
    onSaveIndex: handleSimilarityIndexSave,
  });

  const handleAutomaticSuggestions = async (source: Photo, domains: SuggestionDomains, isCurrent: () => boolean) => {
    const archiveVersion = loadVersion.current;
    const valid = () => archiveVersion === loadVersion.current && isCurrent();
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
    enabled: storageService.getSettings().suggestionMode === 'automatic' && !isLoading && !indexesLoading && !archiveBlocked && !showSettings && !uploadProgress && !treeSaving && !treeLoadError && photoMutations === 0 && !slideshowIds, // the slideshow gets the device to itself
    archiveKey: renderedArchiveVersion, faceIndexing: recognition, sceneIndexing: similarityIndexing,
    getCurrentPhoto, onApply: handleAutomaticSuggestions,
  });

  // Facts under the gallery title: how many photos the filters show, the years they span, and how many people the archive knows.
  // Loading the archive (not an upload, which keeps the gallery on screen) with nothing to show yet.
  const galleryLoading = isLoading && !uploadProgress && photos.length === 0;
  const galleryMeta = useMemo(() => {
    const years = filteredPhotos.map(photo => /^(\d{4})/.exec(photo.dateOfPhoto || '')?.[1]).filter(Boolean).map(Number);
    const span = years.length ? (Math.min(...years) === Math.max(...years) ? `${years[0]}` : `${Math.min(...years)}–${Math.max(...years)}`) : '';
    const peopleTotal = familyTree?.people.length || directory.people.length;
    return [`${filteredPhotos.length} ${t.photosCount}`, span, peopleTotal ? `${peopleTotal} ${t.peopleCount}` : ''].filter(Boolean).join(' · ');
  }, [filteredPhotos, familyTree, directory, t]);


  const iconButton = 'inline-flex h-11 w-11 items-center justify-center rounded text-ink-soft transition-colors hover:text-ink disabled:text-sepia sm:h-10 sm:w-10'; // header: hover darkens the ink, no background
  const pageTabs = [
    { mode: 'gallery', label: t.gallery, Icon: LayoutGrid },
    { mode: 'tree', label: t.familyTree, Icon: GitBranch },
  ] as const;
  const activeFilterCount = filters.people.length + filters.locations.length + (filters.startDate || filters.endDate ? 1 : 0);
  const filterSelects = (
    <>
      <MultiFilter label={t.allPeople} icon={Users} options={peopleOptions} selected={filters.people}
        onChange={people => setFilters(prev => ({ ...prev, people }))} clearLabel={t.clearSelection} emptyLabel={t.noneYet}
        groups={familyGroups} groupsLabel={t.familyGroups} optionsLabel={t.peopleList} searchLabel={t.searchInList} noMatchesLabel={t.noMatches} />
      <MultiFilter label={t.allPlaces} icon={MapPin} options={locationOptions} selected={filters.locations}
        onChange={locations => setFilters(prev => ({ ...prev, locations }))} clearLabel={t.clearSelection} emptyLabel={t.noneYet}
        searchLabel={t.searchInList} noMatchesLabel={t.noMatches} />
      <div role="group" aria-label={t.yearRange} className="flex items-center gap-1.5">
        {(['startDate', 'endDate'] as const).map((field, index) => <React.Fragment key={field}>
          {index === 1 && <span aria-hidden="true" className="text-ink-soft">–</span>}
          <input type="number" inputMode="numeric" min={1800} max={2100} step={1}
            aria-label={field === 'startDate' ? t.yearFrom : t.yearTo} placeholder={field === 'startDate' ? t.yearFrom : t.yearTo}
            value={filters[field]} onChange={(e) => setFilters(prev => ({...prev, [field]: e.target.value.slice(0, 4)}))}
            className="h-10 w-full min-w-0 rounded border border-edge bg-paper px-2.5 text-sm tabular-nums text-ink [appearance:textfield] placeholder:text-ink-soft focus:border-oxblood focus:outline-none lg:h-9 lg:w-[92px] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
        </React.Fragment>)}
      </div>
    </>
  );

  return (
    <div className={`${viewMode === 'tree' ? 'flex h-dvh flex-col overflow-hidden' : 'min-h-screen'} pb-[calc(57px+env(safe-area-inset-bottom))] text-ink font-sans sm:pb-0`}>
      {/* App header (Rieky v2 AppHeader): brand, underlined page tabs, quiet icon buttons */}
      <header className="app-header rk-painted sticky top-0 z-30 shrink-0">
        <span aria-hidden="true" className="rk-backdrop rk-backdrop-header" />
        <div className="flex h-[var(--header-height)] items-center gap-2 px-4 sm:gap-4 sm:px-6 lg:px-8">
          <button type="button" className="flex shrink-0 items-center gap-2 ftb-brand" data-brand="family-time-box" onClick={() => setViewMode('gallery')} aria-label={t.appTitle}>
            <span aria-hidden="true" className="ftb-brand-symbol" />
            <span className="ftb-brand-wordmark">{t.appTitle}</span>
          </button>

          <nav className="ml-auto hidden h-full items-stretch gap-1 sm:flex" aria-label={t.appTitle}>
            {pageTabs.map(({ mode, label, Icon }) => (
              <button key={mode} type="button" onClick={() => setViewMode(mode)} aria-current={viewMode === mode ? 'page' : undefined}
                className={`flex items-center gap-2 border-b-2 px-3 pt-0.5 text-sm font-semibold transition-colors ${viewMode === mode ? 'border-oxblood text-ink' : 'border-transparent text-ink-soft hover:text-ink'}`}>
                <Icon size={18} strokeWidth={1.5} aria-hidden="true" />{label}
              </button>
            ))}
          </nav>

          <div className="app-header-actions ml-auto flex shrink-0 items-center gap-0.5 sm:ml-2">
            {(isLoading || uploadProgress) && !(viewMode === 'gallery' && galleryLoading) && <RefreshCw className="mx-2 animate-spin text-ink-soft" size={18} aria-hidden="true" />}
            <JobsButton language={language} onClick={() => setShowJobs(true)} expanded={showJobs}
              active={!isLoading && !archiveBlocked && ((recognition.running && !recognition.paused) || (similarityIndexing.running && !similarityIndexing.paused))} />
            <button type="button" onClick={() => setShowSettings(true)} className={iconButton} title={t.settings} aria-label={t.settings} disabled={Boolean(uploadProgress) || treeSaving}>
              <Settings size={20} strokeWidth={1.5} aria-hidden="true" />
            </button>
            {cloudEmail && (
              <button type="button" onClick={handleSignOut} className={iconButton}
                title={`${t.signOut} (${cloudEmail})`} aria-label={`${t.signOut} (${cloudEmail})`} disabled={Boolean(uploadProgress) || treeSaving}>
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
                  <button type="button" onClick={handleSignIn} className="flex items-center gap-2 rounded-lg bg-sepia-700 px-6 py-2 font-medium text-on-oxblood shadow-lg transition-colors hover:bg-sepia-600">
                    <LogIn size={18} aria-hidden="true" />{t.signInButton}
                  </button>
                ) : (
                  <button type="button" onClick={handleSignOut} className="flex items-center gap-2 rounded-lg bg-slate-700 px-6 py-2 font-medium text-white transition-colors hover:bg-slate-600">
                    <LogOut size={18} aria-hidden="true" />{t.signOut}
                  </button>
                )}
                {signInError && <p role="alert" className="text-sm text-red-300">{t.signInFailed}</p>}
            </div>
        )}

        {cloudGate ? null : viewMode === 'tree' ? (
          !archiveBlocked && (treeLoadError ? (
            <div role="alert" className="rounded-xl border border-red-800 bg-red-950/30 p-6 space-y-4">
              <p>{t.treeLoadFailed}</p>
              <button type="button" onClick={loadData} className="rounded-lg bg-slate-700 px-4 py-2">{t.treeRetry}</button>
            </div>
          ) : familyTree ? (
            <FamilyTree tree={familyTree} directory={directory} photos={photos} language={language} onSave={handleTreeSave} onPersonSave={handlePersonSave} suggestions={treeSuggestions} onSuggestion={handleTreeSuggestion} />
          ) : <p role="status" className="py-20 text-center text-slate-400">{t.uploadLoadingArchive}</p>)
        ) : viewMode === 'upload' ? (
          <div className="max-w-3xl mx-auto space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="text-center space-y-2">
              <h1 className="text-3xl font-bold text-white">{t.uploadTitle}</h1>
              <p className="text-slate-400">{t.uploadDesc}</p>
            </div>
            <UploadZone onFileSelect={handleFileUpload} language={language} disabled={isLoading || archiveBlocked} progress={uploadProgress} />
          </div>
        ) : (
          <div className="rk-gallery">
            <div className="rk-titleband flex items-center gap-4 sm:gap-5">
              {/* Play: the gallery's hero action, a slideshow of the photos the filters show */}
              <button type="button" className="rk-hero-play" aria-label={t.playSlideshow}
                title={filteredPhotos.length ? t.playSlideshow : t.playNoPhotos} aria-disabled={filteredPhotos.length === 0}
                onClick={() => { if (filteredPhotos.length) setSlideshowIds(filteredPhotos.map(photo => photo.id)); }}>
                <Play size={22} fill="currentColor" strokeWidth={1.5} aria-hidden="true" />
              </button>
              <div className="rk-titleblock">
                <div className="rk-title-line">
                  <h1>{t.gallery}</h1>
                  {galleryMeta && !galleryLoading && <span className="rk-title-meta">{galleryMeta}</span>}
                </div>
              </div>
              {/* Review: like Play, it goes through the photos the filters show */}
              {!galleryLoading && !archiveBlocked && <button type="button" onClick={startReview} aria-disabled={reviewQueue.length === 0}
                title={reviewQueue.length ? t.reviewStart : t.reviewNothing}
                className="ml-auto flex h-10 shrink-0 items-center gap-2 rounded border border-edge bg-paper px-4 text-sm font-semibold text-ink hover:border-ink-soft aria-disabled:cursor-not-allowed aria-disabled:text-ink-soft aria-disabled:hover:border-edge lg:h-9">
                <ListChecks size={16} strokeWidth={1.5} aria-hidden="true" />{t.review}{reviewQueue.length > 0 && <span className="tabular-nums text-oxblood">({reviewQueue.length})</span>}
              </button>}
            </div>

            {/* Toolbar (Rieky v2): thin, sticky under the header */}
            <div className="rk-painted sticky top-[var(--header-height)] z-20 -mx-4 border-b border-hairline px-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
              <span aria-hidden="true" className="rk-backdrop rk-backdrop-faint" />
              <div className="flex min-h-[var(--toolbar-height)] flex-wrap items-center gap-x-3 gap-y-2 py-2">
                <label className="relative min-w-0 flex-1 basis-40 lg:max-w-xs">
                  <span className="sr-only">{t.searchPlaceholder}</span>
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-soft" size={18} strokeWidth={1.5} aria-hidden="true" />
                  <input
                    type="search"
                    placeholder={t.searchPlaceholder}
                    value={filters.searchTerm}
                    onChange={(e) => setFilters(prev => ({...prev, searchTerm: e.target.value}))}
                    className="h-10 w-full rounded border border-edge bg-paper pl-9 pr-3 text-[15px] text-ink focus:border-oxblood focus:outline-none lg:h-9"
                  />
                </label>
                <div className="hidden items-center gap-2 lg:flex">{filterSelects}</div>
                <button type="button" onClick={() => setFiltersOpen(open => !open)} aria-expanded={filtersOpen} aria-controls="gallery-filters"
                  className="flex h-10 shrink-0 items-center gap-2 rounded border border-edge bg-paper px-3 text-sm font-semibold text-ink lg:hidden">
                  <Filter size={16} strokeWidth={1.5} aria-hidden="true" />{t.filter}{activeFilterCount > 0 && <span className="text-oxblood">({activeFilterCount})</span>}
                </button>
                {/* The view's own actions, at the end of the row */}
                <div className="ml-auto flex shrink-0 items-center gap-4">
                  <button
                    type="button" role="switch" aria-checked={isEditing}
                    onClick={() => setIsEditing(current => !current)}
                    className="flex min-h-[44px] items-center gap-2 text-sm font-semibold text-ink lg:min-h-[36px]"
                  >
                    <span aria-hidden="true" className={`flex h-5 w-9 shrink-0 items-center rounded-full border p-0.5 transition-colors ${isEditing ? 'border-action bg-action' : 'border-edge bg-paper'}`}>
                      <span className={`h-3.5 w-3.5 rounded-full transition-transform ${isEditing ? 'translate-x-4 bg-on-action' : 'bg-ink-soft'}`} />
                    </span>
                    {t.editMode}
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('upload')}
                    aria-label={t.uploadBtn}
                    className="flex h-10 items-center justify-center gap-2 rounded bg-action px-4 text-sm font-semibold text-on-action transition-colors hover:bg-action-hover lg:h-9"
                  >
                    <PlusCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                    <span className="hidden sm:inline">{t.uploadBtn}</span>
                  </button>
                </div>
              </div>
              {filtersOpen && <div id="gallery-filters" className="flex flex-col gap-2 pb-3 lg:hidden">{filterSelects}</div>}
            </div>

            <div className="pt-6 sm:pt-8">
            {/* Gallery Grid: a skeleton while the archive loads, then the prints */}
            {galleryLoading ? <PhotoGallerySkeleton label={t.loadingPhotos} /> : !archiveBlocked && filteredPhotos.length === 0 ? (
                <div className="flex flex-col items-center gap-4 py-20 text-center">
                    <h2 className="text-[26px] leading-8 text-ink">{t.noPhotos}</h2>
                    <button type="button" onClick={() => setViewMode('upload')} className="flex min-h-[44px] items-center gap-2 rounded bg-action px-4 text-sm font-semibold text-on-action hover:bg-action-hover sm:min-h-[36px]">
                      <PlusCircle size={16} strokeWidth={1.5} aria-hidden="true" />{t.uploadSome}
                    </button>
                </div>
            ) : (
                <PhotoGallery
                  key={JSON.stringify(filters)}
                  photos={filteredPhotos}
                  onPhotoClick={handlePhotoClick}
                  language={language}
                  peopleLabels={photo => directory.onPhoto(photo).map(directory.label)}
                  showPlaces={storageService.getSettings().showPlaces !== false}
                />
            )}
            </div>
          </div>
        )}
      </main>

      {/* Phone page tabs (Rieky v2 bottom bar) */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-2 border-t border-hairline bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md sm:hidden" aria-label={t.appTitle}>
        {pageTabs.map(({ mode, label, Icon }) => (
          <button key={mode} type="button" onClick={() => setViewMode(mode)} aria-current={viewMode === mode ? 'page' : undefined}
            className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 border-t-2 text-xs font-semibold ${viewMode === mode ? 'border-oxblood text-oxblood' : 'border-transparent text-ink-soft'}`}>
            <Icon size={20} strokeWidth={1.5} aria-hidden="true" />{label}
          </button>
        ))}
      </nav>

      {/* Toast (Rieky v2): passing news, bottom centre */}
      {uploadSummary && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(72px+env(safe-area-inset-bottom))] z-40 flex justify-center px-4 sm:bottom-6">
          <div role="status" className="pointer-events-auto flex items-center gap-3 rounded border border-hairline bg-paper px-4 py-2.5 text-sm text-ink shadow-float animate-[rk-fade_.2s_ease-out]">
            <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${uploadSummary.failed > 0 ? 'bg-oxblood' : 'bg-poplar'}`} />
            <span>
              {t.uploadComplete} · {t.uploadSaved}: {uploadSummary.saved} / {uploadSummary.total}
              {uploadSummary.failed > 0 && ` · ${t.uploadFailedCount}: ${uploadSummary.failed}`}
            </span>
            <button type="button" onClick={() => setUploadSummary(null)} className="-mr-1 rounded p-1 text-ink-soft hover:text-ink" aria-label={t.dismiss} title={t.dismiss}>
              <X size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Settings Modal */}
      {showSettings && (
        <SettingsModal 
            currentLanguage={language}
            onLanguageChange={handleLanguageChange}
            onClose={handleSettingsClosed}
        />
      )}

      {/* Viewing / Editing Modals */}
      {selectedPhoto && (
          <>
            {isEditing || reviewing ? (
                <PhotoEditor
                    key={selectedPhoto.id}
                    photo={selectedPhoto}
                    language={language}
                    onClose={() => setSelectedPhoto(null)} 
                    onUpdate={handlePhotoUpdate}
                    onDelete={handlePhotoDelete}
                    onReplaceOriginal={handleReplaceOriginal}
                    archivePhotos={photos}
                    familyPeople={familyTree?.people || []}
                    recognition={recognition}
                    onShowJobs={() => setShowJobs(true)}
                    jobsOpen={showJobs}
                    onSimilarityJobChange={setSimilarityJob}
                    directory={directory}
                    saveError={photoSaveErrors[selectedPhoto.id] ? t.photoSaveFailed : null}
                    navigation={navigation}
                    onView={() => setIsEditing(false)}
                    showFaceTags={showFaceTags}
                    onShowFaceTagsChange={setShowFaceTags}
                    getCurrentPhoto={getCurrentPhoto}
                    reviewOthersLeft={reviewing ? navigationPhotos.length - 1 : undefined}
                />
            ) : (
                <PhotoPresentation
                    key={selectedPhoto.id}
                    photo={selectedPhoto}
                    directory={directory}
                    language={language}
                    onClose={() => setSelectedPhoto(null)}
                    onEdit={() => setIsEditing(true)}
                    navigation={navigation}
                />
            )}
          </>
      )}
      {slideshowIds && (
        <Slideshow photos={slideshowIds.map(id => photosById.get(id)).filter((photo): photo is Photo => Boolean(photo))}
          directory={directory} language={language} seconds={storageService.getSettings().slideSeconds} onClose={() => setSlideshowIds(null)} />
      )}
      {showJobs && <JobsPopup language={language} recognition={recognition} similarity={similarityJob} similarityIndexing={similarityIndexing}
        waitingForArchive={isLoading || indexesLoading || archiveBlocked} onClose={() => setShowJobs(false)} />}
    </div>
  );
};

export default App;
