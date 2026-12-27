import { isRefused } from '../services/members';
import type { Language } from '../types';
import { saveRefusal } from './familyTree';
import { translations } from './translations';

/** Why a save failed, in words; `otherwise` when nothing more is known. */
export const saveProblem = (error: unknown, language: Language, otherwise: string): string => {
  const t = translations[language], refusal = saveRefusal(error);
  return refusal ? t.treeErrors[refusal] : isRefused(error) ? t.noPermission : otherwise;
};
