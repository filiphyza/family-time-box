import { test, expect } from '@playwright/test';

// Paints pictures of random rectangles with a "face" in a known place, and the same picture as another scan would show it.
const prepare = async page => {
  await page.goto('/');
  await page.evaluate(async () => {
    const WIDTH = 640, HEIGHT = 480, FACE = { x: 420, y: 200 };
    const canvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
    const paint = seed => {
      seed = seed * 7919; // small neighbouring seeds begin with nearly the same numbers
      const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
      const picture = canvas(WIDTH, HEIGHT), context = picture.getContext('2d');
      context.fillStyle = '#666'; context.fillRect(0, 0, WIDTH, HEIGHT);
      for (let index = 0; index < 60; index++) {
        const shade = Math.round(random() * 220);
        context.fillStyle = `rgb(${shade},${shade},${shade})`;
        context.fillRect(random() * WIDTH - 40, random() * HEIGHT - 40, 20 + random() * 150, 20 + random() * 150);
      }
      context.fillStyle = '#eee'; context.beginPath(); context.arc(FACE.x, FACE.y, 26, 0, 7); context.fill();
      return picture;
    };
    const gray = (picture, gamma = 1) => {
      const scale = 384 / Math.max(picture.width, picture.height);
      const small = canvas(Math.round(picture.width * scale), Math.round(picture.height * scale)), context = small.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(picture, 0, 0, small.width, small.height);
      const { data } = context.getImageData(0, 0, small.width, small.height);
      return { width: small.width, height: small.height, data: Float32Array.from({ length: small.width * small.height }, (_, at) => 255 * (data[at * 4] / 255) ** gamma) };
    };
    /** Draws `picture` on white paper of the given size, turned clockwise, and tells where the face is then, in percent. */
    const place = (picture, { x = 0, y = 0, width = WIDTH, height = HEIGHT, turns = 0, gamma }) => {
      const sideways = turns % 2 === 1, result = canvas(sideways ? height : width, sideways ? width : height), context = result.getContext('2d');
      context.fillStyle = '#fff'; context.fillRect(0, 0, result.width, result.height);
      context.translate(result.width / 2, result.height / 2); context.rotate(turns * Math.PI / 2); context.translate(-width / 2, -height / 2);
      const { a, b, c, d, e, f } = context.getTransform(), at = { x: FACE.x + x, y: FACE.y + y };
      context.drawImage(picture, x, y);
      return { image: gray(result, gamma), face: { x: (a * at.x + c * at.y + e) / result.width * 100, y: (b * at.x + d * at.y + f) / result.height * 100 } };
    };
    const cropped = { x: -0.15 * WIDTH, y: -0.15 * HEIGHT, width: 0.85 * WIDTH, height: 0.85 * HEIGHT }; // the upper left corner is missing
    const variants = {
      cropped, framed: { x: 0.08 * WIDTH, y: 0.08 * HEIGHT, width: 1.16 * WIDTH, height: 1.16 * HEIGHT }, darker: { gamma: 1.6 },
      'turned once': { turns: 1 }, 'turned twice': { turns: 2 }, 'turned three times': { turns: 3 },
      'cropped and turned once': { ...cropped, turns: 1 }, 'cropped and turned three times': { ...cropped, turns: 3 },
    };
    window.lab = {
      picture: seed => place(paint(seed), {}),
      variants: seed => Object.entries(variants).map(([name, options]) => ({ name, ...place(paint(seed), options) })),
      ...await import('/utils/duplicateSearch.ts'), ...await import('/utils/scanPlacement.ts'),
    };
  });
};

test('the same picture is found when cropped, framed, darker or turned', async ({ page }) => {
  test.slow(); // lines up 16 pairs
  await prepare(page);
  const results = await page.evaluate(() => {
    const { picture, variants, makeCopy, createShortlist, matchScans } = window.lab;
    const shortlist = createShortlist();
    for (let seed = 1; seed <= 30; seed++) shortlist.set(`picture ${seed}`, makeCopy(picture(seed).image));
    const full = picture(7).image;
    return variants(7).map(({ name, image }) => {
      shortlist.set('variant', makeCopy(image));
      const [found] = shortlist.nearest('variant'), back = shortlist.nearest('picture 7')[0];
      shortlist.delete('variant');
      return { name, id: found?.id, back: back?.id, afterwards: shortlist.nearest('picture 7').some(({ id }) => id === 'variant'),
        turnsBack: (found?.turns + back?.turns) % 4, similarity: matchScans(image, full, found?.turns)?.similarity ?? 0, alone: matchScans(image, full)?.similarity ?? 0 };
    });
  });
  expect(results).toHaveLength(8);
  for (const { name, similarity, alone, ...found } of results) {
    expect(found, name).toEqual({ id: 'picture 7', back: 'variant', afterwards: false, turnsBack: 0 });
    expect(similarity, name).toBeGreaterThanOrEqual(0.55);
    expect(alone, name).toBeGreaterThanOrEqual(0.55); // the turn is found without the shortlist too
  }
});

test('a small copy is at most 64 pixels long, one byte a pixel', async ({ page }) => {
  await prepare(page);
  const copy = await page.evaluate(() => window.lab.makeCopy(window.lab.picture(1).image));
  expect(copy).toMatchObject({ width: 64, height: 48 });
  expect(Buffer.from(copy.data, 'base64')).toHaveLength(64 * 48);
});

test('the shortlist holds the 3 most similar, best first, and follows changes', async ({ page }) => {
  await prepare(page);
  const { best, replaced, unknown } = await page.evaluate(() => {
    const { picture, variants, makeCopy, createShortlist } = window.lab, shortlist = createShortlist();
    shortlist.set('full', makeCopy(picture(7).image));
    for (const { name, image } of variants(7).slice(0, 5)) shortlist.set(name, makeCopy(image));
    const best = shortlist.nearest('full');
    for (const { id } of best) shortlist.set(id, makeCopy(picture(8).image));
    return { best, replaced: shortlist.nearest('full').map(({ id }) => id), unknown: shortlist.nearest('nobody') };
  });
  expect(best).toHaveLength(3);
  expect(best.map(({ similarity }) => similarity)).toEqual(best.map(({ similarity }) => similarity).sort((a, b) => b - a));
  expect(replaced).toHaveLength(2);
  for (const { id } of best) expect(replaced).not.toContain(id);
  expect(unknown).toEqual([]);
});

test('different pictures are not lined up', async ({ page }) => {
  await prepare(page);
  const similarity = await page.evaluate(() => window.lab.matchScans(window.lab.picture(1).image, window.lab.picture(2).image)?.similarity ?? 0);
  expect(similarity).toBeLessThan(0.55);
});

test('a point moves to the same place on the other scan', async ({ page }) => {
  test.slow(); // lines up 16 pairs
  await prepare(page);
  const results = await page.evaluate(() => {
    const { picture, variants, matchScans, placePoint, flipMatch } = window.lab, full = picture(7);
    return variants(7).flatMap(variant => [[variant, full], [full, variant]].map(([first, second]) => {
      const match = matchScans(first.image, second.image), flipped = flipMatch(match);
      return { name: variant.name, faces: [first.face, second.face],
        placed: [placePoint(second.face, match, 'second'), placePoint(first.face, match, 'first')],
        flipped: [placePoint(second.face, flipped, 'first'), placePoint(first.face, flipped, 'second')] };
    }));
  });
  expect(results).toHaveLength(16);
  for (const { name, faces, placed, flipped } of results) {
    faces.forEach((face, index) => {
      expect(placed[index], name).not.toBeNull();
      expect(Math.hypot(placed[index].x - face.x, placed[index].y - face.y), name).toBeLessThan(1.5);
    });
    expect(flipped, name).toEqual(placed);
  }
});

test('a point outside the other scan has no place', async ({ page }) => {
  await prepare(page);
  const places = await page.evaluate(() => {
    const { picture, variants, matchScans, placePoint } = window.lab;
    const match = matchScans(picture(7).image, variants(7)[0].image);
    return [placePoint({ x: 2, y: 2 }, match, 'first'), placePoint({ x: 98, y: 2 }, match, 'first'), placePoint({ x: 98, y: 98 }, match, 'first')];
  });
  expect(places.slice(0, 2)).toEqual([null, null]);
  expect(places[2]).not.toBeNull();
});

test('a point at the edge keeps its place, one clearly outside has none', async ({ page }) => {
  await prepare(page);
  const places = await page.evaluate(() => {
    const { placePoint } = window.lab, frame = { x: 7.33, y: 11.17, width: 81.29, height: 70.13 };
    const match = { similarity: 0.9, outer: 'first', frame };
    const beyond = percent => placePoint({ x: frame.x + frame.width * (1 + percent / 100), y: frame.y - frame.height * percent / 100 }, match, 'first');
    // Lining up may find that a scan lies up to 3 percent over the edge of the other.
    const over = { similarity: 0.9, outer: 'second', frame: { x: -2, y: 0, width: 107, height: 100, turns: 1 } };
    return { edge: beyond(0), near: beyond(2), far: beyond(5), back: placePoint({ x: 0, y: 50 }, over, 'first'), farBack: placePoint({ x: 100, y: 50 }, over, 'first') };
  });
  expect(places.edge.x).toBeCloseTo(100, 6);
  expect(places.edge.x).toBeLessThanOrEqual(100);
  expect(places.edge.y).toBeCloseTo(0, 6);
  expect(places.near).toEqual({ x: 100, y: 0 });
  expect(places.far).toBeNull();
  expect(places.back).toEqual({ x: 50, y: 100 });
  expect(places.farBack).toBeNull();
});

test('a swapped match does not keep what belongs to one photo', async ({ page }) => {
  await prepare(page);
  const frame = { x: 5, y: 6, width: 80, height: 90, turns: 1 };
  const flipped = await page.evaluate(frame => window.lab.flipMatch({ similarity: 0.8, outer: 'first', frame, photoId: 'other', originalRevision: 'one' }), frame);
  expect(flipped).toEqual({ similarity: 0.8, outer: 'second', frame });
});

test('measuring again with the other scan turned never makes a match worse', async ({ page }) => {
  await prepare(page);
  const losses = await page.evaluate(async () => {
    const { picture, variants, turnGray, matchScans } = window.lab, { alignImages, resample } = await import('/utils/imageAlignment.ts');
    const small = ({ width, height, data }) => resample({ width, height, data }, Math.round(width / 6), Math.round(height / 6));
    const losses = [];
    for (const seed of [1, 6]) for (const { name, image } of variants(seed).filter(({ name }) => name.includes('turned'))) {
      const turns = name.includes('three') ? 1 : name.includes('twice') ? 2 : 3;
      for (const [first, second, by] of [[small(image), small(picture(seed).image), turns], [small(picture(seed).image), small(image), 4 - turns]]) {
        const loss = (alignImages(turnGray(first, by), second)?.similarity ?? 0) - (matchScans(first, second, by)?.similarity ?? 0);
        if (loss > 0) losses.push(`picture ${seed} ${name}: ${loss}`);
      }
    }
    return losses;
  });
  expect(losses).toEqual([]);
});

test('an even picture matches nothing', async ({ page }) => {
  await prepare(page);
  const found = await page.evaluate(() => {
    const { picture, makeCopy, createShortlist } = window.lab, shortlist = createShortlist();
    const even = shade => makeCopy({ width: 90, height: 70, data: new Float32Array(6300).fill(shade) });
    for (let seed = 1; seed <= 5; seed++) shortlist.set(`picture ${seed}`, makeCopy(picture(seed).image));
    shortlist.set('even', even(127));
    shortlist.set('also even', even(201));
    return [shortlist.nearest('even'), shortlist.nearest('picture 1').filter(({ id }) => id.includes('even'))];
  });
  expect(found).toEqual([[], []]);
});
