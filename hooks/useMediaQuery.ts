import { useCallback, useSyncExternalStore } from 'react';

/** Phones: a narrow window, or a phone held sideways. */
export const PHONE_QUERY = '(max-width: 767px), (orientation: landscape) and (max-height: 500px) and (pointer: coarse)';
/** Fingers instead of a mouse: nothing can be hovered. */
export const TOUCH_QUERY = '(hover: none), (pointer: coarse)';

export const useMediaQuery = (query: string) => useSyncExternalStore(
  useCallback(onChange => {
    const media = window.matchMedia(query);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [query]),
  () => window.matchMedia(query).matches,
);
