import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FirebaseConfig } from '../../types';

/**
 * What `login` saves: the project's public web config and the signed-in user's Firebase
 * refresh token. The token grants what the user can do in the app, so it lives in the user's
 * home folder (never in the repository) and is only readable by the user where the OS allows.
 */
export interface StoredCredentials {
  firebaseConfig: FirebaseConfig;
  refreshToken: string;
  email: string;
  /** Origin of the login page; sent as Referer so a referrer-restricted API key keeps working. */
  referer: string;
  savedAt: string;
}

export const credentialsHome = () => process.env.FTB_MCP_HOME || path.join(os.homedir(), '.family-time-box-mcp');
export const credentialsFile = () => path.join(credentialsHome(), 'credentials.json');

export const readCredentials = async (): Promise<StoredCredentials | undefined> => {
  try {
    const value = JSON.parse(await readFile(credentialsFile(), 'utf8')) as StoredCredentials;
    return value?.refreshToken && value.firebaseConfig?.apiKey && value.firebaseConfig.projectId ? value : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`Could not read ${credentialsFile()}: ${(error as Error).message}`);
  }
};

export const writeCredentials = async (credentials: StoredCredentials): Promise<void> => {
  await mkdir(credentialsHome(), { recursive: true, mode: 0o700 });
  const target = credentialsFile();
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(credentials, null, 2), { mode: 0o600 });
  await rename(temporary, target);
};
