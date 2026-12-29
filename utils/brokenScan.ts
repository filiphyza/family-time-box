/** How much of the picture the band has to take, from the edge inwards. */
export const BROKEN_BAND = 0.05;
/** JPEG adds slight noise to a black band. */
export const JPEG_BLACK = 6;

/**
 * Whether a scan breaks off: a band across the whole of an edge has nothing in it.
 * `tolerance` 0: any one colour. Above 0 (JPEG): only black, up to that value.
 */
export const isBrokenOff = ({ width, height, rgba }: { width: number; height: number; rgba: ArrayLike<number> }, tolerance = 0): boolean => {
  /** `start`: the pixel in the corner; `along`: to the next pixel on the edge; `inwards`: to the next line. */
  const emptyBand = (start: number, along: number, length: number, inwards: number, depth: number) => {
    for (let line = 0; line / depth < BROKEN_BAND; line++) {
      for (let index = 0; index < length; index++) {
        const at = (start + line * inwards + index * along) * 4;
        for (let channel = 0; channel < 3; channel++) {
          if (tolerance ? rgba[at + channel] > tolerance : rgba[at + channel] !== rgba[start * 4 + channel]) return false;
        }
        if (!tolerance && rgba[at + 3] !== rgba[start * 4 + 3]) return false;
      }
    }
    return true;
  };
  return emptyBand((height - 1) * width, 1, width, -width, height) || emptyBand(0, 1, width, width, height)
    || emptyBand(0, width, height, 1, width) || emptyBand(width - 1, width, height, -1, width);
};
