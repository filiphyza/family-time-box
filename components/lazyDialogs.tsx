import { translations } from '../utils/translations';
import { lazyView } from './LazyView';

// Apart from lazyViews, whose pages use these themselves.
const nothing = () => null;
export const SuggestCorrection = lazyView(async () => (await import('./SuggestCorrection')).SuggestCorrection, language => translations[language].suggestCorrection, nothing);
export const FamilySuggestionsDialog = lazyView(async () => (await import('./FamilySuggestionList')).FamilySuggestionsDialog, language => translations[language].fromTheFamily, nothing);
export const FamilySuggestionList = lazyView(async () => (await import('./FamilySuggestionList')).FamilySuggestionList, language => translations[language].fromTheFamily, nothing);
