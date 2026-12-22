import React, { useEffect, useReducer, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Language } from '../types';
import { loadOnDemand, reloadApp } from '../utils/lazyLoad';
import { translations } from '../utils/translations';

const ViewFailed: React.FC<{ language: Language; retrying?: boolean; onRetry: () => void }> = ({ language, retrying = false, onRetry }) => {
  const t = translations[language];
  const button = 'flex min-h-[44px] items-center gap-2 rounded border border-edge bg-paper px-4 text-sm font-semibold text-ink hover:border-ink-soft';
  return (
    <div role="alert" className="m-4 space-y-4 border border-oxblood bg-vellum p-6 text-ink">
      <div><p className="font-semibold">{t.partFailed}</p><p className="mt-1 text-ink-soft">{t.partFailedHelp}</p></div>
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={onRetry} aria-busy={retrying} className={button}>
          <RefreshCw size={16} strokeWidth={1.5} className={retrying ? 'animate-spin' : ''} aria-hidden="true" />{t.treeRetry}
        </button>
        <button type="button" onClick={() => void reloadApp(language)} className={button}>{t.reloadApp}</button>
      </div>
    </div>
  );
};

/** Keeps an error inside one view from taking down the whole app. */
class ViewBoundary extends React.Component<{ language: Language; children: React.ReactNode }, { failed: boolean }> {
  // The project has no React type package.
  declare props: { language: Language; children: React.ReactNode };
  declare setState: (state: { failed: boolean }) => void;
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <ViewFailed language={this.props.language} onRetry={() => this.setState({ failed: false })} /> : this.props.children;
  }
}

/**
 * A view whose code is loaded when it is first shown, or earlier with preload().
 * Unlike React.lazy, a loaded view renders at once without its fallback, and a failed load can be tried again.
 */
export const lazyView = <P extends { language: Language }>(load: () => Promise<React.ComponentType<P>>, Fallback: React.FC<P>) => {
  let View: React.ComponentType<P> | undefined;
  const loadView = loadOnDemand(async () => { View = await load(); });
  const LazyView: React.FC<P> = props => {
    const [, loaded] = useReducer((count: number) => count + 1, 0);
    const [status, setStatus] = useState<'loading' | 'failed' | 'retrying'>('loading');
    const start = () => {
      loadView().then(loaded, error => { console.error('Could not load a view', error); setStatus('failed'); });
    };
    useEffect(() => { if (!View) start(); }, []);
    if (View) return <ViewBoundary language={props.language}><View {...props} /></ViewBoundary>;
    return status === 'loading' ? <Fallback {...props} />
      : <ViewFailed language={props.language} retrying={status === 'retrying'} onRetry={() => { setStatus('retrying'); start(); }} />;
  };
  return Object.assign(LazyView, {
    /** Fetches the code ahead of time. A failure is silent: showing the view tries again. */
    preload: () => { loadView().catch(() => {}); },
  });
};
