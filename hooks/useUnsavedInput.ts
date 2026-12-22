import { useEffect } from 'react';
import { holdInput } from '../utils/unsavedWork';

/** While `unsaved` is true and the component is on screen, a reload asks first. */
export const useUnsavedInput = (unsaved: boolean) => {
  useEffect(() => unsaved ? holdInput() : undefined, [unsaved]);
};
