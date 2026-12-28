import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { parseRoute, routeLevels, type Route } from '../utils/route';
import { leavingLosesChanges } from '../utils/leaveGuard';
import { saveTyped } from '../utils/typedText';

/** One step of the browser's history: its number, and the levels of the steps before it, nearest first. */
interface Step { at: number; below: string[] }
const KEPT_BELOW = 30;
const WRITE_MS = 400; // Safari refuses more than 100 changes in 30 seconds

const readStep = (): Step => {
  const step = window.history.state?.ftb;
  return step && Number.isInteger(step.at) && Array.isArray(step.below) ? step : { at: 0, below: [] };
};
const startsWith = (levels: string[], start: string[]) => start.length < levels.length && start.every((level, index) => level === levels[index]);

let left = false; // the archive is being left: nothing of it is written any more
/** Nothing of what was open stays in the address: another archive, or another person, comes next. */
export const clearAddress = () => {
  left = true;
  window.history.replaceState(window.history.state, '', window.location.pathname);
};

/**
 * Keeps the address in step with what the app shows. The app's state decides: opening something adds a step to the
 * history, closing it goes back to the step below, anything else changes the address in place.
 * `address`: the query for `route`, or '' for the app's own address. `show` is told to follow Back and Forward;
 * `closing`: that only takes something away. While not `ready`, the address waits for the archive.
 */
export const useAddress = (route: Route, address: string, ready: boolean, leaveQuestion: string, show: (route: Route | null, closing: boolean) => void) => {
  const levels = routeLevels(route).join('/');
  const current = useRef<{ step: Step; levels: string } | null>(null);
  const travelling = useRef(false); // a step back that the app asked for is on its way
  const [, arrived] = useState({});
  const lastWrite = useRef(0);
  const timer = useRef<number>();
  const latest = useRef({ show, leaveQuestion });
  latest.current = { show, leaveQuestion };

  const write = (how: 'pushState' | 'replaceState', step: Step, query: string) => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    if (left) return;
    if (how === 'replaceState' && window.location.search === query && window.history.state?.ftb) return;
    lastWrite.current = performance.now();
    try { window.history[how]({ ...window.history.state, ftb: step }, '', window.location.pathname + query); }
    catch (error) { console.warn('The browser refused the address', error); }
  };

  const lastAddress = useRef(address);
  // A layout effect: a passive one could still be waiting when Back or Forward arrives, and would undo it.
  useLayoutEffect(() => {
    if (!ready && left) { // the next archive is loading
      window.clearTimeout(timer.current);
      timer.current = undefined;
      left = false;
    }
    if (!ready || travelling.current || left) return;
    const before = current.current;
    const shown = levels.split('/');
    const from = before?.levels.split('/') || shown;
    const step = before?.step || readStep();
    if (before && startsWith(from, shown)) {
      // Down to the page beneath, past what was opened on it; not over other pages to an earlier visit.
      const back = step.below.findIndex(below => !startsWith(below.split('/'), shown));
      if (step.below[back] === levels) {
        window.clearTimeout(timer.current);
        travelling.current = true;
        window.history.go(-back - 1);
        return;
      }
    } else if (before && (startsWith(shown, from) || shown[0] !== from[0])) {
      if (timer.current) write('replaceState', step, lastAddress.current); // the step that is left keeps its last address
      const next = { at: step.at + 1, below: [before.levels, ...step.below].slice(0, KEPT_BELOW) };
      write('pushState', next, address);
      current.current = { step: next, levels };
      lastAddress.current = address;
      return;
    }
    current.current = { step, levels };
    lastAddress.current = address;
    const wait = lastWrite.current + WRITE_MS - performance.now();
    if (wait <= 0) write('replaceState', step, address);
    else if (!timer.current) timer.current = window.setTimeout(() => write('replaceState', current.current!.step, lastAddress.current), wait);
  });

  useEffect(() => {
    window.history.scrollRestoration = 'manual'; // the app puts the page back itself
    const onPop = () => {
      const before = current.current;
      const step = readStep();
      if (travelling.current) {
        travelling.current = false;
        if (before) current.current = { step, levels: routeLevels(parseRoute(window.location.search) || { page: 'photos' }).join('/') };
        arrived({}); // whatever happened meanwhile is written now
        return;
      }
      window.clearTimeout(timer.current);
      timer.current = undefined;
      const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]');
      const dialog = dialogs[dialogs.length - 1];
      if (before && step.at !== before.step.at && (dialog || leavingLosesChanges() && !window.confirm(latest.current.leaveQuestion))) {
        travelling.current = true;
        window.history.go(before.step.at - step.at);
        // Back closes what is on top, the way Escape does.
        if (dialog?.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
        return;
      }
      saveTyped();
      const route = parseRoute(window.location.search);
      const target = routeLevels(route || { page: 'photos' });
      const closing = Boolean(before && startsWith(before.levels.split('/'), target));
      current.current = { step, levels: target.join('/') };
      latest.current.show(route, closing);
    };
    window.addEventListener('popstate', onPop);
    return () => { window.removeEventListener('popstate', onPop); window.clearTimeout(timer.current); };
  }, []);
};
