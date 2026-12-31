import { documentTranslations } from '../utils/documentTranslations';
import { translations } from '../utils/translations';
import { lazyView } from './LazyView';

export const PeopleSettings = lazyView(async () => (await import('./PeopleSettings')).PeopleSettings, language => translations[language].people, () => null);
export const HistoryList = lazyView(async () => (await import('./HistoryList')).HistoryList, language => translations[language].history, () => null);
export const FileDetailsSection = lazyView(async () => (await import('./FileDetailsSection')).FileDetailsSection, language => translations[language].fileDetails, () => null);
// Apart from lazyViews, whose pages use these themselves.
const nothing = () => null;
export const HistoryDialog = lazyView(async () => (await import('./HistoryList')).HistoryDialog, language => translations[language].history, nothing);
export const SuggestCorrection = lazyView(async () => (await import('./SuggestCorrection')).SuggestCorrection, language => translations[language].suggestCorrection, nothing);
export const FamilySuggestionsDialog = lazyView(async () => (await import('./FamilySuggestionList')).FamilySuggestionsDialog, language => translations[language].fromTheFamily, nothing);
export const FamilySuggestionList = lazyView(async () => (await import('./FamilySuggestionList')).FamilySuggestionList, language => translations[language].fromTheFamily, nothing);
export const DuplicatesDialog = lazyView(async () => (await import('./DuplicatesDialog')).DuplicatesDialog, language => translations[language].duplicates, nothing);
export const DuplicateCheckSection = lazyView(async () => (await import('./DuplicateCheckSection')).DuplicateCheckSection, language => translations[language].jobs, nothing);
export const MovePageDialog = lazyView(async () => (await import('./MovePageDialog')).MovePageDialog, language => documentTranslations[language].movePage, nothing);
export const JobsPopup = lazyView(async () => (await import('./JobsPopup')).JobsPopup, language => translations[language].jobs, nothing);
