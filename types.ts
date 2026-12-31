
export interface FaceTag {
  id: string;
  name: string;
  personId?: string; // Stable family-tree identity when available.
  aiSuggested?: boolean; // Tentative until a user confirms this identity.
  aiAddedPerson?: boolean; // Whether the tentative tag also introduced the photo-level name.
  suggestedBy?: string; // e.g. 'Claude' when proposed through the MCP connector.
  x: number; // Percentage 0-100
  y: number; // Percentage 0-100
}

/** Clockwise. */
export type QuarterTurns = 1 | 2 | 3;

/**
 * Which part of the original scan the restored version shows, in percent of the scan after it was turned
 * by `turns` (only restorations from when rotating was a part of restoring). The edges can lie slightly outside the scan.
 */
export interface RestoredFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  turns?: QuarterTurns;
}

/** Another scan of the same print, with its own enhanced version. The addresses are the stored ones, not those a page shows. */
export interface ScanRef {
  id: string;
  originalUrl: string;
  fileName: string;
  width?: number; // Of the original; both missing when it could not be read.
  height?: number;
  needsRescan?: boolean;
  restoredUrl?: string;
  restoredFrame?: RestoredFrame;
}

/** A tiny grayscale copy of an original, for finding likely duplicates. */
export interface GrayCopy { width: number; height: number; data: string } // base64, one byte a pixel, longest side 64

/** Where one scan lies in another. `frame` places points of the outer photo on the inner one, as RestoredFrame does. */
export interface ScanMatch { similarity: number; outer: 'first' | 'second'; frame: RestoredFrame }

export interface DuplicateMatch extends ScanMatch { photoId: string; originalRevision: string } // this photo is 'first'

export interface DuplicateIndex { version: number; originalRevision: string; copy: GrayCopy; matches?: DuplicateMatch[] } // no matches: not compared yet

export interface FaceRecognitionIndex {
  modelId: string;
  faces: Array<{
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
    confidence: number;
    embedding: number[];
  }>;
}

export interface SceneDescriptor {
  embedding: number[];
  gray: number[];
  mean: number;
  deviation: number;
  saturation: number;
  aspect: number;
}

export interface PhotoSimilarityIndex {
  modelId: string;
  preprocessingVersion: number;
  originalRevision: string;
  descriptor: SceneDescriptor;
}

export interface AiMetadataValue {
  value: string;
  sourcePhotoIds: string[];
  suggestedBy?: string; // e.g. 'Claude' when proposed through the MCP connector, 'file' when the photo's file says so.
  reason?: string; // Short evidence shown to the reviewer.
}

/** The event a photo belongs to, stored on each of its photos. */
export interface SeriesRef {
  id: string;
  name: string;
  cover?: boolean; // This photo stands for the series in the gallery.
}

/** What the file of one scan says, in its own words, and what is known about that file and its print. */
export interface FileDetails {
  fileName?: string; // At upload; missing when somebody entered the first detail by hand.
  path?: string;
  originalScan?: string;
  printSize?: string; // "9 × 13 cm"
  printSizeCalculated?: true; // From pixels and resolution.
  back?: string; // Text on the back of the print.
  title?: string;
  comment?: string;
  commentSource?: 'ImageDescription'; // Where scanners write their own text, too; missing for every other source.
  subject?: string;
  author?: string;
  keywords?: string[];
  taken?: string; // YYYY-MM-DDTHH:mm:ss, by a camera.
  camera?: { make: string; model?: string };
  gps?: { latitude: number; longitude: number };
  byClaude?: true; // Title and comment were written by the scan agent.
}

export interface Photo {
  id: string;
  originalUrl: string; // Base64 or Blob URL
  originalRevision?: string; // Stable across sessions; changes only with the original image.
  restoredUrl?: string; // Base64 or Blob URL
  restoredFrame?: RestoredFrame; // Missing when the restored version shows the whole scan, or was made before this was measured.
  thumbnailUrl?: string; // Small persisted preview; never used for editing or export
  thumbnailSource?: 'original' | 'restored';
  fileName: string;
  uploadDate: number;
  
  // Metadata
  description: string;
  notes?: string; // Internal notes: background for AI descriptions, never shown in the viewer or slideshow.
  location?: string;
  people: string[];
  personIds?: string[]; // Tree ids of people chosen for this photo; they tell people with the same name apart.
  taggedAt?: Record<string, number>; // When a person (by person key) was last put on this photo by hand.
  tags: string[];
  series?: SeriesRef; // A wedding, a trip…; one at most.
  faceTags: FaceTag[]; // Spatial tags, positioned on the original scan (utils/restoredFrame.ts places them on the restored version)
  rejectedFaces?: { x: number; y: number; name: string; personId?: string }[]; // The face at this point is not this person.
  faceRecognition?: FaceRecognitionIndex; // Derived only from the current original scan.
  similarityIndex?: PhotoSimilarityIndex;
  duplicateCheck?: DuplicateIndex;
  dateOfPhoto: string; // YYYY, YYYY-MM, YYYY-MM-DD, or an empty string when unknown.
  
  needsRescan?: boolean; // About the shown scan. False: switched off by hand, so the app does not set it again.
  separateFrom?: string[]; // Ids of photos the family called different ones; written on one photo of the pair.
  rescanOf?: string; // Id of the photo this one was added as a better scan of (by the connector), until they are joined.
  // What the family declined about series, so that it is not suggested again (utils/seriesSuggestions.ts).
  notInSeries?: string[]; // Ids of series the photo does not belong to.
  notWith?: string[]; // Ids of photos it does not form a series with; written on one photo of the pair.
  notFromSeries?: { date?: string; location?: string }; // The date or place of its series that is not this photo's.
  mergedIds?: string[]; // Ids of photos that were joined into this one.
  otherScans?: ScanRef[]; // The shown scan is in originalUrl and restoredUrl.
  fileDetails?: Record<string, FileDetails>; // By scan id; only editors and the owner have them.

  // What the family is not sure about; set by hand, unlike aiMetadata.
  unconfirmed?: { date?: boolean; location?: boolean; people?: { name: string; personId?: string }[] };

  // Automatic application is opted into only for photos uploaded in automatic mode.
  // file: the name in the file still waits for the faces.
  autoSuggestions?: { faces: boolean; metadata: boolean; file?: boolean };
  aiMetadata?: { dateOfPhoto?: AiMetadataValue; location?: AiMetadataValue; description?: AiMetadataValue };

  // Not used any more: older versions saved true here while they restored the photo.
  // What runs now is in services/aiRequests.ts.
  isRestoring: boolean;
}

/** Someone who sent or received a document. The tree id wins over the name when both are known. */
export interface Correspondent {
  name: string;
  personId?: string;
  unconfirmed?: boolean; // The family is not sure about this person.
}

export interface DocumentPage {
  id: string;
  fileName: string;
  originalUrl: string;
  restoredUrl?: string;
  thumbnailUrl: string; // Preview of the restored page when there is one, otherwise of the original.
  aspect: number; // Width / height of the page.
}

/** A letter, ID, magazine…: one or more scanned pages, in reading order, with one set of details. */
export interface ArchiveDocument {
  id: string;
  name?: string; // What the family calls it; missing on documents saved before names existed.
  pages: DocumentPage[];
  uploadDate: number;
  /** Shown as authors; the stored name stays. */
  senders: Correspondent[];
  recipients: Correspondent[];
  date: string; // YYYY, YYYY-MM, YYYY-MM-DD, or an empty string when unknown.
  location: string;
  description: string;
  notes: string; // Internal notes, never shown in the viewer.
  unconfirmed?: { date?: boolean; location?: boolean };
}

export interface FilterState {
  searchTerm: string;
  people: string[]; // person keys (utils/personDirectory): photos with any of these people (empty: everyone)
  locations: string[]; // photos taken at any of these places (empty: everywhere)
  startDate: string; // From year (YYYY), inclusive; empty for no lower bound.
  endDate: string; // To year (YYYY), inclusive; empty for no upper bound.
  rescan?: boolean; // only photos whose scan is to be made again
  missing?: MissingDetail[]; // only photos without any of these (empty: all photos)
}

export type MissingDetail = 'date' | 'place' | 'person';

export type ViewMode = 'gallery' | 'upload' | 'view' | 'tree' | 'documents';

export type Language = 'en' | 'sk';

export type StorageType = 'local' | 'cloud' | 'filesystem';

export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

export interface AppSettings {
  suggestionMode?: 'manual' | 'automatic'; // Existing installations remain manual.
  language: Language;
  storageType?: StorageType; // Missing: the saved settings could not be read, so no archive may be opened until one is chosen.
  slideSeconds?: number; // Slideshow: seconds per photo (default 10).
  showPlaces?: boolean; // Photos: place next to the date under each photo (default on).
  groupSeries?: boolean; // Photos: one item per photo series (default on).
  firebaseConfig?: FirebaseConfig;
}
export interface AvatarCrop {
  x: number; // Center as a percentage of the full image.
  y: number;
  zoom: number; // Relative to a square covering the shorter image dimension.
}

export interface FamilyTreePerson {
  id: string;
  name: string; // Combined display name, also used by existing photo tags.
  firstName?: string;
  lastName?: string;
  maidenName?: string; // Missing inherits from the father; an empty string is an explicit blank.
  descriptionName?: string; // Preferred wording in generated captions; not a photo-tag identity.
  locations?: string[]; // Optional places associated with this person.
  location?: string; // Legacy single location, migrated when loading the tree.
  avatarCrop?: AvatarCrop;
  avatarPhotoId?: string; // Archive photo reference; never persist a session Blob URL.
  birthDate?: string; // YYYY, YYYY-MM, YYYY-MM-DD, or --MM when only the month is known.
  deathDate?: string;
  living?: true; // The family confirmed that the person still lives; never together with a date of death.
  relationshipGender?: 'male' | 'female'; // Optional preference for gendered relationship titles.
}

export interface FamilyTreeFamily {
  id: string;
  parentIds: string[];
  childIds: string[];
}

export interface FamilyTreeData {
  rootId: string | null;
  people: FamilyTreePerson[];
  families: FamilyTreeFamily[];
}

/** Details a suggestion may fill in; existing values are never overwritten. */
export interface FamilyTreeSuggestionDetails {
  birthDate?: string;
  deathDate?: string;
  locations?: string[];
  maidenName?: string;
  relationshipGender?: 'male' | 'female';
}

/**
 * A proposed family-tree change waiting for a person to confirm or dismiss it. Suggestions live in
 * their own store, so saving the tree never drops them and they never count as family data.
 */
export interface FamilyTreeSuggestion {
  id: string;
  kind: 'relative' | 'details';
  personId: string; // relative: the existing person the relative attaches to; details: the person to complete.
  relation?: 'parent' | 'spouse' | 'child'; // relative only: what `name` is to `personId`.
  name?: string; // relative only: full name of the relative, new or already in the tree.
  relativeId?: string; // relative only: which person already in the tree, when several share the name.
  newPersonId?: string; // relative only: the id the new person gets once confirmed, so further suggestions can build on them.
  details?: FamilyTreeSuggestionDetails;
  reason?: string;
  sourcePhotoIds?: string[];
  suggestedBy?: string;
  createdAt: string;
}

export interface FamilyTreeSuggestions {
  suggestions: FamilyTreeSuggestion[];
}

/** The tree with what waits to be confirmed. The two are stored apart, but can be changed in one step. */
export interface FamilyTreeArchive {
  tree: FamilyTreeData;
  suggestions: FamilyTreeSuggestion[];
}

export interface PhotoDescriptionPerson {
  name: string;
  descriptionName: string;
}
