/** Reads XMP without an XML parser, which Node does not have. Takes one pass, however damaged the packet is. */

// Programs may choose other prefixes; the names in the result always have these.
const PREFIXES = new Map([
  ['http://www.w3.org/1999/02/22-rdf-syntax-ns#', 'rdf'],
  ['http://purl.org/dc/elements/1.1/', 'dc'],
  ['http://ns.adobe.com/xap/1.0/', 'xmp'],
  ['http://ns.adobe.com/photoshop/1.0/', 'photoshop'],
  ['http://ns.adobe.com/exif/1.0/', 'exif'],
  ['http://ns.adobe.com/tiff/1.0/', 'tiff'],
]);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decoded = (text: string) => text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (_, decimal, hex, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = decimal ? Number(decimal) : parseInt(hex, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : '';
});

/** The end of a tag; a '>' inside a quoted value does not count. */
const tagEnd = (xml: string, start: number) => {
  let quote = '';
  for (let at = start; at < xml.length; at++) {
    const letter = xml[at];
    if (quote) { if (letter === quote) quote = ''; }
    else if (letter === '"' || letter === "'") quote = letter;
    else if (letter === '>') return at;
  }
  return -1;
};

const attributesOf = (tag: string) => {
  const attributes: Array<[string, string]> = [];
  for (let at = 0; ;) {
    const equals = tag.indexOf('=', at);
    if (equals < 0) return attributes;
    const name = tag.slice(at, equals).trim().split(/\s+/).pop()!;
    let start = equals + 1;
    while (/\s/.test(tag.charAt(start))) start++;
    const quote = tag.charAt(start), end = quote === '"' || quote === "'" ? tag.indexOf(quote, start + 1) : -1;
    if (end < 0) return attributes;
    attributes.push([name, decoded(tag.slice(start + 1, end))]);
    at = end + 1;
  }
};

/**
 * The simple properties and lists of a packet: 'dc:subject' → its values. Of a text in several languages
 * only the default one is given. Structures, such as face areas, are left out.
 */
export const readXmp = (packet: string): Map<string, string[]> => {
  const found = new Map<string, string[]>(), prefixes = new Map<string, string>(), path: string[] = [];
  const canonical = (name: string) => {
    const colon = name.indexOf(':'), prefix = colon < 0 ? undefined : prefixes.get(name.slice(0, colon));
    return prefix ? prefix + name.slice(colon) : name;
  };
  const add = (name: string, values: string[]) => {
    const texts = values.map(value => value.trim()).filter(Boolean);
    if (texts.length && !found.has(name)) found.set(name, texts);
  };
  let owner = -1; // where in the path the description with the properties is
  let text = '', item = '', isDefault = false, items: string[] = [], preferred: string | undefined;
  const isItem = () => owner >= 0 && path.length === owner + 4 && path[owner + 3] === 'rdf:li';
  const addText = (value: string) => {
    if (owner >= 0 && path.length === owner + 2) text += value;
    else if (isItem()) item += value;
  };
  const close = () => {
    if (isItem()) {
      items.push(item);
      if (isDefault && item.trim()) preferred ??= item;
    } else if (owner >= 0 && path.length === owner + 3 && path[owner + 2] === 'rdf:Alt') {
      const best = preferred ?? items.find(value => value.trim());
      items = best === undefined ? [] : [best];
    } else if (owner >= 0 && path.length === owner + 2) add(path[owner + 1], items.length ? items : [text]);
    else if (path.length === owner + 1) owner = -1;
    path.pop();
  };

  for (let at = 0; at < packet.length;) {
    const open = packet.indexOf('<', at);
    if (open < 0) break;
    if (open > at) addText(decoded(packet.slice(at, open)));
    const special = [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<?', '?>']].find(([start]) => packet.startsWith(start, open));
    if (special) {
      const [start, stop] = special, end = packet.indexOf(stop, open + start.length);
      if (end < 0) break;
      if (start === '<![CDATA[') addText(packet.slice(open + start.length, end));
      at = end + stop.length;
      continue;
    }
    const end = tagEnd(packet, open + 1);
    if (end < 0) break;
    at = end + 1;
    if (packet[open + 1] === '/') { close(); continue; }
    if (packet[open + 1] === '!') continue;
    const empty = packet[end - 1] === '/', tag = packet.slice(open + 1, empty ? end - 1 : end), attributes = attributesOf(tag);
    for (const [name, value] of attributes) if (name.startsWith('xmlns:')) prefixes.set(name.slice(6), PREFIXES.get(value) ?? name.slice(6));
    path.push(canonical(tag.split(/\s/, 1)[0]));
    if (owner < 0 && path.at(-1) === 'rdf:Description' && path.at(-2) === 'rdf:RDF') {
      owner = path.length - 1;
      for (const [name, value] of attributes) if (!/^(xmlns|xml|rdf)(:|$)/.test(canonical(name))) add(canonical(name), [value]);
    } else if (owner >= 0 && path.length === owner + 2) { text = ''; items = []; preferred = undefined; }
    else if (isItem()) { item = ''; isDefault = attributes.some(([name, value]) => name === 'xml:lang' && value.toLowerCase() === 'x-default'); }
    if (empty) close();
  }
  return found;
};
