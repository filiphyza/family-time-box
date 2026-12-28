import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChartPie, GitBranch, Heart, Maximize, Minus, Plus, Target, UserRound, UserPlus, Camera, X, Sparkles, Unlink } from 'lucide-react';
import type { AvatarCrop, FamilyTreeData, FamilyTreePerson, FamilyTreeSuggestion, Language, Photo } from '../types';
import { addFamilyMember, saveRefusal, updateFamilyMember, removeFamilyMember, detachFamilyMember, canDeleteFamilyMember, type FamilyTreePersonDetails } from '../utils/familyTree';
import { getFamilyRelationshipLabels, getFamilyBranches, type FamilyBranch } from '../utils/familyRelationships';
import { layoutFamilyTree, TREE_NODE_HEIGHT, TREE_NODE_WIDTH } from '../utils/familyTreeLayout';
import { familyName, getFamilyMaidenNames, lifeYears, nameWithoutYears, personLabel, personNameKey } from '../utils/people';
import { idKey, type PeopleDirectory } from '../utils/personDirectory';
import { isPartialDate } from '../utils/partialDates';
import { translations } from '../utils/translations';
import { PersonPicker, type PickedPerson } from './PersonPicker';
import { PersonDetailsEditor, DeleteFamilyMember } from './PersonDetailsEditor';
import { DetachRelative, type FamilyLink } from './DetachRelative';
import { PersonAvatar, PersonAvatarPicker } from './PersonAvatar';
import { FamilyFan, fanLineageClass } from './FamilyFan';
import { layoutFamilyFan, type FanLineage } from '../utils/familyFan';
import { TreeSuggestionsDialog } from './TreeSuggestions';
import { aiSuggestionTranslations } from '../utils/aiSuggestionTranslations';
import { TreeSearch } from './TreeSearch';
import { TreeNotices } from './TreeNotices';
import { viewedFrom, type Permissions } from '../utils/roles';
import type { FamilySuggestionsApi } from '../hooks/useFamilySuggestions';
import { FamilySuggestionsButton, SuggestButton } from './FamilySuggestions';
import { saveProblem } from '../utils/saveProblem';
import { HistoryButton } from './HistoryButton';
import { FamilySuggestionList } from './lazyDialogs';
import type { LostTreeEdit } from '../hooks/useFamilyTree';
import { fanNeighbour, treeNeighbour, type Direction } from '../utils/familyNavigation';
import './FamilyTree.css';

type Relation = { type: 'self' | 'parent' | 'spouse' | 'child'; personId?: string; familyId?: string };
type Viewport = { x: number; y: number; scale: number };
type ChartView = 'tree' | 'fan';
const CHART_VIEW_KEY = 'ftb-tree-view';
const savedChartView = (): ChartView => { try { return localStorage.getItem(CHART_VIEW_KEY) === 'fan' ? 'fan' : 'tree'; } catch { return 'tree'; } };
// Box used to centre the view on a fan cell (the cell's middle; cells vary in size).
const FAN_FOCUS_WIDTH = 120, FAN_FOCUS_HEIGHT = 60;
/** What is open in the tree: a person's details or their form, and the kind of chart. */
export interface TreePlace { person?: string; edit?: boolean; chart?: ChartView }

interface Props {
  /** Where to start. */
  place: TreePlace;
  /** Where to go, once for each new object. */
  goal: TreePlace | null;
  onPlaceChange: (place: TreePlace) => void;
  tree: FamilyTreeData;
  can: Permissions;
  /** Who is looking: the tree is shown from their place. What is saved keeps its own starting person. */
  viewerId?: string;
  /** Fails when this person must stay in the tree. */
  checkDelete?: (personId: string) => Promise<void>;
  directory: PeopleDirectory;
  /** Relatives' suggestions; only in the hosted archive. */
  family?: FamilySuggestionsApi;
  photos: Photo[];
  language: Language;
  /** `before` is the tree that the user has changed. */
  onSave: (tree: FamilyTreeData, before: FamilyTreeData) => Promise<unknown>;
  suggestions?: FamilyTreeSuggestion[];
  onSuggestion?: (suggestions: FamilyTreeSuggestion[], confirm: boolean) => Promise<void>;
  /** Some edits are not in the archive yet. */
  waiting?: boolean;
  lost?: LostTreeEdit[];
  onDismissLost?: () => void;
}
// Names in the fan's outer rings are small, so it zooms in further than the tree.
const maxScale = (view: ChartView) => view === 'fan' ? 6 : 2;
const clampScale = (scale: number, minimum: number, maximum: number) => Math.min(maximum, Math.max(minimum, scale));
// Phones (portrait, or landscape with little height) get floating controls and a smaller start zoom.
// Keep these queries in sync with FamilyTree.css.
// Sheet vs. landscape is chosen by viewport orientation. index.html asks browsers not to resize
// the layout for the on-screen keyboard (interactive-widget=resizes-visual), so typing in the
// sheet does not turn a portrait viewport into a landscape one.
const COMPACT_QUERY = '(max-width: 639px), (orientation: landscape) and (max-height: 500px) and (pointer: coarse)';
// Portrait phones show person details as a bottom sheet; wider screens use a side drawer or column.
const SHEET_QUERY = '(max-width: 639px) and (orientation: portrait)';
const LANDSCAPE_QUERY = '(orientation: landscape) and (max-height: 500px) and (pointer: coarse)';
const DRAWER_QUERY = '(max-width: 850px), (orientation: landscape) and (max-height: 500px) and (pointer: coarse)';
const matches = (query: string) => typeof window !== 'undefined' && window.matchMedia(query).matches;
const homeScale = () => matches(COMPACT_QUERY) ? 0.7 : 0.9;

export const FamilyTree: React.FC<Props> = ({ place, goal, onPlaceChange, tree, can, viewerId, checkDelete, directory, family, photos, language, onSave, suggestions = [], onSuggestion, waiting, lost = [], onDismissLost }) => {
  const t = translations[language];
  const ai = aiSuggestionTranslations[language];
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  // Whoever is signed in is the starting person; the stored one is for archives without sign-in.
  const seen = useMemo(() => viewedFrom(tree, viewerId), [tree, viewerId]);
  const rootId = seen.rootId;
  const [selectedId, setSelectedId] = useState(place.person || rootId);
  const [detailsOpen, setDetailsOpen] = useState(Boolean(place.person));
  const [editRequest, setEditRequest] = useState(place.person && place.edit ? { person: place.person, edit: true } : null);
  // On wide screens the details are a column beside the tree: shown at first, hidden once closed.
  const [columnClosed, setColumnClosed] = useState(false);
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const [sheetHeight, setSheetHeight] = useState(0);
  const [relation, setRelation] = useState<Relation | null>(null);
  // A new person whose name is taken: their year of birth is asked for.
  const [namesake, setNamesake] = useState<{ name: string; year: string } | null>(null);
  // Someone chosen who has children too: the user is asked whether all of them are children of both.
  const [sharing, setSharing] = useState<{ choice: PickedPerson; first: string; second: string; children: string[] } | null>(null);
  const [detaching, setDetaching] = useState<FamilyLink | null>(null);
  const [avatarFor, setAvatarFor] = useState<FamilyTreePerson | null>(null);
  // The tree as it was when the open form was filled in: only what is changed there since is saved.
  const [formTree, setFormTree] = useState<FamilyTreeData | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveLock = useRef(false);
  const canvas = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const details = useRef<HTMLElement>(null);
  const detailsOpenRef = useRef(detailsOpen);
  detailsOpenRef.current = detailsOpen;
  const tapStart = useRef<{ x: number; y: number } | null>(null);
  const handleStart = useRef<number | null>(null);
  const handleDragged = useRef(false);
  // A press that starts on a card pans the tree once the finger moves; the card's click is then skipped.
  const cardPress = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const cardDragged = useRef(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const measuredSize = useRef({ width: 0, height: 0 });
  const measureCanvas = () => {
    const bounds = canvas.current?.getBoundingClientRect();
    const next = bounds ? { width: bounds.width, height: bounds.height } : measuredSize.current;
    measuredSize.current = next;
    return next;
  };
  const [view, setView] = useState<Viewport>({ x: 0, y: 0, scale: 0.9 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const [dragging, setDragging] = useState(false);
  const focusAfterSave = useRef<string | null>(null);
  const initializedRoot = useRef<string | null>(null);
  const layout = useMemo(() => layoutFamilyTree(seen), [seen]);
  // Tree or fan chart. The fan shows the starting person's children, the couple and the direct ancestors of both.
  const [chartView, setChartView] = useState<ChartView>(() => place.chart || savedChartView());
  const chartViewRef = useRef(chartView);
  chartViewRef.current = chartView;
  const fanLayout = useMemo(() => layoutFamilyFan(seen), [seen]);
  const fanCenters = useMemo(() => {
    const centers = new Map<string, { x: number; y: number }>();
    for (const cell of fanLayout.core) centers.set(cell.personId, cell.center);
    for (const segment of fanLayout.segments) if (segment.personId && !centers.has(segment.personId)) centers.set(segment.personId, segment.center);
    return centers;
  }, [fanLayout]);
  const maidenNames = useMemo(() => getFamilyMaidenNames(tree), [tree]);
  const relationshipLabels = useMemo(() => getFamilyRelationshipLabels(seen, language), [seen, language]);
  // Father's and mother's lines in two river colours that meet at the starting person (Rieky v3).
  const branches = useMemo(() => getFamilyBranches(seen), [seen]);
  const branchLegend = useMemo(() => {
    const present = new Set(branches.values());
    const labels: [FamilyBranch, string][] = [['paternal', t.treeBranchPaternal], ['maternal', t.treeBranchMaternal], ['own', t.treeBranchOwn], ['spouse', t.treeBranchSpouse]];
    return labels.filter(([branch]) => present.has(branch));
  }, [branches, t]);
  const nodes = useMemo(() => new Map(layout.nodes.map(node => [node.id, node])), [layout]);
  // Where a person sits in the current chart, in world coordinates (undefined when not shown, e.g. a cousin in the fan).
  const personBox = (id: string) => {
    if (chartViewRef.current === 'fan') {
      const center = fanCenters.get(id);
      return center && { x: center.x - FAN_FOCUS_WIDTH / 2, y: center.y - FAN_FOCUS_HEIGHT / 2, width: FAN_FOCUS_WIDTH, height: FAN_FOCUS_HEIGHT };
    }
    const node = nodes.get(id);
    return node && { x: node.x, y: node.y, width: TREE_NODE_WIDTH, height: TREE_NODE_HEIGHT };
  };
  const chartBounds = () => chartViewRef.current === 'fan'
    ? { minX: -fanLayout.radius, minY: -fanLayout.radius, maxX: fanLayout.radius, maxY: fanLayout.radius }
    : layout.bounds;
  const people = useMemo(() => new Map(tree.people.map(person => [person.id, person])), [tree.people]);
  // Someone who was removed elsewhere stays while their form is open, so that what was typed is not lost.
  const selected = people.get(selectedId) || formTree?.people.find(person => person.id === selectedId) || people.get(rootId);
  const parentFamily = tree.families.find(family => family.childIds.includes(selected?.id));
  const ownFamily = tree.families.find(family => family.parentIds.includes(selected?.id));
  const spouse = ownFamily?.parentIds.map(id => people.get(id)).find(person => person.id !== selected?.id);
  const photosOf = (personId: string): Photo[] => directory.photosByPerson.get(idKey(personId)) || [];
  const rankedPeople = useMemo(() => directory.people.map(person => people.get(person.personId)).filter(Boolean), [directory, people]);
  const avatarPhotoFor = (person: FamilyTreeData['people'][number]) => photosOf(person.id).find(photo => photo.id === person.avatarPhotoId);
  const avatarPerson = avatarFor && (people.get(avatarFor.id) || avatarFor);
  const saveAvatar = async (photoId: string | null, crop?: AvatarCrop) => {
    if (saveLock.current || !avatarPerson) throw new Error('Avatar save is unavailable.');
    if (photoId !== null && !photosOf(avatarPerson.id).some(photo => photo.id === photoId)) throw new Error('The tagged photo is no longer available.');
    const next = { ...tree, people: tree.people.map(person => {
      if (person.id !== avatarPerson.id) return person;
      const { avatarPhotoId, avatarCrop, ...rest } = person;
      return photoId === null ? rest : { ...rest, avatarPhotoId: photoId, ...(crop ? { avatarCrop: crop } : {}) };
    }) };
    saveLock.current = true;
    try {
      await onSave(next, tree);
      setAvatarFor(null);
    } finally { saveLock.current = false; }
  };

  const savePerson = async (details: FamilyTreePersonDetails) => {
    if (saveLock.current || !selected) throw new Error('A person is already being saved.');
    const before = formTree || tree;
    const next = updateFamilyMember(before, selected.id, details);
    saveLock.current = true; setSaving(true);
    try { await onSave(next, before); }
    finally { saveLock.current = false; setSaving(false); }
  };
  const deletePerson = async () => {
    if (saveLock.current || !selected) throw new Error('A person is already being saved.');
    const next = removeFamilyMember(tree, selected.id);
    saveLock.current = true; setSaving(true);
    try {
      await checkDelete?.(selected.id);
      await onSave(next, tree);
      const { rootId: shown } = viewedFrom(next, viewerId);
      setSelectedId(shown);
      setDetailsOpen(false);
      focusAfterSave.current = shown;
    } finally { saveLock.current = false; setSaving(false); }
  };

  const detach = async (personId: string) => {
    if (saveLock.current || !detaching) throw new Error('A person is already being saved.');
    const next = detachFamilyMember(tree, detaching.familyId, personId);
    saveLock.current = true; setSaving(true);
    try {
      await onSave(next, tree);
      // The button that was used is gone together with the relative.
      requestAnimationFrame(() => details.current?.querySelector<HTMLElement>('.ft-details-close')?.focus({ preventScroll: true }));
    } finally { saveLock.current = false; setSaving(false); }
  };

  // The part of the canvas not covered by open details (a bottom sheet on portrait phones, a drawer
  // from the right on tablets and landscape phones) or by the floating phone controls.
  const visibleCanvas = (viewport: { width: number; height: number }) => {
    const area = { left: matches(LANDSCAPE_QUERY) ? 64 : 0, top: matches(SHEET_QUERY) ? 60 : 0, right: viewport.width, bottom: viewport.height - (matches(SHEET_QUERY) ? 64 : 0) };
    const panel = details.current;
    if (detailsOpenRef.current && panel && matches(DRAWER_QUERY)) {
      if (matches(SHEET_QUERY)) area.bottom = Math.max(area.top + TREE_NODE_HEIGHT * 0.5, viewport.height - panel.offsetHeight - 64);
      else area.right = Math.max(area.left + TREE_NODE_WIDTH * 0.5, viewport.width - panel.offsetWidth);
    }
    return area;
  };
  const centerPerson = (id: string, scale = viewRef.current.scale) => {
    const node = personBox(id);
    const viewport = measureCanvas();
    if (!node || !viewport.width) return;
    // Center in the whole canvas when nothing covers it, as on desktop.
    const area = detailsOpenRef.current ? visibleCanvas(viewport) : { left: 0, top: 0, right: viewport.width, bottom: viewport.height };
    setView({ scale, x: (area.left + area.right) / 2 - (node.x + node.width / 2) * scale, y: (area.top + area.bottom) / 2 - (node.y + node.height / 2) * scale });
  };
  // After the details open over the tree, pan only if the chosen card ended up hidden beneath them.
  const revealSelected = (id: string) => requestAnimationFrame(() => {
    const node = personBox(id);
    const viewport = measureCanvas();
    if (!node || !viewport.width || !matches(DRAWER_QUERY)) return;
    const { x, y, scale } = viewRef.current;
    const area = visibleCanvas(viewport);
    const left = x + node.x * scale, top = y + node.y * scale;
    const visible = left >= area.left && left + node.width * scale <= area.right && top >= area.top && top + node.height * scale <= area.bottom;
    if (!visible) centerPerson(id);
  });
  const centerRoot = () => rootId && centerPerson(rootId, homeScale());
  const zoom = (factor: number, point?: { x: number; y: number }) => {
    if (!point) {
      // Zoom around the middle of what the user can actually see, not a spot under the details.
      const bounds = canvas.current?.getBoundingClientRect();
      const viewport = { width: bounds?.width || size.width, height: bounds?.height || size.height };
      const area = detailsOpenRef.current ? visibleCanvas(viewport) : { left: 0, top: 0, right: viewport.width, bottom: viewport.height };
      point = { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 };
    }
    const pivot = point;
    setView(current => {
      const scale = clampScale(current.scale * factor, Math.min(0.01, current.scale), maxScale(chartViewRef.current));
      return { scale, x: pivot.x - (pivot.x - current.x) * scale / current.scale, y: pivot.y - (pivot.y - current.y) * scale / current.scale };
    });
  };
  const fitTree = () => {
    const { minX, minY, maxX, maxY } = chartBounds();
    const viewport = measureCanvas();
    // Where details cover the tree, Fit puts them away so the whole tree stays readable.
    if (detailsOpenRef.current && matches(DRAWER_QUERY)) { detailsOpenRef.current = false; setDetailsOpen(false); }
    const compact = matches(COMPACT_QUERY);
    // Fit into the part of the canvas not covered by open details or the floating phone controls.
    const area = detailsOpenRef.current || compact ? visibleCanvas(viewport) : { left: 0, top: 0, right: viewport.width, bottom: viewport.height };
    const margin = compact ? 16 : 32;
    const top = area.top + margin, left = area.left + margin;
    const bottom = viewport.height - area.bottom + (compact ? 8 : 48), right = viewport.width - area.right + margin;
    const scale = Math.min(1, Math.max(Number.EPSILON, Math.min((viewport.width - left - right) / Math.max(1, maxX - minX), (viewport.height - top - bottom) / Math.max(1, maxY - minY))));
    setView({ scale, x: left + (viewport.width - left - right) / 2 - (minX + maxX) / 2 * scale, y: top + (viewport.height - top - bottom) / 2 - (minY + maxY) / 2 * scale });
  };

  useLayoutEffect(() => {
    if (!canvas.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const next = { width: entry.contentRect.width, height: entry.contentRect.height };
      const previous = measuredSize.current;
      if (previous.width && previous.height) setView(current => ({ ...current, x: current.x + (next.width - previous.width) / 2, y: current.y + (next.height - previous.height) / 2 }));
      measuredSize.current = next;
      setSize(next);
    });
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, [rootId]);

  useLayoutEffect(() => {
    if (!rootId || !size.width) return;
    if (initializedRoot.current !== rootId) {
      initializedRoot.current = rootId;
      // The fan opens as a whole wheel; the tree opens on the starting person.
      if (place.person && personBox(selectedId)) centerPerson(selectedId, homeScale());
      else if (chartViewRef.current === 'fan') fitTree(); else centerPerson(rootId, homeScale());
    } else if (focusAfterSave.current) {
      centerPerson(focusAfterSave.current);
      focusAfterSave.current = null;
    } else if (selected && shownBox.current?.id === selected.id) {
      // Others' changes may move everyone: the chosen person stays where they are on the screen.
      const { x, y } = shownBox.current, box = personBox(selected.id);
      if (box && (box.x !== x || box.y !== y)) setView(current => ({ ...current, x: current.x + (x - box.x) * current.scale, y: current.y + (y - box.y) * current.scale }));
    }
  }, [layout, size, rootId]);

  // Where the chosen person was drawn last, in the chart that is shown.
  const shownBox = useRef<{ id: string; x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const box = selected && personBox(selected.id);
    shownBox.current = box ? { id: selected.id, x: box.x, y: box.y } : null;
  });

  const switchChartView = (next: ChartView) => {
    if (next === chartViewRef.current) return;
    chartViewRef.current = next;
    setChartView(next);
    try { localStorage.setItem(CHART_VIEW_KEY, next); } catch { /* private mode: keep the choice for this visit only */ }
    // Show the whole wheel, or return to the chosen person in the tree.
    if (next === 'fan') fitTree();
    else centerPerson(selected && nodes.has(selected.id) ? selected.id : rootId!, Math.min(maxScale(next), Math.max(viewRef.current.scale, homeScale())));
  };
  // Grandparents' surnames name the coloured lines of the fan, four for each side (its parents when grandparents are unknown).
  const fanLegend = useMemo(() => {
    // "Ján Kováč st." belongs to the Kováč line, not to "st.".
    const surname = (id: string) => {
      const person = people.get(id);
      if (!person) return '';
      const elder = /(^|\s+)(st|ml|sr|jr)\.?$/i, own = familyName(person).replace(elder, '');
      return own || nameWithoutYears(person).replace(elder, '').split(' ').at(-1) || person.name;
    };
    return ['me', 'spouse'].flatMap(side => {
      const known = fanLayout.segments.filter(segment => segment.personId && segment.key.startsWith(side));
      const grandparents = known.filter(segment => segment.generation === 2);
      return (grandparents.length ? grandparents : known.filter(segment => segment.generation === 1)).map(segment => [segment.lineage,
        segment.lineage === 'paternal' ? t.treeBranchPaternal : segment.lineage === 'maternal' ? t.treeBranchMaternal : surname(segment.personId!)] as [FanLineage, string]);
    });
  }, [fanLayout, people, t]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = element.getBoundingClientRect();
      zoom(Math.exp(-Math.max(-120, Math.min(120, event.deltaY)) * 0.005), { x: event.clientX - bounds.left, y: event.clientY - bounds.top });
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [rootId]);

  useEffect(() => {
    if (!detailsOpen) setSheetExpanded(false);
    const panel = details.current;
    if (!detailsOpen || !panel) { setSheetHeight(0); return; }
    const observer = new ResizeObserver(() => setSheetHeight(matches(SHEET_QUERY) ? panel.offsetHeight : 0));
    observer.observe(panel);
    return () => observer.disconnect();
  }, [detailsOpen, selected?.id]);

  useEffect(() => {
    if (!relation || !dialog.current) return;
    const element = dialog.current;
    element.showModal();
    element.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    return () => { if (element.open) element.close(); };
  }, [relation]);

  const relationOpener = useRef<HTMLElement | null>(null);
  const openRelation = (next: Relation) => { relationOpener.current = document.activeElement as HTMLElement | null; setError(null); setNamesake(null); setSharing(null); setRelation(next); };
  const closeRelation = () => {
    if (saveLock.current) return;
    setRelation(null); setError(null); setNamesake(null); setSharing(null);
    // Give focus back to the button that opened the dialog.
    requestAnimationFrame(() => { if (relationOpener.current?.isConnected) relationOpener.current.focus({ preventScroll: true }); });
  };
  const commit = async (choice: PickedPerson, action: Relation, birthDate?: string, shareChildren?: boolean) => {
    if (saveLock.current) return;
    setError(null);
    let next: FamilyTreeData;
    try { next = addFamilyMember(tree, choice.name, action, { personId: choice.personId, createNew: choice.createNew, birthDate, shareChildren }); }
    catch (cause) {
      const code = (cause as { code?: keyof typeof t.treeErrors }).code;
      if (code === 'sharedChildren' && action.personId) {
        const person = tree.people.find(person => choice.personId ? person.id === choice.personId : personNameKey(person.name) === personNameKey(choice.name))!;
        const own = tree.families.find(family => (action.type === 'parent' ? family.childIds : family.parentIds).includes(action.personId!))!;
        const other = tree.families.find(family => family.parentIds.includes(person.id))!;
        setSharing({ choice, first: own.parentIds[0], second: person.id, children: [...own.childIds, ...other.childIds] });
        return;
      }
      if (code === 'duplicateName' && !birthDate) { setNamesake({ name: choice.name, year: '' }); return; }
      setError(code && t.treeErrors[code] || t.treeInvalidRelation);
      return;
    }
    saveLock.current = true;
    setSaving(true);
    try {
      await onSave(next, tree);
      const added = next.people.find(person => !people.has(person.id)) || next.people.find(person => choice.personId ? person.id === choice.personId : personNameKey(person.name) === personNameKey(choice.name));
      if (added) { focusAfterSave.current = added.id; setSelectedId(added.id); }
      setRelation(null); setNamesake(null); setSharing(null);
    } catch (cause) {
      // Added elsewhere meanwhile.
      if (saveRefusal(cause) === 'duplicateName' && !birthDate) setNamesake({ name: choice.name, year: '' });
      else setError(saveProblem(cause, language, t.treeSaveFailed));
    }
    finally { saveLock.current = false; setSaving(false); }
  };
  const labelOf = (id?: string | null) => { const person = people.get(id); return person ? personLabel(person) : ''; };
  const relationTitle = relation?.type === 'parent' ? t.treeAddParent : relation?.type === 'spouse' ? t.treeAddSpouse : t.treeAddChild;
  const relationNames = relation?.familyId
    ? tree.families.find(family => family.id === relation.familyId)?.parentIds.map(labelOf).join(' & ')
    : labelOf(relation?.personId);
  const endPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    if (cardPress.current?.pointerId === event.pointerId) cardPress.current = null;
    if (!pointers.current.size) setDragging(false);
  };
  // Closing with the close button or Escape returns focus to the person's card.
  const openDetails = (id: string) => { setSelectedId(id); setDetailsOpen(true); setColumnClosed(false); revealSelected(id); };
  const detailsShown = matches(DRAWER_QUERY) ? detailsOpen : !columnClosed;
  const closeDetails = () => {
    setDetailsOpen(false); setColumnClosed(true);
    if (selected) canvas.current?.querySelector<HTMLElement>(`[data-person-id="${CSS.escape(selected.id)}"]`)?.focus({ preventScroll: true });
  };
  const chosen = selected && detailsShown && (detailsOpen || Boolean(formTree) || selected.id !== rootId) ? selected.id : undefined;
  const editingForm = Boolean(chosen && formTree);
  // Layout effects: a passive one could still be waiting when Back or Forward arrives, and would report the old place.
  useLayoutEffect(() => { onPlaceChange({ person: chosen, edit: editingForm, chart: chartView }); }, [chosen, editingForm, chartView]);
  const reachedGoal = useRef(goal);
  useLayoutEffect(() => {
    if (!goal || goal === reachedGoal.current) return;
    reachedGoal.current = goal;
    const { person, edit, chart } = goal;
    if (chart) { chartViewRef.current = chart; setChartView(chart); }
    if (!edit || person !== selected?.id) setFormTree(null); // or the next person would count as being edited
    setSelectedId(person || rootId); setColumnClosed(false);
    detailsOpenRef.current = Boolean(person); setDetailsOpen(Boolean(person));
    setEditRequest({ person: person || rootId!, edit: Boolean(edit) });
    if (person) requestAnimationFrame(() => centerPerson(person));
  }, [goal]);
  // Bottom sheet handle: tap to expand or shrink, swipe down to put the sheet away.
  const dragSheet = (offset: number | null) => {
    const panel = details.current;
    if (!panel) return;
    panel.style.transition = offset === null ? '' : 'none';
    panel.style.transform = offset === null ? '' : `translateY(${offset}px)`;
    const workspace = panel.parentElement;
    if (workspace) workspace.style.setProperty('--ft-sheet-drag', offset === null ? '0px' : `${offset}px`);
    const controls = workspace?.querySelector<HTMLElement>('.ft-subheader');
    if (controls) controls.style.transition = offset === null ? '' : 'none';
  };
  const moveHandle = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (handleStart.current !== null) dragSheet(Math.max(-24, event.clientY - handleStart.current));
  };
  const endHandle = (event: React.PointerEvent<HTMLButtonElement>) => {
    const start = handleStart.current;
    handleStart.current = null;
    dragSheet(null);
    if (start === null) return;
    // Taps arrive as a click (which also serves keyboards and screen readers); only real swipes act here.
    const distance = event.clientY - start;
    handleDragged.current = Math.abs(distance) > 50;
    if (distance > 50) { if (sheetExpanded) setSheetExpanded(false); else closeDetails(); }
    else if (distance < -50) setSheetExpanded(true);
  };
  // On phones and tablets the details cover the tree; a tap on empty canvas puts them away.
  const tapCanvas = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = tapStart.current;
    tapStart.current = null;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6 && detailsOpenRef.current && matches(DRAWER_QUERY)) setDetailsOpen(false);
  };
  // On phones, jumping to a relative zooms back in to a readable size if the tree was zoomed far out.
  const goTo = (id: string) => { setSelectedId(id); centerPerson(id, matches(COMPACT_QUERY) ? Math.max(viewRef.current.scale, homeScale()) : viewRef.current.scale); };
  // Search shows the person in the chart; the fan has only the household and its direct ancestors, so others are shown in the tree.
  const findPerson = (id: string) => {
    if (chartViewRef.current === 'fan' && !fanCenters.has(id)) switchChartView('tree');
    openDetails(id);
    centerPerson(id, chartViewRef.current === 'fan' ? viewRef.current.scale : Math.max(viewRef.current.scale, homeScale()));
    canvas.current?.focus({ preventScroll: true });
  };
  // Arrow keys walk through the family; going back the way you came returns to the same person.
  const trail = useRef(new Map<string, string>());
  const walk = (direction: Direction) => {
    if (!selected || !rootId) return;
    const from = selected.id;
    const known = trail.current.get(`${direction}:${from}`);
    const next = known && people.has(known) ? known
      : chartViewRef.current === 'fan' ? fanNeighbour(fanLayout, rootId, from, direction) : treeNeighbour(seen, layout, from, direction);
    if (!next) return;
    if (direction === 'up' || direction === 'down') trail.current.set(`${direction === 'up' ? 'down' : 'up'}:${next}`, from);
    goTo(next);
    canvas.current?.querySelector<HTMLElement>(`[data-person-id="${CSS.escape(next)}"]`)?.focus({ preventScroll: true });
  };
  useEffect(() => { trail.current.clear(); }, [tree, chartView]);
  const handleKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
    if (event.key === 'Escape') { if (detailsShown) { event.preventDefault(); closeDetails(); } return; }
    const direction = ({ ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' } as Record<string, Direction>)[event.key];
    if (!direction || !rootId || (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]'))) return;
    // An open form keeps its unsaved text: arrows would leave the person.
    if (saving || details.current?.querySelector('.ft-person-form')) return;
    event.preventDefault();
    if (event.shiftKey) {
      const [x, y] = { up: [0, 60], down: [0, -60], left: [60, 0], right: [-60, 0] }[direction];
      setView(current => ({ ...current, x: current.x + x, y: current.y + y }));
    } else walk(direction);
  };
  const handleKeyRef = useRef(handleKey);
  handleKeyRef.current = handleKey;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleKeyRef.current(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const personLink = (id: string) => <button key={id} type="button" className="ft-person-link" aria-label={`${language === 'sk' ? 'Prejsť na' : 'Go to'} ${people.get(id)?.name}`} onClick={() => goTo(id)}>{labelOf(id)}</button>;

  const relativeRow = (id: string, link: FamilyLink) => <div key={id} className="ft-relative">
    {personLink(id)}
    {can.edit && <button type="button" className="ft-detach" disabled={saving} aria-label={t.treeDetachPerson.replace('{name}', labelOf(id))} title={t.treeDetach} onClick={() => setDetaching(link)}><Unlink size={15} aria-hidden="true" /></button>}
  </div>;
  const detachFamily = detaching && tree.families.find(family => family.id === detaching.familyId && family.parentIds.includes(detaching.parentId) && family.childIds.includes(detaching.childId));

  const heading = (
    <header className="ft-heading flex min-h-[38px] items-center justify-between gap-4">
      <div className="rk-titleblock">
        <div className="rk-title-line">
          <h1>{t.familyTree}</h1>
          {rootId && <span className="rk-title-meta ft-count-meta">{tree.people.length} {t.peopleCount}</span>}
        </div>
      </div>
      {family && <FamilySuggestionsButton family={family} suggestions={family.waiting('person')} language={language} />}
    </header>
  );

  return (<>
    {/* The form is gone when someone else started the tree. */}
    <TreeNotices refused={rootId && !relation ? error : null} onClose={() => setError(null)} waiting={waiting} lost={lost} onDismiss={onDismissLost} language={language} />
    <section className={`ft-section ${rootId ? 'ft-section-populated' : ''}`} aria-label={t.familyTree}>
      {!rootId && heading}

      {!rootId ? !can.edit ? <p className="py-20 text-center text-ink-soft ft-empty">{t.treeEmpty}</p> : (
        <div className="ft-empty">
          <div className="ft-empty-symbol"><GitBranch size={38} strokeWidth={1.4} /></div>
          <h2>{t.treeStart}</h2><p>{t.treeStartDescription}</p>
          <fieldset disabled={saving} className="ft-start-picker"><PersonPicker people={directory.people} language={language} label={t.treeYourName} submitLabel={t.treeStartButton} onSelect={person => commit(person, { type: 'self' })} /></fieldset>
          <p className="ft-empty-note">{t.treeSharedPeople}</p>
          {error && <p role="alert" className="ft-error">{error}</p>}
          {saving && <p role="status">{t.treeSaving}</p>}
        </div>
      ) : (
        <div className={`ft-workspace ${sheetExpanded ? 'ft-sheet-expanded' : ''} ${columnClosed ? 'ft-column-closed' : ''}`} style={{ '--ft-sheet-offset': `${sheetHeight}px` } as React.CSSProperties}
          // Fallback for browsers without overflow:clip (iOS before 16): never let the workspace scroll.
          onScroll={event => { if (event.target === event.currentTarget) event.currentTarget.scrollTo(0, 0); }}>
          <div className="ft-subheader">
            {heading}
            <TreeSearch people={rankedPeople} maidenNames={maidenNames} relationshipLabels={relationshipLabels} language={language} onSelect={findPerson} />
            <div className="ft-toolbar" role="toolbar" aria-label={t.familyTree}>
              <div className="ft-zoom-controls">
                <button type="button" aria-label={t.treeZoomOut} title={t.treeZoomOut} disabled={view.scale <= 0.01} onClick={() => zoom(1 / 1.2)}><Minus size={17} /></button>
                <output aria-live="polite" data-testid="tree-zoom">{Math.round(view.scale * 100)}%</output>
                <button type="button" aria-label={t.treeZoomIn} title={t.treeZoomIn} disabled={view.scale >= maxScale(chartView)} onClick={() => zoom(1.2)}><Plus size={17} /></button>
              </div>
              <div className="ft-chart-switch" role="group" aria-label={t.treeViewLabel}>
                <button type="button" aria-pressed={chartView === 'tree'} title={t.treeViewTree} aria-label={t.treeViewTree} onClick={() => switchChartView('tree')} data-testid="tree-view-tree"><GitBranch size={16} /><span>{t.treeViewTree}</span></button>
                <button type="button" aria-pressed={chartView === 'fan'} title={t.treeViewFan} aria-label={t.treeViewFan} onClick={() => switchChartView('fan')} data-testid="tree-view-fan"><ChartPie size={16} /><span>{t.treeViewFan}</span></button>
              </div>
              <div className="ft-view-controls">
                {can.edit && onSuggestion && suggestions.length > 0 && <button type="button" className="ft-suggestions-toggle" onClick={() => setSuggestionsOpen(true)} title={ai.treeSuggestionsTitle} aria-label={`${ai.treeSuggestions}: ${suggestions.length}`}><Sparkles size={16} /><span>{ai.treeSuggestions}</span><span className="ft-suggestions-count">{suggestions.length}</span></button>}
                <button type="button" onClick={fitTree} title={t.treeFit} aria-label={t.treeFit}><Maximize size={16} /><span>{t.treeFit}</span></button>
                <button type="button" onClick={centerRoot} title={t.treeCenter} aria-label={t.treeCenter}><Target size={16} /><span>{t.treeCenter}</span></button>
                <button type="button" className="ft-details-toggle" onClick={() => { if (detailsShown) { setDetailsOpen(false); setColumnClosed(true); } else if (selected) openDetails(selected.id); }} aria-label={t.treeDetails} title={t.treeDetails} aria-expanded={detailsShown} aria-controls="family-tree-details"><UserRound size={16} /></button>
              </div>
            </div>
          </div>
          <div className="ft-map">
            <div ref={canvas} className={`ft-canvas ${dragging ? 'ft-dragging' : ''} ft-canvas-${chartView}`} data-chart-view={chartView} role="region" tabIndex={0} aria-label={t.treeCanvas} aria-describedby="tree-canvas-hint" data-testid="family-tree-canvas" data-scale={view.scale}
              onPointerDown={event => {
                if (event.button !== 0) return;
                // Person cards and fan cells keep their tap; other buttons inside the canvas act on their own.
                const card = (event.target as Element).closest('button, [data-fan-target]');
                if (card && card.tagName === 'BUTTON' && !card.classList.contains('ft-node')) return;
                if (card) {
                  // Leave the card its tap; start panning only once the finger moves (see onPointerMove).
                  cardDragged.current = false;
                  if (!pointers.current.size) cardPress.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
                  pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
                  tapStart.current = null;
                  return;
                }
                event.preventDefault();
                event.currentTarget.focus({ preventScroll: true });
                event.currentTarget.setPointerCapture(event.pointerId);
                pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
                tapStart.current = pointers.current.size === 1 ? { x: event.clientX, y: event.clientY } : null;
                setDragging(true);
              }}
              onPointerMove={event => {
                const previous = pointers.current.get(event.pointerId);
                if (!previous) return;
                const press = cardPress.current;
                if (press?.pointerId === event.pointerId) {
                  if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 6) return;
                  cardPress.current = null;
                  cardDragged.current = true;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setDragging(true);
                }
                const before = [...pointers.current.values()];
                pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
                const after = [...pointers.current.values()];
                if (after.length === 1) setView(current => ({ ...current, x: current.x + event.clientX - previous.x, y: current.y + event.clientY - previous.y }));
                else {
                  const bounds = event.currentTarget.getBoundingClientRect();
                  const mid = (points: typeof before) => ({ x: (points[0].x + points[1].x) / 2 - bounds.left, y: (points[0].y + points[1].y) / 2 - bounds.top });
                  const distance = (points: typeof before) => Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
                  const oldMid = mid(before), newMid = mid(after);
                  setView(current => {
                    const scale = clampScale(current.scale * distance(after) / Math.max(1, distance(before)), Math.min(0.01, current.scale), maxScale(chartViewRef.current));
                    return { scale, x: newMid.x - (oldMid.x - current.x) * scale / current.scale, y: newMid.y - (oldMid.y - current.y) * scale / current.scale };
                  });
                }
              }}
              onPointerUp={event => { tapCanvas(event); endPointer(event); }} onPointerCancel={endPointer}
              // A card losing its implicit touch capture to the canvas (pan from a card) is not the end of the gesture.
              onLostPointerCapture={event => { if (event.target === event.currentTarget) endPointer(event); }}
              onKeyDown={event => {
                if (event.target !== event.currentTarget) return;
                if (event.key === '+' || event.key === '=') { event.preventDefault(); zoom(1.2); }
                else if (event.key === '-') { event.preventDefault(); zoom(1 / 1.2); }
                else if (event.key === '0' || event.key === 'Home') { event.preventDefault(); centerRoot(); }
              }}>
              <div className="ft-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
                {chartView === 'fan' ? <FamilyFan tree={seen} layout={fanLayout} selectedId={selected?.id} disabled={saving} relationshipLabels={relationshipLabels}
                  selectLabel={t.treeSelect} addParentLabel={t.treeFanAddParent}
                  onSelect={id => { const dragged = cardDragged.current; cardDragged.current = false; if (dragged) return; openDetails(id); }}
                  onAddParent={can.edit ? childId => { const dragged = cardDragged.current; cardDragged.current = false; if (dragged) return; setSelectedId(childId); openRelation({ type: 'parent', personId: childId }); } : undefined}
                  onFocusPerson={id => centerPerson(id)} /> : <>
                <svg className="ft-connections" width="1" height="1" aria-hidden="true">
                  {layout.families.map(family => <g key={family.id} data-family-id={family.id} data-route-lane={family.lane} data-route-y={family.y}>
                    {family.partnerLine && <path className="ft-spouse-line" d={`M ${family.partnerLine.x1} ${family.partnerLine.y} H ${family.partnerLine.x2}`} />}
                    {family.stem && <path data-connector="stem" d={`M ${family.stem.x} ${family.stem.y1} V ${family.stem.y2}`} />}
                    {family.busSegments.map((segment, index) => <path key={`bus-${index}`} data-connector="bus" d={`M ${segment.x1} ${segment.y} H ${segment.x2}`} />)}
                    {family.branches.map(branch => <path key={branch.personId} data-child-id={branch.personId} d={`M ${branch.x} ${branch.y1} V ${branch.y2}`} />)}
                    {family.junctions.map(point => <circle key={point.x} className="ft-family-junction" cx={point.x} cy={point.y} r="2.5" />)}
                    {family.union && <circle cx={family.union.x} cy={family.union.y} r="5" className="ft-union-dot" />}
                  </g>)}
                </svg>
                {layout.nodes.map(node => {
                  const person = people.get(node.id);
                  const isRoot = node.id === rootId;
                  const maidenName = maidenNames.get(node.id)?.display;
                  const years = lifeYears(person);
                  const accessibleDescription = [relationshipLabels.get(node.id), years, maidenName ? `${t.treeMaidenName}: ${maidenName}` : ''].filter(Boolean).join(' · ');
                  const count = photosOf(person.id).length;
                  return <button key={node.id} type="button" className={`ft-node ft-branch-${branches.get(node.id) ?? 'none'} ${selected?.id === node.id ? 'ft-node-selected' : ''} ${isRoot ? 'ft-node-root' : ''}`} aria-label={`${t.treeSelect} ${person.name}`} aria-pressed={selected?.id === node.id} aria-description={accessibleDescription} disabled={saving} data-person-id={node.id}
                    onClick={event => { const dragged = cardDragged.current && event.detail > 0; cardDragged.current = false; if (dragged) return; openDetails(node.id); }} onFocus={() => { if (document.activeElement?.matches(':focus-visible')) centerPerson(node.id); }}
                    style={{ left: node.x, top: node.y, width: TREE_NODE_WIDTH, height: TREE_NODE_HEIGHT }}>
                    <span className="ft-avatar"><PersonAvatar person={person} photo={avatarPhotoFor(person)} /></span>
                    <span className="ft-node-content"><span className="ft-node-role" title={relationshipLabels.get(node.id)}>{relationshipLabels.get(node.id)}</span><strong>{nameWithoutYears(person)}</strong>{years && <span className="ft-node-years">{years}</span>}{maidenName && <span className="ft-maiden-name" aria-label={`${t.treeMaidenName}: ${maidenName}`} title={`${t.treeMaidenName}: ${maidenName}`}>({maidenName})</span>}<span className="ft-photo-count">{count} {t.treePhotos}</span></span>
                  </button>;
                })}
                </>}
              </div>
            </div>
            <p id="tree-canvas-hint" className="ft-canvas-hint">{chartView === 'fan' ? t.treeFanHint + (can.edit ? ` · ${t.treeFanHintAdd}` : '') : t.treeCanvasHint}</p>
            {chartView === 'fan' ? fanLegend.length > 0 && <ul className="ft-legend ft-fan-legend" aria-label={t.treeFanLegend} data-testid="fan-legend">
              {fanLegend.map(([lineage, label]) => <li key={String(lineage)} className={fanLineageClass(lineage)}><span aria-hidden="true" />{label}</li>)}
            </ul> : branchLegend.length > 1 && <ul className="ft-legend" aria-label={t.treeBranchLegend}>
              {branchLegend.map(([branch, label]) => <li key={branch} className={`ft-branch-${branch}`}><span aria-hidden="true" />{label}</li>)}
            </ul>}
          </div>
          {selected && <aside ref={details} id="family-tree-details" className={`ft-details ${detailsOpen ? 'ft-details-open' : ''}`} aria-label={selected.name} aria-busy={saving}>
            <div className="ft-detail-header">
              <button type="button" className="ft-sheet-handle" aria-label={sheetExpanded ? t.treeShrinkDetails : t.treeExpandDetails} aria-expanded={sheetExpanded} aria-controls="family-tree-details"
                onPointerDown={event => { handleDragged.current = false; handleStart.current = event.clientY; event.currentTarget.setPointerCapture(event.pointerId); }}
                onPointerMove={moveHandle} onPointerUp={endHandle} onPointerCancel={() => { handleStart.current = null; dragSheet(null); }}
                onClick={() => { if (handleDragged.current) handleDragged.current = false; else setSheetExpanded(current => !current); }}><span aria-hidden="true" /></button>
              <button type="button" className="ft-details-close" aria-label={t.close} onClick={closeDetails}><X size={20} /></button>
              <div className="ft-detail-top">
                {can.edit ? <button type="button" className="ft-detail-icon ft-avatar-button" disabled={saving} aria-label={t.treeChangeAvatar.replace('{name}', selected.name)} title={t.treeChangeAvatar.replace('{name}', selected.name)} onClick={() => setAvatarFor(selected)}>
                  <PersonAvatar person={selected} photo={avatarPhotoFor(selected)} />
                  <span className="ft-avatar-camera" aria-hidden="true"><Camera size={13} /></span>
                </button> : <span className="ft-detail-icon"><PersonAvatar person={selected} photo={avatarPhotoFor(selected)} /></span>}
                <span className="ft-node-role">{relationshipLabels.get(selected.id)}</span><h2>{personLabel(selected)}</h2>{maidenNames.get(selected.id)?.display && <p className="ft-detail-maiden">{t.treeMaidenName}: {maidenNames.get(selected.id)!.display}</p>}<p>{photosOf(selected.id).length} {t.treePhotos}</p>
              </div>
            </div>
            {family && <SuggestButton key={`suggest-${selected.id}`} family={family} kind="person" targetId={selected.id} language={language} className="-ml-3 text-ink-soft" />}
            {family?.canDecide && <FamilySuggestionList key={`family-${selected.id}`} family={family} suggestions={family.waiting('person', selected.id)} language={language} />}
            <PersonDetailsEditor key={selected.id} person={selected} maidenNameInfo={(maidenNames.get(selected.id) || getFamilyMaidenNames(formTree!).get(selected.id))!} language={language} disabled={saving} request={editRequest?.person === selected.id ? editRequest : null} onEditing={editing => { setFormTree(editing ? tree : null); if (editing) setEditRequest(null); }} onSave={can.edit ? savePerson : undefined} />
            <div className="ft-detail-section"><h3>{t.treeParents}</h3>
              {parentFamily?.parentIds.length ? <div className="ft-name-list">{parentFamily.parentIds.map(id => relativeRow(id, { familyId: parentFamily.id, childId: selected.id, parentId: id }))}</div> : <p>{t.treeNoParents}</p>}
              {can.edit && (!parentFamily || parentFamily.parentIds.length < 2) && <button type="button" className="ft-action" disabled={saving} onClick={() => openRelation({ type: 'parent', personId: selected.id })}><Plus size={16} />{t.treeAddParent}</button>}
            </div>
            <div className="ft-detail-section"><h3>{t.treeSpouse}</h3>
              {spouse ? personLink(spouse.id) : <><p>{t.treeNoSpouse}</p>{can.edit && <button type="button" className="ft-action" disabled={saving} onClick={() => openRelation({ type: 'spouse', personId: selected.id })}><Heart size={15} />{t.treeAddSpouse}</button>}</>}
            </div>
            <div className="ft-detail-section">{spouse && <><h3>{t.treeCouple}</h3><p className="ft-couple-names">{ownFamily.parentIds.map(labelOf).join(' & ')}</p></>}
              <h3 className={spouse ? 'ft-children-heading' : undefined}>{t.treeChildren}</h3>
              {ownFamily?.childIds.length ? <div className="ft-name-list">{ownFamily.childIds.map(id => relativeRow(id, { familyId: ownFamily.id, childId: id, parentId: selected.id }))}</div> : <p>{t.treeNoChildren}</p>}
              {can.edit && <button type="button" className="ft-action ft-action-primary" disabled={saving} onClick={() => openRelation(ownFamily ? { type: 'child', familyId: ownFamily.id } : { type: 'child', personId: selected.id })}><UserPlus size={16} />{t.treeAddChild}</button>}
            </div>
            {can.edit && <p className="ft-detail-hint">{t.treeSelectedHint}</p>}
            <HistoryButton key={`history-${selected.id}`} family={family} owner={can.managePeople} target={`person:${selected.id}`} language={language} />
            {can.remove && <DeleteFamilyMember key={`delete-${selected.id}`} person={selected} language={language} disabled={saving} canDelete={canDeleteFamilyMember(tree, selected.id)} resetsRoot={selected.id === tree.rootId && tree.people.length > 1} onDelete={deletePerson} />}
          </aside>}
        </div>
      )}
      {avatarPerson && <PersonAvatarPicker person={avatarPerson} photos={photosOf(avatarPerson.id)} language={language} onSelect={saveAvatar} onClose={() => setAvatarFor(null)} />}
      {detachFamily && <DetachRelative link={detaching} family={detachFamily} labelOf={labelOf} language={language} onDetach={detach} onClose={() => setDetaching(null)} />}
      {relation && <dialog ref={dialog} className="ft-dialog" aria-labelledby="tree-dialog-title" aria-describedby="tree-dialog-description" onCancel={event => { event.preventDefault(); closeRelation(); }}>
        <div className="ft-dialog-header"><h2 id="tree-dialog-title">{relationTitle}</h2><button type="button" onClick={closeRelation} disabled={saving} aria-label={t.close}><X size={20} /></button></div>
        <p className="ft-dialog-context">{t.treeRelationFor}: <strong>{relationNames}</strong></p>
        <p id="tree-dialog-description">{t.treeSharedPeople}</p>
        <fieldset disabled={saving}>{sharing ? <div className="ft-namesake">
          <p role="status">{t.treeShareChildren.replace('{first}', () => labelOf(sharing.first)).replace('{second}', () => labelOf(sharing.second)).replace('{children}', () => sharing.children.map(labelOf).join(', '))}</p>
          <button type="button" autoFocus className="ft-action ft-action-primary" onClick={() => void commit(sharing.choice, relation, undefined, true)}><UserPlus size={16} />{t.treeShareConfirm}</button>
        </div> : namesake ? <form className="ft-namesake" onSubmit={event => {
          event.preventDefault();
          if (isPartialDate(namesake.year)) void commit({ name: namesake.name, createNew: true }, relation, namesake.year);
          else setError(t.treeErrors.invalidDate);
        }}>
          <p role="status">{t.treeNamesakeHelp.replace('{name}', namesake.name)}</p>
          <label className="ft-edit-label">{t.treeNamesakeYear}<input type="text" inputMode="numeric" maxLength={4} required autoFocus value={namesake.year} onChange={event => setNamesake({ ...namesake, year: event.target.value.trim() })} /></label>
          <button type="submit" className="ft-action ft-action-primary"><UserPlus size={16} />{t.addPerson}</button>
        </form> : <PersonPicker people={directory.people} language={language} onSelect={person => commit(person, relation)} allowNamesake autoFocus />}</fieldset>
        {error && <p role="alert" className="ft-error">{error}</p>}
        {saving && <p role="status">{t.treeSaving}</p>}
        <button type="button" className="ft-cancel" disabled={saving} onClick={closeRelation}>{t.treeCancel}</button>
      </dialog>}
      {suggestionsOpen && onSuggestion && <TreeSuggestionsDialog tree={tree} suggestions={suggestions} photos={photos} language={language} onSuggestion={onSuggestion} onClose={() => setSuggestionsOpen(false)} />}
    </section>
  </>);
};


