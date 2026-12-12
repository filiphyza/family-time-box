import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { credentialsHome } from './credentials';

export interface BackupEntry {
  target: string; // e.g. photos/abc123 or archive/treeSuggestions
  fields: string[];
  before: unknown; // The document as it was read just before the change.
  after: Record<string, unknown>;
}

export const backupFolder = () => path.join(credentialsHome(), 'backups');

/** Appends one JSON line per change to backups/YYYY-MM-DD.jsonl before the change is sent. */
export const appendBackup = async (entry: BackupEntry, now = new Date()): Promise<void> => {
  await mkdir(backupFolder(), { recursive: true, mode: 0o700 });
  const line = JSON.stringify({ at: now.toISOString(), ...entry }, (_key, value) => value === undefined ? null : value);
  await appendFile(path.join(backupFolder(), `${now.toISOString().slice(0, 10)}.jsonl`), `${line}\n`, { mode: 0o600 });
};
