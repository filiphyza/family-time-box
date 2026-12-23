import React from 'react';
import type { Language } from '../types';
import type { DocumentsApi } from '../hooks/useDocuments';
import { documentTranslations } from '../utils/documentTranslations';
import { translations } from '../utils/translations';

/** What could not be saved and was taken back, for one document or all of them. It stays until the user dismisses it. */
export const LostEdits: React.FC<{ api: DocumentsApi; documentId?: string; language: Language }> = ({ api, documentId, language }) => {
  const d = documentTranslations[language];
  const shown = api.lostEdits.filter(lost => !documentId || lost.documentId === documentId);
  return <>{[...new Set(shown.map(lost => lost.documentId))].map(id => {
    const lost = shown.filter(entry => entry.documentId === id);
    return (
      <div key={id} role="alert" className="mb-2 space-y-2 border border-oxblood bg-paper p-3 text-sm text-oxblood">
        <p>{d.lostIntro(lost[lost.length - 1].name)}</p>
        <ul className="list-disc space-y-1 pl-5">
          {lost.map(({ key, added, removed, order, senders, recipients }) => <React.Fragment key={key}>
            {added.length > 0 && <li className="break-words">{d.lostAdded}: {added.join(', ')}</li>}
            {removed.length > 0 && <li className="break-words">{d.lostRemoved}: {removed.join(', ')}</li>}
            {order && <li>{d.lostOrder}</li>}
            {senders && <li>{d.senders}</li>}
            {recipients && <li>{d.recipients}</li>}
          </React.Fragment>)}
        </ul>
        <p>{d.lostHelp}</p>
        <button type="button" onClick={() => api.dismissLost(lost.map(entry => entry.key))} className="min-h-[44px] rounded border border-edge bg-paper px-4 py-2 font-semibold text-ink">{translations[language].dismiss}</button>
      </div>
    );
  })}</>;
};
