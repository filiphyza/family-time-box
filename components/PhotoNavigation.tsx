import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Language } from '../types';
import { modalDialogOpen } from '../hooks/useOverlay';
import { translations } from '../utils/translations';

export interface PhotoNavigationProps {
  index: number;
  total: number;
  language: Language;
  onPrevious: () => void;
  onNext: () => void;
  activeEdge: 'left' | 'right' | null;
  disabled?: boolean;
  loop?: boolean; // The last photo leads back to the first (review mode).
  labels?: { group: string; position: string; previous: string; next: string }; // What is moved through, when not photos.
}

// Keep this state in App so an arrow stays revealed when navigation remounts a photo.
export const useViewportEdge = (): PhotoNavigationProps['activeEdge'] => {
  const [edge, setEdge] = useState<PhotoNavigationProps['activeEdge']>(null);

  useEffect(() => {
    let lastX: number | null = null;
    const updateEdge = () => {
      const margin = Math.min(80, window.innerWidth * 0.15);
      setEdge(lastX === null ? null : lastX <= margin ? 'left' : lastX >= window.innerWidth - margin ? 'right' : null);
    };
    const handlePointerMove = (event: PointerEvent) => {
      lastX = event.pointerType === 'touch' ? null : event.clientX;
      updateEdge();
    };
    const clearEdge = () => { lastX = null; setEdge(null); };
    const handlePointerOut = (event: PointerEvent) => { if (!event.relatedTarget) clearEdge(); };
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerout', handlePointerOut);
    window.addEventListener('blur', clearEdge);
    window.addEventListener('resize', updateEdge);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerout', handlePointerOut);
      window.removeEventListener('blur', clearEdge);
      window.removeEventListener('resize', updateEdge);
    };
  }, []);

  return edge;
};

const neighbours = ({ index, total, loop }: Pick<PhotoNavigationProps, 'index' | 'total' | 'loop'>) => {
  const loops = loop && index >= 0 && total > 1;
  return { hasPrevious: loops || index > 0, hasNext: loops || index >= 0 && index < total - 1 };
};

/** Where a swipe leads: the same places as the arrows, nothing at the ends. */
export const swipeTargets = (navigation: PhotoNavigationProps, disabled = false) => {
  const { hasPrevious, hasNext } = neighbours(navigation);
  return { onPrevious: hasPrevious && !disabled ? navigation.onPrevious : undefined, onNext: hasNext && !disabled ? navigation.onNext : undefined };
};

/** Arrows at the window's sides, shown when a mouse comes near. Touch screens swipe instead, so there they stay hidden. */
export const PhotoNavigation: React.FC<PhotoNavigationProps> = ({ index, total, language, onPrevious, onNext, activeEdge, disabled = false, loop = false, labels }) => {
  const t = translations[language];
  const text = labels || { group: t.photoNavigation, position: t.photoPosition, previous: t.previousPhoto, next: t.nextPhoto };
  const { hasPrevious, hasNext } = neighbours({ index, total, loop });
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (disabled || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || modalDialogOpen()) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input:not([type="checkbox"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="combobox"], [role="slider"], [role="spinbutton"]')) return;
      if (event.key === 'ArrowLeft' && hasPrevious) {
        event.preventDefault();
        onPrevious();
      } else if (event.key === 'ArrowRight' && hasNext) {
        event.preventDefault();
        onNext();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [disabled, hasPrevious, hasNext, onPrevious, onNext]);

  const arrowClasses = (available: boolean, edge: 'left' | 'right') => {
    const revealed = available && !disabled && activeEdge === edge;
    return `fixed top-1/2 -translate-y-1/2 flex h-16 w-11 items-center justify-center rounded-full bg-black/30 text-white/80 backdrop-blur-sm transition-opacity duration-200 hover:bg-black/50 hover:text-white focus-visible:opacity-100 focus-visible:pointer-events-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-sepia-400 motion-reduce:transition-none ${revealed ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`;
  };

  return (
    <div role="group" aria-label={text.group} className="rk-plate pointer-events-none fixed inset-0 z-[60]">
      <button type="button" onClick={onPrevious} disabled={disabled || !hasPrevious} aria-label={text.previous} title={`${text.previous} (←)`} className={`${arrowClasses(hasPrevious, 'left')} left-2 sm:left-4`}>
        <ChevronLeft size={28} aria-hidden="true" />
      </button>
      <span aria-label={text.position} aria-live="polite" aria-atomic="true" className="sr-only">{index + 1} / {total}</span>
      <button type="button" onClick={onNext} disabled={disabled || !hasNext} aria-label={text.next} title={`${text.next} (→)`} className={`${arrowClasses(hasNext, 'right')} right-2 sm:right-4`}>
        <ChevronRight size={28} aria-hidden="true" />
      </button>
    </div>
  );
};
