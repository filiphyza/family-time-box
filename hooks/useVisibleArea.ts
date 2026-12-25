import { useEffect, useState } from 'react';

const measure = () => {
  const view = window.visualViewport;
  return { top: view?.offsetTop ?? 0, height: view?.height ?? window.innerHeight };
};

/** The part of the window the on-screen keyboard leaves free (the page itself keeps its size). */
export const useVisibleArea = () => {
  const [area, setArea] = useState(measure);
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const update = () => setArea(measure());
    update();
    view.addEventListener('resize', update);
    view.addEventListener('scroll', update);
    return () => { view.removeEventListener('resize', update); view.removeEventListener('scroll', update); };
  }, []);
  return area;
};
