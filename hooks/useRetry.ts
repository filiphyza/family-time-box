import { useEffect, useRef } from 'react';

const RETRY_MS = 2000, RETRY_MAX_MS = 15_000;
export const SLOW_MS = 3000; // a save that takes longer is shown as waiting

/** Runs `retry` again after a while, less and less often, and at once when the device is online again. */
export const useRetry = (retry: () => void) => {
  const latest = useRef(retry);
  latest.current = retry;
  const state = useRef<{ timer?: number; delay: number }>({ delay: RETRY_MS });
  const cancel = () => { clearTimeout(state.current.timer); state.current.timer = undefined; };
  const now = () => { cancel(); latest.current(); };
  const later = () => {
    if (state.current.timer) return;
    state.current.timer = window.setTimeout(now, state.current.delay);
    state.current.delay = Math.min(state.current.delay * 2, RETRY_MAX_MS);
  };
  /** The archive has answered. */
  const reset = () => { state.current.delay = RETRY_MS; };
  useEffect(() => {
    const online = () => { reset(); now(); };
    window.addEventListener('online', online);
    return () => { window.removeEventListener('online', online); cancel(); };
  }, []);
  return { later, reset };
};
