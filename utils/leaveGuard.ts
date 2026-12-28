import { useEffect, useRef } from 'react';

const guards = new Set<() => boolean>();

/** Back asks first while `changed()` is true: something was typed that only a button saves. */
export const useLeaveGuard = (changed: () => boolean) => {
  const latest = useRef(changed);
  latest.current = changed;
  useEffect(() => {
    const guard = () => latest.current();
    guards.add(guard);
    return () => { guards.delete(guard); };
  }, []);
};

export const leavingLosesChanges = (): boolean => [...guards].some(changed => changed());
