import React from 'react';
import { documentTranslations } from '../utils/documentTranslations';
import { translations } from '../utils/translations';
import { ArchiveToolbar } from './ArchiveToolbar';
import { lazyView } from './LazyView';
import { PhotoGallerySkeleton } from './PhotoGallerySkeleton';
// The styles stay in the first stylesheet: a view is then never shown without them, and its script is
// the only file that can be missing (Vite does not ask again for a stylesheet that failed to load).
import './FamilyTree.css';
import './Documents.css';

// The pages behind the other two tabs. Their loading states match what each page shows while its data loads.
export const FamilyTree = lazyView(async () => (await import('./FamilyTree')).FamilyTree, language => translations[language].familyTree, ({ language }) =>
  <p role="status" className="py-20 text-center text-slate-400">{translations[language].uploadLoadingArchive}</p>);

export const DocumentsView = lazyView(async () => (await import('./DocumentsView')).DocumentsView, language => documentTranslations[language].title, ({ filters, onFiltersChange, directory, familyGroups, isEditing, onEditingChange, language }) => {
  const d = documentTranslations[language];
  const toolbar = { filters, onFiltersChange, directory, familyGroups, isEditing, onEditingChange, language };
  return (
    <div className="rk-gallery">
      <div className="rk-titleband flex items-center gap-4 sm:gap-5"><div className="rk-titleblock"><div className="rk-title-line"><h1>{d.title}</h1></div></div></div>
      {/* Invisible: keeps the toolbar's place, which wraps on phones. */}
      <div className="invisible"><ArchiveToolbar {...toolbar} locations={[]} searchPlaceholder={d.search} addLabel={d.add} onAdd={() => {}} /></div>
      <div className="pt-6 sm:pt-8"><PhotoGallerySkeleton label={d.loading} /></div>
    </div>
  );
});
