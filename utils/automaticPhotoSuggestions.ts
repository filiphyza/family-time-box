import type { FamilyTreePerson, Photo } from '../types';
import { SFACE_MODEL_ID } from '../services/faceRecognition';
import { hasFaceTag } from '../services/faceDetection';
import { matchIndexedPhotoScenes, validSimilarityIndex } from '../services/sceneEmbedding';
import { buildFaceReferences, suggestFace, validFaceIndex } from './faceMatching';
import { buildMetadataSuggestions, type MetadataSuggestion } from './photoSuggestions';
import { detailsOfShownScan, FROM_FILE, isUnsure, keywordParts, nameKey, withoutMark } from './fileDetails';
import { isSamePerson, personNameKey } from './people';
import { setUnconfirmedPerson } from './personDirectory';
import { isRejectedFace, mayBePerson, peopleById } from './recognizedFaces';

/** `file`: the name that the photo's file gives, in manual mode too. */
export interface SuggestionDomains { faces: boolean; metadata: boolean; file?: boolean }
type IndexedFace = NonNullable<Photo['faceRecognition']>['faces'][number];

/** Tentative metadata cannot become evidence for another tentative assignment. */
export const confirmedMetadataReferences = (photos: Photo[]): Photo[] => photos.map(photo => {
  const date = photo.aiMetadata?.dateOfPhoto?.value === photo.dateOfPhoto;
  const location = Boolean(photo.aiMetadata?.location && photo.aiMetadata.location.value === photo.location);
  return date || location ? { ...photo, ...(date ? { dateOfPhoto: '' } : {}), ...(location ? { location: '' } : {}) } : photo;
});

const compatibleDates = (a: string, b: string) => a === b || a.startsWith(`${b}-`) || b.startsWith(`${a}-`);
const unambiguous = (suggestions: MetadataSuggestion[], dates: boolean) => {
  const first = suggestions[0];
  if (!first || suggestions.some(other => dates ? !compatibleDates(first.value, other.value) : other.value !== first.value)) return undefined;
  return first;
};

/** Who is on the only face, when the file has one name and one person in the tree has it. */
export const fileFace = (photo: Photo, familyPeople: FamilyTreePerson[]): { name: string; personId: string; face: IndexedFace; unsure: boolean } | null => {
  const faces = validFaceIndex(photo.faceRecognition, SFACE_MODEL_ID) ? photo.faceRecognition.faces : [], names = keywordParts(detailsOfShownScan(photo)?.keywords).people;
  if (faces.length !== 1 || names.length !== 1) return null;
  const [face] = faces, [person, ...namesakes] = familyPeople.filter(({ name }) => nameKey(name) === nameKey(withoutMark(names[0]))), tags = photo.faceTags || [];
  if (!person || namesakes.length) return null;
  const found = { name: person.name, personId: person.id };
  return hasFaceTag(face, tags) || tags.some(tag => isSamePerson(tag, found)) || isRejectedFace(photo, face, found) ? null : { ...found, face, unsure: isUnsure(names[0]) };
};

/** Pure transformation; callers decide when the archive's indexing is ready. */
export function applyAutomaticPhotoSuggestions(photo: Photo, archivePhotos: Photo[], familyPeople: FamilyTreePerson[], domains: SuggestionDomains): Photo {
  const faces = Boolean(domains.faces && photo.autoSuggestions?.faces && validFaceIndex(photo.faceRecognition, SFACE_MODEL_ID));
  const metadata = Boolean(domains.metadata && photo.autoSuggestions?.metadata && validSimilarityIndex(photo));
  const file = Boolean(domains.file && photo.autoSuggestions?.file && validFaceIndex(photo.faceRecognition, SFACE_MODEL_ID));
  if (!faces && !metadata && !file) return photo;
  const next: Photo = { ...photo, autoSuggestions: { ...photo.autoSuggestions!,
    ...(faces ? { faces: false } : {}), ...(metadata ? { metadata: false } : {}), ...(file ? { file: false } : {}) } };
  const suggestPerson = (face: IndexedFace, { name, personId }: { name: string; personId?: string }, suggestedBy?: string) => {
    const addedPerson = !(next.people || []).some(other => personNameKey(other) === personNameKey(name));
    next.faceTags = [...(next.faceTags || []), { id: crypto.randomUUID(), name, ...(personId ? { personId } : {}),
      x: face.x + face.width / 2, y: face.y + face.height / 2, aiSuggested: true, ...(addedPerson ? { aiAddedPerson: true } : {}), ...(suggestedBy ? { suggestedBy } : {}) }];
    if (addedPerson) next.people = [...(next.people || []), name];
  };
  // First, as what the file says counts for more than a likeness.
  const named = file && fileFace(photo, familyPeople);
  if (named) {
    suggestPerson(named.face, named, FROM_FILE);
    // Whom the family named on the photo already is not made unsure.
    if (named.unsure && next.faceTags.at(-1)!.aiAddedPerson) next.unconfirmed = setUnconfirmedPerson(next, { name: named.name, personId: named.personId }, true).unconfirmed;
  }
  if (faces) {
    const references = buildFaceReferences(archivePhotos, familyPeople, SFACE_MODEL_ID, photo.id);
    const tree = peopleById(familyPeople);
    for (const face of photo.faceRecognition!.faces) {
      const tags = next.faceTags || [];
      if (hasFaceTag(face, tags)) continue;
      const match = suggestFace(face, references.filter(reference => mayBePerson(photo, face, reference, tree)));
      if (!match || tags.some(tag => match.personId && tag.personId ? tag.personId === match.personId : personNameKey(tag.name) === personNameKey(match.name))) continue;
      suggestPerson(face, match);
    }
  }
  if (metadata) {
    const references = confirmedMetadataReferences(archivePhotos);
    const matches = matchIndexedPhotoScenes(photo, references) || [];
    const suggestions = buildMetadataSuggestions(photo, references, matches, 'ai');
    const date = !photo.dateOfPhoto?.trim() && unambiguous(suggestions.dates, true);
    const location = !photo.location?.trim() && unambiguous(suggestions.locations, false);
    if (date || location) next.aiMetadata = { ...photo.aiMetadata };
    if (date) { next.dateOfPhoto = date.value; next.aiMetadata!.dateOfPhoto = { value: date.value, sourcePhotoIds: date.sourcePhotoIds }; }
    if (location) { next.location = location.value; next.aiMetadata!.location = { value: location.value, sourcePhotoIds: location.sourcePhotoIds }; }
  }
  return next;
}
