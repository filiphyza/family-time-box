// Loaded with the forms and lists that use it, not with the first page.
const en = {
  what: 'What is wrong?', fields: { date: 'Date', location: 'Place', description: 'Description', person: 'Who is on it', name: 'Name', birthDate: 'Birth', deathDate: 'Death', other: 'Something else' },
  right: 'It should be', message: 'What should change', unsure: 'I’m not sure', reason: 'How do you know? (optional)', send: 'Send', sending: 'Sending…',
  sent: 'Sent. Someone in the family will check it.', notSent: 'Not sent yet. Check the connection and try again.', changePerson: 'Someone else',
  mine: 'Your suggestions', waiting: 'Waiting', confirmed: 'Used', dismissed: 'Not used', takeBack: 'Take back', notTakenBack: 'It could not be taken back. Try again.',
  help: 'Suggested by relatives. Nothing changes until someone confirms it.', now: 'Now', nothing: 'nothing', suggested: 'Suggested',
  gone: 'No longer in the archive', goneNow: 'It is no longer in the archive. The suggestion can only be dismissed.', confirm: 'Confirm', dismiss: 'Dismiss', done: 'Done', failed: 'It could not be saved. The suggestion is still waiting.', empty: 'Nothing is waiting.',
};
const sk: typeof en = {
  what: 'Čo je nesprávne?', fields: { date: 'Dátum', location: 'Miesto', description: 'Popis', person: 'Kto je na nej', name: 'Meno', birthDate: 'Narodenie', deathDate: 'Úmrtie', other: 'Niečo iné' },
  right: 'Má byť', message: 'Čo sa má zmeniť', unsure: 'Neviem to naisto', reason: 'Odkiaľ to viete? (nepovinné)', send: 'Odoslať', sending: 'Odosiela sa…',
  sent: 'Odoslané. Niekto z rodiny to skontroluje.', notSent: 'Zatiaľ sa neodoslalo. Skontrolujte pripojenie a skúste to znova.', changePerson: 'Niekto iný',
  mine: 'Vaše návrhy', waiting: 'Čaká', confirmed: 'Použité', dismissed: 'Nepoužité', takeBack: 'Vziať späť', notTakenBack: 'Nepodarilo sa vziať späť. Skúste to znova.',
  help: 'Navrhli príbuzní. Nič sa nezmení, kým to niekto nepotvrdí.', now: 'Teraz', nothing: 'nič', suggested: 'Návrh',
  gone: 'Už nie je v archíve', goneNow: 'Už to nie je v archíve. Návrh možno iba zamietnuť.', confirm: 'Potvrdiť', dismiss: 'Zamietnuť', done: 'Vybavené', failed: 'Nepodarilo sa uložiť. Návrh stále čaká.', empty: 'Nič nečaká.',
};
export const familySuggestionTranslations = { en, sk };
