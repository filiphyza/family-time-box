// Loaded with the change history, not with the first page.
const en = {
  list: 'Changes', loading: 'Loading…', loadFailed: 'The history could not be loaded.', empty: 'No changes yet.', older: 'Show older', showAll: 'Show all', details: 'Details', nothing: 'nothing', changed: 'changed', yes: 'yes', no: 'no',
  who: 'Who', everyone: 'Everyone', what: 'What', everything: 'Everything', unknown: 'Unknown', automatic: 'Automatically', script: 'Set up by the owner', withClaude: 'with Claude', late: 'Noticed by the nightly check',
  actions: { start: 'How it was when the history began', created: 'Added', changed: 'Changed', deleted: 'Deleted' },
  suggested: 'Suggested by {by}', decided: { confirmed: 'Suggested by {by}, confirmed by {who}', dismissed: 'Suggested by {by}, dismissed by {who}' }, takenBack: 'Suggestion taken back', aiSuggestion: 'AI suggestion', unsure: 'Unconfirmed', key: 'Key for {name}',
  kinds: { photo: 'Photo', document: 'Document', notes: 'Internal notes', file: 'File details', person: 'Person', family: 'Family', treeSuggestion: 'AI suggestion for the tree', suggestion: 'Suggestion', member: 'Person with access', settings: 'AI settings' },
  kindFilter: { photo: 'Photos', document: 'Documents', notes: 'Internal notes', file: 'File details', person: 'People in the tree', family: 'Families', treeSuggestion: 'AI suggestions for the tree', suggestion: 'Suggestions', member: 'People with access', settings: 'AI settings' },
  roles: { relative: 'Relative', editor: 'Editor', owner: 'Owner' },
  fields: {
    dateOfPhoto: 'Date', date: 'Date', location: 'Place', locations: 'Places', description: 'Description', notes: 'Internal notes', people: 'People', personIds: 'People', faceTags: 'Marked faces', rejectedFaces: 'Rejected faces', tags: 'Tags', fileName: 'File', uploadDate: 'Added on',
    originalUrl: 'Image', originalRevision: 'Image', restoredUrl: 'Restored image', name: 'Name', firstName: 'First name', lastName: 'Last name', maidenName: 'Maiden name', descriptionName: 'Name in descriptions', birthDate: 'Birth', deathDate: 'Death', living: 'Still living',
    relationshipGender: 'Relationship title', avatarPhotoId: 'Portrait', avatarCrop: 'Portrait', parentIds: 'Parents', childIds: 'Children', rootId: 'Starting person', pages: 'Pages', senders: 'Authors', recipients: 'Recipients', series: 'Series', role: 'Role', personId: 'Person', person: 'Person',
    needsRescan: 'Needs rescanning', separateFrom: 'Separate shots', rescanOf: 'Better scan of', notInSeries: 'Not in this series', notWith: 'Not a series with', notFromSeries: 'Not taken from the series', otherScans: 'Other scans', value: 'Suggestion', reason: 'Reason', other: 'Something else', captionProvider: 'AI for descriptions', restorationProvider: 'AI for restoring',
  } as Record<string, string>,
};
const sk: typeof en = {
  list: 'Zmeny', loading: 'Načítava sa…', loadFailed: 'Históriu sa nepodarilo načítať.', empty: 'Zatiaľ žiadne zmeny.', older: 'Zobraziť staršie', showAll: 'Zobraziť všetko', details: 'Podrobnosti', nothing: 'nič', changed: 'zmenené', yes: 'áno', no: 'nie',
  who: 'Kto', everyone: 'Všetci', what: 'Čo', everything: 'Všetko', unknown: 'Neznáme', automatic: 'Automaticky', script: 'Nastavenie od vlastníka', withClaude: 'cez Claude', late: 'Zistené pri nočnej kontrole',
  actions: { start: 'Stav na začiatku histórie', created: 'Pridané', changed: 'Zmenené', deleted: 'Vymazané' },
  suggested: 'Návrh: {by}', decided: { confirmed: 'Návrh: {by}, potvrdenie: {who}', dismissed: 'Návrh: {by}, zamietnutie: {who}' }, takenBack: 'Návrh vzatý späť', aiSuggestion: 'Návrh AI', unsure: 'Neoverené', key: 'Kľúč pre {name}',
  kinds: { photo: 'Fotka', document: 'Dokument', notes: 'Interné poznámky', file: 'Údaje zo súboru', person: 'Osoba', family: 'Rodina', treeSuggestion: 'Návrh AI do rodokmeňa', suggestion: 'Návrh', member: 'Osoba s prístupom', settings: 'Nastavenia AI' },
  kindFilter: { photo: 'Fotky', document: 'Dokumenty', notes: 'Interné poznámky', file: 'Údaje zo súboru', person: 'Ľudia v rodokmeni', family: 'Rodiny', treeSuggestion: 'Návrhy AI do rodokmeňa', suggestion: 'Návrhy', member: 'Ľudia s prístupom', settings: 'Nastavenia AI' },
  roles: { relative: 'Príbuzný', editor: 'Editor', owner: 'Vlastník' },
  fields: {
    dateOfPhoto: 'Dátum', date: 'Dátum', location: 'Miesto', locations: 'Miesta', description: 'Popis', notes: 'Interné poznámky', people: 'Ľudia', personIds: 'Ľudia', faceTags: 'Označené tváre', rejectedFaces: 'Odmietnuté tváre', tags: 'Značky', fileName: 'Súbor', uploadDate: 'Pridané',
    originalUrl: 'Obrázok', originalRevision: 'Obrázok', restoredUrl: 'Obnovený obrázok', name: 'Meno', firstName: 'Krstné meno', lastName: 'Priezvisko', maidenName: 'Rodné priezvisko', descriptionName: 'Meno v popisoch', birthDate: 'Narodenie', deathDate: 'Úmrtie', living: 'Žije',
    relationshipGender: 'Označenie vzťahu', avatarPhotoId: 'Portrét', avatarCrop: 'Portrét', parentIds: 'Rodičia', childIds: 'Deti', rootId: 'Východisková osoba', pages: 'Strany', senders: 'Autori', recipients: 'Príjemcovia', series: 'Séria', role: 'Rola', personId: 'Osoba', person: 'Osoba',
    needsRescan: 'Treba znova naskenovať', separateFrom: 'Rôzne zábery', rescanOf: 'Lepší sken fotografie', notInSeries: 'Nepatrí do série', notWith: 'Netvorí sériu s', notFromSeries: 'Neprevzaté zo série', otherScans: 'Ďalšie skeny', value: 'Návrh', reason: 'Dôvod', other: 'Niečo iné', captionProvider: 'AI na popisy', restorationProvider: 'AI na obnovu',
  },
};
export const historyTranslations = { en, sk };
