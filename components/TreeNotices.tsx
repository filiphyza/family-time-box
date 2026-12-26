import React from 'react';
import type { FamilyTreePerson, Language } from '../types';
import type { LostTreeEdit } from '../hooks/useFamilyTree';
import { documentTranslations } from '../utils/documentTranslations';
import { formatPartialDate } from '../utils/partialDates';
import { translations } from '../utils/translations';

/** What the user entered in a person's fields, in the words of the form. */
const describeFields = (fields: Partial<FamilyTreePerson>, language: Language): string => {
  const t = translations[language];
  const gender = { male: t.treeTitlesMale, female: t.treeTitlesFemale };
  const shown: [keyof FamilyTreePerson, string, string | undefined][] = [
    ['firstName', t.treeFirstName, fields.firstName], ['lastName', t.treeLastName, fields.lastName],
    ['maidenName', t.treeMaidenName, fields.maidenName], ['relationshipGender', t.treeRelationshipTitles, fields.relationshipGender ? gender[fields.relationshipGender] : t.treeTitlesNeutral],
    ['birthDate', t.treeBirthDate, fields.birthDate && formatPartialDate(fields.birthDate, language)],
    ['deathDate', t.treeDeathDate, fields.living ? t.treeLiving : fields.deathDate && formatPartialDate(fields.deathDate, language)],
    ['locations', t.treeLocations, fields.locations?.join(', ')], ['descriptionName', t.treeDescriptionName, fields.descriptionName],
  ];
  return [...shown.flatMap(([field, label, value]) => field in fields ? `${label}: ${value || '–'}` : []), ...('avatarPhotoId' in fields ? [t.treeChooseAvatar] : [])].join('; ');
};

interface Props { refused?: string | null; onClose?: () => void; waiting?: boolean; lost: LostTreeEdit[]; onDismiss?: () => void; language: Language }
/** Edits of the family tree that are not in the archive yet, and those that will never be: these stay until dismissed. */
export const TreeNotices: React.FC<Props> = ({ refused, onClose, waiting, lost, onDismiss, language }) => {
  const t = translations[language];
  const button = 'min-h-[44px] rounded border border-edge bg-paper px-4 py-2 font-semibold text-ink';
  if (!refused && !waiting && !lost.length) return null;
  return (
    <div className="ft-notices">
      {refused && <div role="alert" className="flex items-center gap-3 border border-oxblood bg-paper p-3 text-sm text-oxblood">
        <p className="flex-1">{refused}</p>
        <button type="button" onClick={onClose} className={button}>{t.dismiss}</button>
      </div>}
      {lost.length > 0 && <div role="alert" className="space-y-2 border border-oxblood bg-paper p-3 text-sm text-oxblood">
        <p>{t.treeLostIntro}</p>
        <ul className="list-disc space-y-1 pl-5">
          {lost.map(({ key, added, removed, linked, detached, changed }) => <React.Fragment key={key}>
            {added.length > 0 && <li>{t.treeLostAdded}: {added.join(', ')}</li>}
            {linked.length > 0 && <li>{t.treeLostLinked}: {linked.join('; ')}</li>}
            {detached.length > 0 && <li>{t.treeLostDetached}: {detached.join('; ')}</li>}
            {removed.length > 0 && <li>{t.treeLostRemoved}: {removed.join(', ')}</li>}
            {changed.map(({ name, fields }, index) => <li key={index}>{name}: {describeFields(fields, language)}</li>)}
          </React.Fragment>)}
        </ul>
        <p>{t.treeLostHelp}</p>
        <button type="button" onClick={onDismiss} className={button}>{t.dismiss}</button>
      </div>}
      {waiting && <p role="status" className="border border-edge bg-paper p-3 text-sm text-ink">{documentTranslations[language].notSaved}</p>}
    </div>
  );
};
