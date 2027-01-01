import type { FaceRecognitionIndex, FaceTag, FamilyTreePerson, Photo } from '../types';
import { buildFaceReferences, FACE_MATCH_MARGIN, FACE_MATCH_THRESHOLD, pickFaceMatch, validFaceIndex, type FaceReference, type FaceSuggestion } from './faceMatching';
import { isSamePerson } from './people';

type IndexedFace = FaceRecognitionIndex['faces'][number];
type Person = { name: string; personId?: string };
/** A face without a tag that looks like someone the family tagged on other photos. */
export interface RecognizedFace { face: IndexedFace; person: FaceSuggestion }
export type FaceSuggester = (photo: Photo) => RecognizedFace[];

export const faceCenter = (face: Pick<IndexedFace, 'x' | 'y' | 'width' | 'height'>) => ({ x: face.x + face.width / 2, y: face.y + face.height / 2 });
const inFace = (face: IndexedFace, { x, y }: { x: number; y: number }) => x >= face.x && x <= face.x + face.width && y >= face.y && y <= face.y + face.height;

/** The detected face that a tag marks: where faces overlap, the one whose middle is nearest. */
export const faceAt = (photo: Pick<Photo, 'faceRecognition'>, point: { x: number; y: number }): IndexedFace | undefined => {
  const distance = (face: IndexedFace) => Math.hypot(faceCenter(face).x - point.x, faceCenter(face).y - point.y);
  return photo.faceRecognition?.faces.filter(face => inFace(face, point)).sort((a, b) => distance(a) - distance(b))[0];
};

/** The family said that this face is not this person. */
export const isRejectedFace = (photo: Pick<Photo, 'rejectedFaces'>, face: IndexedFace, person: Person) =>
  (photo.rejectedFaces || []).some(entry => inFace(face, entry) && isSamePerson(entry, person));

const year = (date?: string) => Number(/^\d{4}/.exec(date || '')?.[0]) || undefined;
const GUESSED_DATE_YEARS = 5; // how far off a photo date that nobody confirmed may be
/** Whether someone lived when the photo was taken, as far as the dates tell. */
export const livedAtPhoto = (photo: Pick<Photo, 'dateOfPhoto' | 'unconfirmed' | 'aiMetadata'>, person?: Pick<FamilyTreePerson, 'birthDate' | 'deathDate'>): boolean => {
  const taken = year(photo.dateOfPhoto);
  if (!taken || !person) return true;
  const guessed = photo.unconfirmed?.date || (photo.aiMetadata?.dateOfPhoto && photo.aiMetadata.dateOfPhoto.value === photo.dateOfPhoto);
  const tolerance = guessed ? GUESSED_DATE_YEARS : 0;
  return taken + tolerance >= (year(person.birthDate) ?? -Infinity) && taken - tolerance <= (year(person.deathDate) ?? Infinity);
};

/** Whether a face on the photo may be offered as this person at all, however similar they are. */
export const mayBePerson = (photo: Photo, face: IndexedFace, person: Person, tree: ReadonlyMap<string, FamilyTreePerson>): boolean =>
  !isRejectedFace(photo, face, person) && livedAtPhoto(photo, person.personId ? tree.get(person.personId) : undefined);
export const peopleById = (people: FamilyTreePerson[]): ReadonlyMap<string, FamilyTreePerson> => new Map(people.map(person => [person.id, person]));

export const rejectFace = <T extends Pick<Photo, 'rejectedFaces'>>(photo: T, point: { x: number; y: number }, { name, personId }: Person): T =>
  ({ ...photo, rejectedFaces: [...(photo.rejectedFaces || []), { x: point.x, y: point.y, name, ...(personId ? { personId } : {}) }] });

/** Taking away a suggested name says that it was wrong; it must not come back as a recognized face. */
export const rejectRemovedSuggestions = <T extends Pick<Photo, 'rejectedFaces' | 'faceTags'>>(before: { faceTags?: FaceTag[] }, after: T): T =>
  (before.faceTags || []).filter(tag => tag.aiSuggested && !(after.faceTags || []).some(kept => kept.id === tag.id)).reduce((photo, tag) => rejectFace(photo, tag, tag), after);

const unit = (embedding: number[]) => {
  const norm = Math.sqrt(embedding.reduce((sum, value) => sum + value * value, 0));
  return Float64Array.from(embedding, value => value / norm);
};
// A person less similar than this neither matches nor makes the best match uncertain.
const RELEVANT = FACE_MATCH_THRESHOLD - FACE_MATCH_MARGIN - 1e-6;
// Within a series a face may be less similar, as few people are on its photos, but needs a clearer lead. See SERIES_SUGGESTIONS.md.
const SERIES_THRESHOLD = 0.40, SERIES_MARGIN = 0.10;
type Candidate = { reference: FaceReference; similarity: number };

/**
 * Compares the untagged faces of the whole archive with the tagged ones. That is a lot of arithmetic, so it runs in
 * short slices, and what was compared once is kept: a newly tagged face is compared with the others, nothing more.
 */
export class ArchiveFaceMatcher {
  private modelId: string;
  private known: { embedding: number[]; vector: Float64Array }[] = []; // every tagged face so far, in the order they came
  private knownFaces = new Set<number[]>();
  private compared = new WeakMap<number[], { upTo: number; similar: Map<number[], number> }>(); // by the untagged face
  private references = new Map<number[], FaceReference>(); // by the tagged face; those of the last finished update
  private inSeries = new Map<string, FaceReference[]>(); // the same, by the series of their photo
  private near = new WeakMap<number[], Map<number[], number>>(); // by the untagged face: how similar those of its series are, however little

  private people: FamilyTreePerson[] = [];
  private tree = peopleById([]);
  private seriesOf = new Map<string, string | undefined>(); // by the photo of a tagged face
  private grew = false; // faces were compared since the last finished update
  private answers = new WeakMap<Photo, RecognizedFace[]>();
  /** Another number whenever `suggest` may give another answer for a photo that did not change itself. */
  version = 0;

  constructor(modelId: string) { this.modelId = modelId; }

  private untagged = (photo: Photo): IndexedFace[] => validFaceIndex(photo.faceRecognition, this.modelId)
    ? photo.faceRecognition.faces.filter(face => !(photo.faceTags || []).some(tag => inFace(face, tag))) : [];

  /** False when it was stopped; the next update carries on from there. */
  async update(photos: Photo[], people: FamilyTreePerson[], pause: () => Promise<void>, stopped: () => boolean): Promise<boolean> {
    const references = new Map(buildFaceReferences(photos, people, this.modelId).map(reference => [reference.embedding, reference]));
    for (const embedding of references.keys()) if (!this.knownFaces.has(embedding)) {
      this.knownFaces.add(embedding);
      this.known.push({ embedding, vector: unit(embedding) });
    }
    let sliceEnd = performance.now() + 8;
    for (const photo of photos) {
      for (const { embedding } of this.untagged(photo)) {
        const row = this.compared.get(embedding) || { upTo: 0, similar: new Map<number[], number>() };
        if (row.upTo < this.known.length) {
          this.grew = true;
          const vector = unit(embedding);
          for (; row.upTo < this.known.length; row.upTo++) {
            const other = this.known[row.upTo];
            let similarity = 0;
            for (let index = 0; index < vector.length; index++) similarity += vector[index] * other.vector[index];
            if (similarity >= RELEVANT) row.similar.set(other.embedding, Math.min(1, similarity));
          }
          this.compared.set(embedding, row);
        }
      }
      if (performance.now() > sliceEnd) {
        await pause();
        if (stopped()) return false;
        sliceEnd = performance.now() + 8;
      }
    }
    const inSeries = new Map<string, FaceReference[]>(), seriesOf = new Map(photos.map(photo => [photo.id, photo.series?.id])), vectors = new Map(this.known.map(({ embedding, vector }) => [embedding, vector]));
    for (const reference of references.values()) { const id = seriesOf.get(reference.photoId); if (id) inSeries.set(id, [...inSeries.get(id) ?? [], reference]); }
    for (const photo of photos) {
      const others = photo.series && inSeries.get(photo.series.id);
      if (others) for (const { embedding } of this.untagged(photo)) {
        const near = this.near.get(embedding) ?? new Map<number[], number>(), missing = others.filter(other => !near.has(other.embedding));
        const vector = missing.length ? unit(embedding) : null;
        if (vector) this.grew = true;
        if (vector) for (const other of missing) near.set(other.embedding, Math.min(1, vectors.get(other.embedding)!.reduce((sum, value, index) => sum + value * vector[index], 0)));
        this.near.set(embedding, near);
      }
      if (performance.now() > sliceEnd) {
        await pause();
        if (stopped()) return false;
        sliceEnd = performance.now() + 8;
      }
    }
    const same = !this.grew && this.people === people && this.references.size === references.size && [...references].every(([embedding, { name, personId, photoId }]) => {
      const before = this.references.get(embedding);
      return before && before.name === name && before.personId === personId && before.photoId === photoId && this.seriesOf.get(photoId) === seriesOf.get(photoId);
    });
    // Mostly a caption was edited: then every answer still holds, and the archive is not gone through again.
    if (same) return true;
    this.grew = false;
    this.references = references;
    this.inSeries = inSeries;
    this.seriesOf = seriesOf;
    this.people = people;
    this.tree = peopleById(people);
    this.answers = new WeakMap();
    this.version++;
    return true;
  }

  /** The recognized faces of a photo as it is now. A person is offered for one face, and not when already tagged. */
  suggest: FaceSuggester = photo => {
    let answer = this.answers.get(photo);
    if (!answer) { answer = this.match(photo); this.answers.set(photo, answer); }
    return answer;
  };

  private match(photo: Photo): RecognizedFace[] {
    const found: RecognizedFace[] = [];
    if (!this.references.size) return found;
    for (const face of this.untagged(photo)) {
      const allowed = new Map<string, boolean>(); // someone may be tagged on hundreds of photos
      const may = (reference: FaceReference) => {
        if (reference.photoId === photo.id) return false;
        const key = reference.personId ? `id:${reference.personId}` : `name:${reference.name}`;
        let answer = allowed.get(key);
        if (answer === undefined) { answer = mayBePerson(photo, face, reference, this.tree); allowed.set(key, answer); }
        return answer;
      };
      const candidates: Candidate[] = [];
      for (const [embedding, similarity] of this.compared.get(face.embedding)?.similar || []) {
        const reference = this.references.get(embedding);
        if (reference && may(reference)) candidates.push({ reference, similarity });
      }
      const clear = candidates.some(({ similarity }) => similarity >= FACE_MATCH_THRESHOLD);
      const near = clear || !photo.series ? undefined : this.near.get(face.embedding);
      const person = near ? pickFaceMatch((this.inSeries.get(photo.series!.id) ?? []).flatMap(reference => {
        const similarity = near.get(reference.embedding);
        return similarity === undefined || !may(reference) ? [] : [{ reference, similarity }];
      }), SERIES_THRESHOLD, SERIES_MARGIN) : pickFaceMatch(candidates);
      if (person && !(photo.faceTags || []).some(tag => isSamePerson(tag, person))) found.push({ face, person });
    }
    return found.filter(item => !found.some(other => other !== item && isSamePerson(other.person, item.person) &&
      (other.person.similarity > item.person.similarity || (other.person.similarity === item.person.similarity && found.indexOf(other) < found.indexOf(item)))));
  }
}
