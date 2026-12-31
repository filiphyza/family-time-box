import type { DownloadDetails } from './downloadDetails';
import { cleanText, isClaudesMark, type Written } from './writeExif';

/** The stored picture, before its EXIF orientation is applied. */
export interface StoredPixels { width: number; height: number; orientation: number }

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#', XML = 'http://www.w3.org/XML/1998/namespace';
/** The name of the app's own properties. */
export const FTB = 'urn:family-time-box:1.0:';
const NAMESPACES = {
  dc: 'http://purl.org/dc/elements/1.1/', xmp: 'http://ns.adobe.com/xap/1.0/', photoshop: 'http://ns.adobe.com/photoshop/1.0/', exif: 'http://ns.adobe.com/exif/1.0/', tiff: 'http://ns.adobe.com/tiff/1.0/',
  Iptc4xmpCore: 'http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/', Iptc4xmpExt: 'http://iptc.org/std/Iptc4xmpExt/2008-02-29/', ftb: FTB,
  'mwg-rs': 'http://www.metadataworkinggroup.com/schemas/regions/', stDim: 'http://ns.adobe.com/xap/1.0/sType/Dimensions#', stArea: 'http://ns.adobe.com/xmp/sType/Area#',
  'mwg-kw': 'http://www.metadataworkinggroup.com/schemas/keywords/', MP: 'http://ns.microsoft.com/photo/1.2/', MicrosoftPhoto: 'http://ns.microsoft.com/photo/1.0/', lr: 'http://ns.adobe.com/lightroom/1.0/',
  digiKam: 'http://www.digikam.org/ns/1.0/', mediapro: 'http://ns.iview-multimedia.com/mediapro/1.0/', xmpNote: 'http://ns.adobe.com/xmp/note/',
};
/** Where programs keep a title, comment, keywords, place, people and faces. Old values must not contradict the app. */
const REPLACED = ['dc:title', 'dc:description', 'dc:subject', 'exif:UserComment', 'tiff:ImageDescription', 'Iptc4xmpCore:Location', 'Iptc4xmpExt:PersonInImage', 'mwg-rs:Regions', 'MP:RegionInfo',
  'lr:hierarchicalSubject', 'mwg-kw:Keywords', 'digiKam:TagsList', 'MicrosoftPhoto:LastKeywordXMP', 'MicrosoftPhoto:LastKeywordIPTC', 'mediapro:People'];
/** 'dc:title' as '{http://purl.org/dc/elements/1.1/}title': packets may use other prefixes. */
const fullName = (name: string) => { const [prefix, local] = name.split(':'); return `{${NAMESPACES[prefix as keyof typeof NAMESPACES]}}${local}`; };

interface Part { name: string; start: number; end: number; value: string }
interface Element extends Part { contentEnd: number; attributes: Part[]; children: Element[] }

const START = /<([^\s/>=<"'&]+)((?:\s+[^\s=<>"'/&]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y, END = /<\/([^\s/>=<"'&]+)\s*>/y;
const FORBIDDEN = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const NAME = /^(?:[\p{L}_][\p{L}\p{N}_.·-]*:)?[\p{L}_][\p{L}\p{N}_.·-]*$/u;
const isText = (text: string) => !text.includes(']]>') && [...text.matchAll(/&(?:amp;|lt;|gt;|quot;|apos;|#(\d{1,7});|#x([\da-fA-F]{1,6});)?/g)].every(([whole, decimal, hex]) => {
  const code = decimal ? Number(decimal) : hex ? parseInt(hex, 16) : undefined;
  return whole !== '&' && (code === undefined || code <= 0x10ffff && !FORBIDDEN.test(String.fromCodePoint(code)));
});

/** The root element with the places of all parts, or null when anything is wrong: a program would refuse the packet. */
const parse = (xml: string): Element | null => {
  if (FORBIDDEN.test(xml)) return null;
  const open: { element: Element; tag: string; prefixes: Map<string, string> }[] = [];
  let root: Element | null = null;
  for (let at = 0; at < xml.length;) {
    const parent = open.at(-1), next = xml.indexOf('<', at), text = xml.slice(at, next < 0 ? undefined : next);
    if (parent ? !isText(text) : text.trim()) return null;
    if (next < 0) break;
    at = next;
    const special = [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<?', '?>']].find(([start]) => xml.startsWith(start, at));
    if (special) {
      const [start, stop] = special, end = xml.indexOf(stop, at + start.length);
      if (end < 0 || start === '<!--' && /--|-$/.test(xml.slice(at + 4, end)) || start === '<![CDATA[' && !parent) return null;
      at = end + stop.length;
      continue;
    }
    END.lastIndex = START.lastIndex = at;
    const closing = END.exec(xml);
    if (closing) {
      if (parent?.tag !== closing[1]) return null;
      parent.element.contentEnd = at;
      parent.element.end = at += closing[0].length;
      parent.element.value = xml.slice(parent.element.start, at);
      open.pop();
      continue;
    }
    const found = START.exec(xml);
    if (!found || !parent && root) return null;
    const [whole, tag, list, empty] = found, prefixes = new Map(parent?.prefixes ?? [['xml', XML]]), attributes: Part[] = [];
    const raw = [...list.matchAll(/([^\s=]+)\s*=\s*("[^"]*"|'[^']*')/g)];
    for (const [, name, value] of raw) if (name === 'xmlns' || name.startsWith('xmlns:')) prefixes.set(name.slice(6), value.slice(1, -1));
    const resolved = (name: string, isAttribute = false) => {
      const colon = name.indexOf(':'), prefix = name.slice(0, Math.max(0, colon));
      if (!NAME.test(name) || prefix && prefix !== 'xmlns' && !prefixes.get(prefix)) return undefined;
      return prefix === 'xmlns' || name === 'xmlns' ? name : `{${isAttribute && !prefix ? '' : prefixes.get(prefix) ?? ''}}${name.slice(colon + 1)}`;
    };
    for (const attribute of raw) {
      const name = resolved(attribute[1], true), start = at + 1 + tag.length + attribute.index;
      if (!name || !isText(attribute[2]) || attributes.some(other => other.name === name)) return null;
      attributes.push({ name, start, end: start + attribute[0].length, value: attribute[2] });
    }
    const name = resolved(tag);
    if (!name || name === tag) return null;
    const element: Element = { name, start: at, end: at + whole.length, contentEnd: -1, value: whole, attributes, children: [] };
    if (parent) parent.element.children.push(element); else root = element;
    at = element.end;
    if (!empty) open.push({ element, tag, prefixes });
  }
  return open.length ? null : root;
};

const escaped = (text: string) => cleanText(text).replace(/[&<>"\r]/g, letter => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[letter] ?? '&#xD;');
const property = (name: string, text = '') => cleanText(text) ? `<${name}>${escaped(text)}</${name}>` : '';
const list = (name: string, kind: 'Bag' | 'Seq', texts: string[] = []) => {
  const items = texts.map(escaped).filter(Boolean);
  return items.length ? `<${name}><rdf:${kind}>${items.map(item => `<rdf:li>${item}</rdf:li>`).join('')}</rdf:${kind}></${name}>` : '';
};
const inLanguages = (name: string, text = '') => cleanText(text) ? `<${name}><rdf:Alt><rdf:li xml:lang="x-default">${escaped(text)}</rdf:li></rdf:Alt></${name}>` : '';

/** From the picture as it is seen to the stored one, by EXIF orientation. */
const STORED: Record<number, (x: number, y: number) => [number, number]> = {
  2: (x, y) => [1 - x, y], 3: (x, y) => [1 - x, 1 - y], 4: (x, y) => [x, 1 - y], 5: (x, y) => [y, x], 6: (x, y) => [y, 1 - x], 7: (x, y) => [1 - y, 1 - x], 8: (x, y) => [1 - y, x],
};
const NOT_DETECTED = 0.08; // of the shorter side: the size of a face that only has a middle
const faceAreas = (faces: DownloadDetails['faces'], { width, height, orientation }: StoredPixels) => {
  const areas = faces.filter(({ name }) => cleanText(name)).map(face => {
    const [x, y] = STORED[orientation]?.(face.x, face.y) ?? [face.x, face.y], turned = orientation > 4 && orientation < 9, side = NOT_DETECTED * Math.min(width, height);
    const [w, h] = face.width && face.height ? turned ? [face.height, face.width] : [face.width, face.height] : [side / width, side / height];
    // What lies over the edge is cut.
    const span = (middle: number, size: number) => { const from = Math.max(0, middle - size / 2), to = Math.min(1, middle + size / 2); return [(from + to) / 2, to - from].map(value => String(Number(value.toFixed(6)))); };
    const [[left, across], [top, down]] = [span(x, w), span(y, h)];
    return `<rdf:li rdf:parseType="Resource"><mwg-rs:Area stArea:x="${left}" stArea:y="${top}" stArea:w="${across}" stArea:h="${down}" stArea:unit="normalized"/>${property('mwg-rs:Name', face.name)}<mwg-rs:Type>Face</mwg-rs:Type></rdf:li>`;
  });
  return areas.length ? `<mwg-rs:Regions rdf:parseType="Resource"><mwg-rs:AppliedToDimensions stDim:w="${width}" stDim:h="${height}" stDim:unit="pixel"/><mwg-rs:RegionList><rdf:Bag>${areas.join('')}</rdf:Bag></mwg-rs:RegionList></mwg-rs:Regions>` : '';
};

const FRESH = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="${RDF}"></rdf:RDF></x:xmpmeta>`;

/** The parts of a packet, or undefined when it is damaged or has no place for properties. */
const read = (xml: string) => {
  const root = parse(xml), isRdf = ({ name }: Element) => name === `{${RDF}}RDF`, rdf = root && (isRdf(root) ? root : root.children.find(isRdf));
  return root && rdf && rdf.contentEnd >= 0 ? { xml, root, rdf } : undefined;
};
type Packet = NonNullable<ReturnType<typeof read>>;

/** The day, with a time when the camera's is known, or as much of the date as the app has. */
const createdAt = ({ taken, date }: DownloadDetails) => {
  const [day, time] = taken?.split(' ') ?? [], whole = day?.replace(/:/g, '-');
  return whole && time !== '00:00:00' ? `${whole}T${time}` : date ?? whole;
};
const textOf = (part: Part) => part.value.replace(/<[^>]*>/g, '').replace(/^["']/, '').trim();
const isProperty = ({ name }: Part) => !/^xmlns(:|$)/.test(name) && !name.startsWith(`{${RDF}}`) && !name.startsWith(`{${XML}}`) && name !== '{}about';
const descriptionsOf = ({ rdf }: Packet) => rdf.children.filter(({ name }) => name === `{${RDF}}Description`);

const partsThat = (packet: Packet, goes: (part: Part) => boolean) => descriptionsOf(packet).flatMap((description): Part[] => {
  const parts = [...description.attributes.filter(isProperty), ...description.children], old = parts.filter(goes);
  return old.length === parts.length ? [description] : old;
});

/** The properties that are replaced or contradict the app; a whole description when nothing else is in it. */
const oldParts = (packet: Packet, details: Written, alsoGoes: (part: Part) => boolean) => {
  const replaced = new Set(REPLACED.map(fullName)), created = createdAt(details), programs = ['xmp:CreatorTool', 'tiff:Software'].map(fullName), cameraDate = fullName('exif:DateTimeOriginal');
  const goes = (part: Part) => replaced.has(part.name) || alsoGoes(part)
    || !details.keepsMark && programs.includes(part.name) && isClaudesMark(textOf(part))
    || part.name === cameraDate && Boolean(created) && !textOf(part).startsWith(created!.slice(0, 10));
  return partsThat(packet, goes);
};

/** A part that goes, or what stands in its place `now`. */
interface Change { start: number; end: number; now?: string }
/** The root element with these changes, in the order of their places, and with `added` at the end of its properties. */
const withChanges = ({ xml, root, rdf }: Packet, changes: Change[], added = '') => {
  let written = '', at = root.start;
  for (const { start, end, now } of changes) { const before = xml.slice(at, start); written += now === undefined ? before.trimEnd() : before + now; at = end; }
  return written + xml.slice(at, rdf.contentEnd).trimEnd() + added + xml.slice(rdf.contentEnd, root.end);
};
const wrapped = (root: string) => `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>${root}<?xpacket end="w"?>`;
/** The packet without these parts, and with `added` at the end of its properties. */
const rewritten = (packet: Packet, removed: Part[], added = '') => wrapped(withChanges(packet, removed, added));

const propertiesOf = (details: DownloadDetails, pixels?: StoredPixels) => [
  inLanguages('dc:title', details.title),
  inLanguages('dc:description', details.comment),
  list('dc:subject', 'Bag', details.keywords),
  list('dc:creator', 'Seq', details.author?.split(';')),
  property('photoshop:DateCreated', createdAt(details)),
  list('Iptc4xmpExt:PersonInImage', 'Bag', details.people),
  property('Iptc4xmpCore:Location', details.place),
  pixels ? faceAreas(details.faces, pixels) : '',
  details.enhanced ? property('Iptc4xmpExt:DigitalSourceType', 'http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia') : '',
  property('ftb:ImportedTitle', details.imported?.title),
  property('ftb:ImportedComment', details.imported?.comment),
  list('ftb:ImportedKeywords', 'Bag', details.imported?.keywords),
].join('');

/**
 * The packet with these details in a description of its own; everything the app does not manage stays as it is written.
 * A damaged packet is replaced. The areas of faces need the size of the picture.
 */
export const mergeXmp = (packet: string | null, details: Written, pixels?: StoredPixels): string => {
  const old = (packet && read(packet)) || read(FRESH)!;
  const replaced = new Set([
    ...cleanText(details.author) ? ['dc:creator', 'tiff:Artist'] : [],
    ...createdAt(details) ? ['photoshop:DateCreated'] : [],
    ...details.enhanced ? ['Iptc4xmpExt:DigitalSourceType'] : [],
    ...details.imported ? ['ftb:ImportedTitle', 'ftb:ImportedComment', 'ftb:ImportedKeywords'] : [],
  ].map(fullName));
  const removed = oldParts(old, details, ({ name }) => replaced.has(name)), properties = propertiesOf(details, pixels);
  if (!properties) return rewritten(old, removed);

  const isAbout = ({ name }: Part) => name === `{${RDF}}about` || name === '{}about';
  const about = descriptionsOf(old).flatMap(({ attributes }) => attributes).find(isAbout)?.value ?? '""';
  const used = Object.entries(NAMESPACES).filter(([prefix]) => properties.includes(`${prefix}:`)), names = used.map(([prefix, name]) => ` xmlns:${prefix}="${name}"`).join('');
  return rewritten(old, removed, `<rdf:Description xmlns:rdf="${RDF}" rdf:about=${about}${names}>${properties}</rdf:Description>`);
};

/** For a packet that gets no new texts: only what contradicts the details goes. null: it is damaged, or nothing is left. */
export const withoutOldXmp = (packet: string, details: Written): string | null => {
  const old = read(packet);
  if (!old) return null;
  const created = createdAt(details), letters = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, ''), author = letters(escaped(details.author ?? ''));
  const removed = oldParts(old, details, part => part.name === fullName('photoshop:DateCreated') && Boolean(created) && !textOf(part).startsWith(created!.slice(0, 10))
    || [fullName('dc:creator'), fullName('tiff:Artist')].includes(part.name) && Boolean(author) && letters(textOf(part)) !== author);
  return old.rdf.children.every(child => removed.includes(child)) ? null : rewritten(old, removed);
};

/** How the names begin of what belongs to the pixels of the old picture: previews, areas, its colours, and further pictures in the file, which a turned one does not have. */
const OF_OLD_PIXELS = [
  ...['xmp:Thumbnails', 'mwg-rs:Regions', 'MP:RegionInfo', 'Iptc4xmpExt:ImageRegion', 'exif:SubjectArea', 'exif:SubjectLocation', 'photoshop:ICCProfile', 'xmpNote:HasExtendedXMP'].map(fullName),
  '{http://ns.acdsee.com/regions/}', '{http://ns.adobe.com/hdr-gain-map/', ...['container/', 'depthmap/', 'image/', 'panorama/', 'camera/}MotionPhoto', 'camera/}MicroVideo'].map(name => `{http://ns.google.com/photos/1.0/${name}`),
];

/**
 * The packet for the same picture turned upright, as `turnedExif`, in at most `limit` bytes: new values stand where the old ones did. When
 * they do not fit, the outdated ones only go, which never makes it longer. null: it is damaged, or nothing is left.
 */
export const turnedXmp = (packet: string, { width, height }: { width: number; height: number }, sideways: boolean, limit: number): string | null => {
  const old = read(packet);
  if (!old) return null;
  const parts = descriptionsOf(old).flatMap(({ attributes, children }) => [...attributes, ...children]);
  const numberOf = (name: string) => { const part = parts.find(part => part.name === fullName(name)); return part && /\d+(?:\/\d+)?/.exec(textOf(part))?.[0]; };
  const x = numberOf('tiff:XResolution'), y = numberOf('tiff:YResolution');
  const now = new Map(Object.entries({
    'tiff:Orientation': '1', 'tiff:ImageWidth': `${width}`, 'tiff:ImageLength': `${height}`, 'exif:PixelXDimension': `${width}`, 'exif:PixelYDimension': `${height}`, 'exif:ColorSpace': '1',
    ...sideways && x && y ? { 'tiff:XResolution': y, 'tiff:YResolution': x } : {},
  }).map(([name, value]) => [fullName(name), value]));
  const removed = partsThat(old, ({ name }) => OF_OLD_PIXELS.some(start => name.startsWith(start)));
  if (old.rdf.children.every(child => removed.includes(child))) return null;
  const outdated = parts.filter(({ name }) => now.has(name));
  const replaced = outdated.map((part): Change => {
    const value = now.get(part.name)!, { start, end } = part, whole = old.xml.slice(start, end);
    if (!('contentEnd' in part)) return { start, end, now: `${whole.slice(0, -part.value.length)}"${value}"` };
    START.lastIndex = start;
    const [tag] = START.exec(old.xml)!, { contentEnd } = part as Element;
    return contentEnd < 0 ? { start, end } : { start, end, now: `${tag}${value}${old.xml.slice(contentEnd, end)}` };
  });
  const changed = (changes: Change[]) => withChanges(old, [...removed, ...changes].sort((a, b) => a.start - b.start)), turned = changed(replaced);
  return [wrapped(turned), turned, changed(outdated.map(({ start, end }) => ({ start, end })))].find(text => new TextEncoder().encode(text).length <= limit) ?? null;
};
