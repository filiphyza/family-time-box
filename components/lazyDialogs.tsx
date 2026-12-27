import { translations } from '../utils/translations';
import { lazyView } from './LazyView';

export const PeopleSettings = lazyView(async () => (await import('./PeopleSettings')).PeopleSettings, language => translations[language].people, () => null);
// Apart from lazyViews, whose pages use these themselves.
const nothing = () => null;
export const SuggestCorrection = lazyView(async () => (await import('./SuggestCorrection')).SuggestCorrection, language => translations[language].suggestCorrection, nothing);
export const FamilySuggestionsDialog = lazyView(async () => (await import('./FamilySuggestionList')).FamilySuggestionsDialog, language => translations[language].fromTheFamily, nothing);
export const FamilySuggestionList = lazyView(async () => (await import('./FamilySuggestionList')).FamilySuggestionList, language => translations[language].fromTheFamily, nothing);
