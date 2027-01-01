/** A small colour profile as scanners write it: the primaries of sRGB with its own brightness curve. */
export const iccProfile = (curve: Buffer, space: 'RGB ' | 'GRAY' | 'CMYK' = 'RGB ') => {
  const xyz = (...values: number[]) => { const tag = Buffer.alloc(20); tag.write('XYZ '); values.forEach((value, i) => tag.writeInt32BE(Math.round(value * 65536), 8 + 4 * i)); return tag; };
  const tags: [string, Buffer][] = space === 'GRAY' ? [['kTRC', curve]] : [
    ['rXYZ', xyz(0.43607, 0.22249, 0.01392)], ['gXYZ', xyz(0.38515, 0.71687, 0.09708)], ['bXYZ', xyz(0.14307, 0.06061, 0.7141)],
    ['rTRC', curve], ['gTRC', curve], ['bTRC', curve],
  ];
  const table = Buffer.alloc(4 + 12 * tags.length);
  table.writeUInt32BE(tags.length, 0);
  let at = 128 + table.length;
  tags.forEach(([name, data], i) => { table.write(name, 4 + 12 * i); table.writeUInt32BE(at, 8 + 12 * i); table.writeUInt32BE(data.length, 12 + 12 * i); at += data.length; });
  const header = Buffer.alloc(128);
  header.writeUInt32BE(at, 0); header.write(`mntr${space}XYZ `, 12); header.write('acsp', 36);
  return Buffer.concat([header, table, ...tags.map(([, data]) => data)]);
};

/** `curv`: none = linear, one = gamma, more = a table of 0…1. */
export const curv = (...values: number[]) => {
  const tag = Buffer.alloc(12 + 2 * values.length);
  tag.write('curv'); tag.writeUInt32BE(values.length, 8);
  values.forEach((value, i) => tag.writeUInt16BE(Math.round(value * (values.length === 1 ? 256 : 65535)), 12 + 2 * i));
  return tag;
};

/** `para`, type 3: the curve of sRGB itself. */
export const srgbCurve = () => {
  const tag = Buffer.alloc(32);
  tag.write('para'); tag.writeUInt16BE(3, 8);
  [2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045].forEach((value, i) => tag.writeInt32BE(Math.round(value * 65536), 12 + 4 * i));
  return tag;
};
