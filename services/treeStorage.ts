import type { FamilyTreeArchive } from '../types';
import { emptyFamilyTree, validateFamilyTree } from '../utils/familyTree';
import { validateTreeSuggestions } from '../utils/treeSuggestions';

export type TreePart = keyof FamilyTreeArchive;
/** Gets the parts it asked for as they are stored now (others are empty) and returns the ones to write, or throws to change nothing. */
export type TreeChange = (stored: FamilyTreeArchive) => Partial<FamilyTreeArchive>;
export interface TreeWritten { before: FamilyTreeArchive; after: FamilyTreeArchive }

/** The records of the two parts, undefined when there are none yet. */
export const parseTree = ({ tree, suggestions }: Partial<Record<TreePart, unknown>>): FamilyTreeArchive => ({
  tree: tree === undefined ? emptyFamilyTree() : validateFamilyTree(tree),
  suggestions: suggestions === undefined ? [] : validateTreeSuggestions(suggestions).suggestions,
});

export const treeRecords = ({ tree, suggestions }: Partial<FamilyTreeArchive>): [TreePart, object][] => [
  ...(tree ? [['tree', validateFamilyTree(tree)] as [TreePart, object]] : []),
  ...(suggestions ? [['suggestions', validateTreeSuggestions({ suggestions })] as [TreePart, object]] : []),
];
