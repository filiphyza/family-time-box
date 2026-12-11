import type { FamilyTreeData } from '../../types';
import { loadImageReference, toArchivePhoto, toFamilyTree, type ArchivePhoto, type ArchiveSource } from './archive';
import { writeCredentials, type StoredCredentials } from './credentials';

/**
 * Reads the hosted archive through the Firestore REST API with the user's own Firebase ID token,
 * so firestore.rules (the family allowlist) decide what the connector may see, exactly as in the
 * app. Only GET requests are made.
 */

type FirestoreValue = Record<string, any>;

export const decodeFirestoreValue = (value: FirestoreValue | undefined): unknown => {
  if (!value) return undefined;
  if ('nullValue' in value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('referenceValue' in value) return value.referenceValue;
  if ('bytesValue' in value) return value.bytesValue;
  if ('geoPointValue' in value) return value.geoPointValue;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decodeFirestoreValue);
  if ('mapValue' in value) return decodeFirestoreFields(value.mapValue.fields);
  return undefined;
};

export const decodeFirestoreFields = (fields: Record<string, FirestoreValue> | undefined): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [key, decodeFirestoreValue(value)]));

/** Top-level photo fields to fetch; leaves out the scene fingerprint, the largest field. */
export const PHOTO_FIELDS = [
  'id', 'fileName', 'uploadDate', 'description', 'location', 'people', 'tags', 'faceTags', 'dateOfPhoto',
  'originalUrl', 'originalRevision', 'restoredUrl', 'thumbnailUrl', 'thumbnailSource', 'aiMetadata',
  'autoSuggestions', 'faceRecognition',
];

export class AuthError extends Error {}

export class IdTokenProvider {
  private cached?: { token: string; expiresAt: number };
  constructor(private credentials: StoredCredentials, private readonly persist = writeCredentials) {}

  get email() { return this.credentials.email; }

  async token(): Promise<string> {
    if (this.cached && Date.now() < this.cached.expiresAt - 60_000) return this.cached.token;
    const response = await fetch(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(this.credentials.firebaseConfig.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: this.credentials.referer },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.credentials.refreshToken }),
    });
    const body = await response.json().catch(() => ({})) as Record<string, any>;
    if (!response.ok) {
      const reason = body?.error?.message || `HTTP ${response.status}`;
      throw new AuthError(`The saved sign-in no longer works (${reason}). Run "npm run mcp:login" in the app folder to sign in again.`);
    }
    this.cached = { token: body.id_token, expiresAt: Date.now() + Number(body.expires_in || 3600) * 1000 };
    if (body.refresh_token && body.refresh_token !== this.credentials.refreshToken) {
      this.credentials = { ...this.credentials, refreshToken: body.refresh_token };
      await this.persist(this.credentials).catch(() => undefined);
    }
    return this.cached.token;
  }
}

export class FirestoreSource implements ArchiveSource {
  private readonly base: string;
  constructor(private readonly credentials: StoredCredentials, private readonly tokens = new IdTokenProvider(credentials)) {
    this.base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(credentials.firebaseConfig.projectId)}/databases/(default)/documents`;
  }

  get description() { return `Firebase project ${this.credentials.firebaseConfig.projectId}, signed in as ${this.tokens.email}`; }

  private async get(url: string): Promise<Record<string, any> | undefined> {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${await this.tokens.token()}` } });
    if (response.status === 404) return undefined;
    const body = await response.json().catch(() => ({})) as Record<string, any>;
    if (response.status === 401 || response.status === 403) {
      throw new AuthError(`Firebase refused access for ${this.tokens.email}. The account must be on the family allowlist (Firestore access/allowlist).`);
    }
    if (!response.ok) throw new Error(`Firestore request failed: ${body?.error?.message || `HTTP ${response.status}`}`);
    return body;
  }

  async loadPhotos(): Promise<ArchivePhoto[]> {
    const photos: ArchivePhoto[] = [];
    let pageToken = '';
    do {
      const query = new URLSearchParams({ pageSize: '300' });
      PHOTO_FIELDS.forEach(field => query.append('mask.fieldPaths', field));
      if (pageToken) query.set('pageToken', pageToken);
      const page = await this.get(`${this.base}/photos?${query}`);
      for (const document of page?.documents || []) {
        const fields = decodeFirestoreFields(document.fields);
        fields.id ||= String(document.name).split('/').pop();
        photos.push(toArchivePhoto(fields));
      }
      pageToken = page?.nextPageToken || '';
    } while (pageToken);
    return photos;
  }

  async loadFamilyTree(): Promise<FamilyTreeData> {
    const document = await this.get(`${this.base}/archive/familyTree`);
    return toFamilyTree(document ? decodeFirestoreFields(document.fields) : undefined);
  }

  // Storage download URLs carry their own access token; they only come from rule-protected documents.
  loadImage(reference: string) { return loadImageReference(reference); }
}
