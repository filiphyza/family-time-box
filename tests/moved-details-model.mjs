/**
 * Archives of three photos in which people type file details while scans are joined, turned, shown, separated and deleted.
 * Every step of services/scanStorage.ts can be the last one, and another device can type before each. `rules`: utils/movedDetails.ts.
 * Returns what happened in the first archive that lost a text, or null.
 */
export const findLostText = ({ rules, hasScan, shownScanId }, { seeds, first = 1 }) => {
  for (let seed = first; seed < first + seeds; seed++) { const lost = play(rules, hasScan, shownScanId, seed); if (lost) return { seed, ...lost }; }
  return null;
};

class Stopped extends Error {}
const FIELDS = ['title', 'comment', 'back'];
/** A text on the back can have several, each typed at another scan. */
const linesOf = (value = '') => value.split('\n');
const scansOf = photo => [{ id: photo.originalRevision, picture: photo.picture }, ...photo.otherScans];

const play = (rules, hasScan, shownScanId, seed) => {
  let state = seed, texts = 0, ids = 0, wasStopped = false;
  const random = () => { state = state + 0x6D2B79F5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const pick = list => list[Math.floor(random() * list.length)];
  const photos = new Map(), log = [];
  /** Every text that somebody typed and nobody cleared or replaced, or deleted with its scan. */
  const alive = new Set();

  const type = (photo, scanId, field, clear = false) => {
    const details = { ...photo.fileDetails?.[scanId] };
    linesOf(details[field]).forEach(text => alive.delete(text));
    if (clear) delete details[field]; else alive.add(details[field] = `t${texts++}`);
    photos.set(photo.id, rules.withEntries(photo, { [scanId]: details }));
    log.push(`${clear ? 'clear' : `type ${details[field]} in`} ${photo.id}.${scanId}.${field}`);
  };
  const edit = () => { const photo = pick([...photos.values()]); type(photo, pick(scansOf(photo)).id, pick(FIELDS), random() < 0.2); };
  /** Like changeFileDetails: only the details are written. */
  const change = (names, work) => { for (const { id, fileDetails } of work(...names.map(id => photos.get(id)))) photos.set(id, { ...photos.get(id), fileDetails }); };
  const record = (id, work) => photos.set(id, { ...photos.get(id), ...work(photos.get(id)) });
  const losing = () => [...alive].find(text => ![...photos.values()].some(photo => Object.entries(photo.fileDetails ?? {}).some(([name, details]) =>
    // After an interruption a text can also wait under a name that the photo does not show, until the scan comes back.
    !rules.isBase(name) && Object.values(details).flatMap(linesOf).includes(text) && (wasStopped || hasScan(photo, name.split('~')[0])))));

  for (const id of ['a', 'b', 'c']) {
    const names = ['x', 'y'].filter(() => random() < 0.6), shown = names.length ? pick(names) : 'x';
    photos.set(id, { id, originalRevision: shown, picture: shown, otherScans: names.filter(name => name !== shown).map(name => ({ id: name, picture: name })) });
    log.push(`${id} has ${scansOf(photos.get(id)).map(scan => scan.id)}`);
    for (const scan of scansOf(photos.get(id))) if (random() < 0.7) type(photos.get(id), scan.id, pick(FIELDS));
  }

  const join = (kept, other, step) => {
    const copyOf = (photo, scan) => scansOf(photo).find(own => (own.id === scan.id || own.id.startsWith(`${scan.id}-${other.id}`)) && own.picture === scan.picture);
    const names = new Map(), added = [];
    for (const scan of scansOf(other)) {
      let name = copyOf(kept, scan)?.id;
      if (!name) {
        const taken = id => [...scansOf(kept), ...added].some(own => own.id === id);
        for (let n = 0; !name || taken(name); n++) name = n ? `${scan.id}-${other.id}${n > 1 ? `-${n}` : ''}` : scan.id;
        added.push({ id: name, picture: scan.picture });
      }
      names.set(scan.id, name);
    }
    const copy = () => change([kept.id, other.id], (to, from) => rules.copyAllDetails(to, from, names));
    step(); copy();
    step(); record(kept.id, ({ otherScans }) => ({ otherScans: [...otherScans, ...added] }));
    step(); copy();
    step(); if (!rules.isCopied(photos.get(kept.id), photos.get(other.id), names)) return;
    photos.delete(other.id);
    step(); change([kept.id], photo => [rules.withoutEntries(photo, rules.isBaseFrom(other.id))]);
  };
  const turn = (photo, step) => {
    const old = shownScanId(photo), name = `r${ids++}`;
    let copied;
    step(); change([photo.id], item => { copied = item.fileDetails?.[old]; return [rules.startRename(item, old, name)]; });
    step(); record(photo.id, () => ({ originalRevision: name, picture: name }));
    step(); change([photo.id], item => [rules.renameDetails(item, old, name, copied)]);
  };
  const separate = (photo, scan, step) => {
    const made = [...photos.values()].find(item => item !== photo && item.originalRevision === scan.id && item.picture === scan.picture && item.separateFrom?.includes(photo.id));
    const id = made?.id ?? `n${ids++}`;
    step();
    if (made) change([id, photo.id], (own, from) => rules.copyToSeparate(own, from, scan.id));
    else {
      let fileDetails;
      change([photo.id], item => { const [from, details] = rules.startSeparate(item, scan.id, id); fileDetails = details; return [from]; });
      step(); photos.set(id, { id, originalRevision: scan.id, picture: scan.picture, otherScans: [], separateFrom: [...photo.separateFrom ?? [], photo.id], fileDetails });
    }
    step(); record(photo.id, ({ otherScans }) => ({ otherScans: otherScans.filter(item => item.id !== scan.id) }));
    step(); change([photo.id, id], (from, own) => rules.moveDetails(own, from, scan.id));
  };
  const show = (photo, scan) => record(photo.id, ({ originalRevision, picture, otherScans }) => ({ originalRevision: scan.id, picture: scan.picture, otherScans: [...otherScans.filter(item => item.id !== scan.id), { id: originalRevision, picture }] }));
  const remove = (photo, scan, step) => {
    let copied;
    step(); change([photo.id], item => { copied = item.fileDetails; return [rules.keepPrint(item, scan.id)]; });
    step(); record(photo.id, ({ otherScans }) => ({ otherScans: otherScans.filter(item => item.id !== scan.id) }));
    // The text on the back is about the print, not the scan.
    for (const [name, { back: _back, ...details }] of Object.entries(photos.get(photo.id).fileDetails ?? {})) if (rules.isAbout(scan.id)(name)) Object.values(details).forEach(text => alive.delete(text));
    step(); change([photo.id], item => [rules.withoutEntries(rules.keepPrint(item, scan.id, copied), rules.isAbout(scan.id))]);
  };

  for (let round = 3 + Math.floor(random() * 8); round; round--) {
    const stopAt = random() < 0.5 ? Infinity : Math.floor(random() * 5);
    let at = 0;
    const step = () => {
      if (at++ === stopAt) { wasStopped = true; log.push(`stopped before step ${at}`); throw new Stopped(); }
      if (at > 1 && random() < 0.15) edit();
    };
    const all = [...photos.values()], photo = pick(all), scan = pick(photo.otherScans), other = pick(all.filter(item => item !== photo)), kind = random();
    try {
      if (kind < 0.25) edit();
      else if (kind < 0.55) { if (other) { log.push(`join ${other.id} into ${photo.id}`); join(photo, other, step); } }
      else if (kind < 0.72) { log.push(`turn ${photo.id}`); turn(photo, step); }
      else if (!scan) continue;
      else if (kind < 0.88) { log.push(`separate ${scan.id} from ${photo.id}`); separate(photo, scan, step); }
      else if (kind < 0.94) { log.push(`show ${scan.id} of ${photo.id}`); show(photo, scan); }
      else { log.push(`delete ${scan.id} of ${photo.id}`); remove(photo, scan, step); }
    } catch (error) { if (!(error instanceof Stopped)) throw error; }
    const text = losing();
    if (text) return { text, log, photos: [...photos.values()] };
  }
};
