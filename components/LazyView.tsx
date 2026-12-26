import React, { useEffect, useReducer, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Language } from '../types';
import { loadOnDemand, reloadApp } from '../utils/lazyLoad';
import { translations } from '../utils/translations';

const ViewFailed: React.FC<{ language: Language; retrying?: boolean; onRetry: () => void; onClose?: () => void }> = ({ language, retrying = false, onRetry, onClose }) => {
  const t = translations[language];
  const [reloading, setReloading] = useState(false);
  const reload = () => { setReloading(true); void reloadApp(language).finally(() => setReloading(false)); };
  const button = 'flex min-h-[44px] items-center gap-2 rounded border border-edge bg-paper px-4 text-sm font-semibold text-ink hover:border-ink-soft';
  return (
    <div role="alert" className="m-4 space-y-4 border border-oxblood bg-vellum p-6 text-ink">
      <div><p className="font-semibold">{t.partFailed}</p><p className="mt-1 text-ink-soft">{t.partFailedHelp}</p></div>
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={onRetry} aria-busy={retrying} className={button}>
          <RefreshCw size={16} strokeWidth={1.5} className={retrying ? 'animate-spin' : ''} aria-hidden="true" />{t.treeRetry}
        </button>
        <button type="button" onClick={reload} aria-busy={reloading} className={button}>
          {reloading && <RefreshCw size={16} strokeWidth={1.5} className="animate-spin" aria-hidden="true" />}{t.reloadApp}
        </button>
        {onClose && <button type="button" onClick={onClose} className={button}>{t.close}</button>}
      </div>
    </div>
  );
};

/** After "Try again" the pressed button is gone: focus moves here, at the start of the view, and its name is read out. */
const ViewOpened: React.FC<{ title: string }> = ({ title }) => {
  const start = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (document.activeElement === document.body) start.current?.focus(); }, []);
  return <p ref={start} tabIndex={-1} className="sr-only">{title}</p>;
};

interface BoundaryProps { language: Language; title: string; retried: boolean; onClose?: () => void; children: React.ReactNode }
/** Keeps an error inside one view from taking down the whole app. */
class ViewBoundary extends React.Component<BoundaryProps, { failed: boolean; retried: boolean }> {
  // The project has no React type package.
  declare props: BoundaryProps;
  declare setState: (state: { failed: boolean; retried: boolean }) => void;
  state = { failed: false, retried: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    const { language, title, children, onClose } = this.props;
    if (this.state.failed) return <ViewFailed language={language} onClose={onClose} onRetry={() => this.setState({ failed: false, retried: true })} />;
    return <>{(this.props.retried || this.state.retried) && <ViewOpened title={title} />}{children}</>;
  }
}

/**
 * A view whose code is loaded when it is first shown, or earlier with preload().
 * One that can be closed, like a dialog, can be closed when it fails, too.
 * Unlike React.lazy, a loaded view renders at once without its fallback, and a failed load can be tried again.
 */
export const lazyView = <P extends { language: Language; onClose?: () => void }>(load: () => Promise<React.ComponentType<P>>, title: (language: Language) => string, Fallback: React.FC<P>) => {
  let View: React.ComponentType<P> | undefined;
  const loadView = loadOnDemand(async () => { View = await load(); });
  const LazyView: React.FC<P> = props => {
    const [, loaded] = useReducer((count: number) => count + 1, 0);
    const [status, setStatus] = useState<'loading' | 'failed' | 'retrying'>('loading');
    const start = () => {
      loadView().then(loaded, error => { console.error('Could not load a view', error); setStatus('failed'); });
    };
    useEffect(() => { if (!View) start(); }, []);
    if (View) return <ViewBoundary language={props.language} title={title(props.language)} retried={status === 'retrying'} onClose={props.onClose}><View {...props} /></ViewBoundary>;
    return status === 'loading' ? <Fallback {...props} />
      : <ViewFailed language={props.language} onClose={props.onClose} retrying={status === 'retrying'} onRetry={() => { setStatus('retrying'); start(); }} />;
  };
  return Object.assign(LazyView, {
    /** Fetches the code ahead of time. A failure is silent: showing the view tries again. */
    preload: () => { loadView().catch(() => {}); },
  });
};
