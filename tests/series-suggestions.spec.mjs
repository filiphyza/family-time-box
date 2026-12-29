import { test, expect } from '@playwright/test';

// The rules behind the series suggestions, without the screens (review-series.spec.mjs has those).
test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const rules = await import('/utils/seriesSuggestions.ts');
    const { createSimilarityIndex } = await import('/services/sceneEmbedding.ts');
    /** `look`: the first numbers of the fingerprint; the similarity of two photos is the cosine of these. */
    const photo = (id, look, more = {}) => {
      const made = { id, originalUrl: `blob:${id}`, fileName: `${id}.jpg`, description: id, dateOfPhoto: '', people: [], tags: [], faceTags: [], uploadDate: 1, isRestoring: false, ...more };
      return look ? { ...made, similarityIndex: createSimilarityIndex(made, { embedding: [...look, ...Array(1024 - look.length).fill(0)], gray: Array.from({ length: 256 }, (_, i) => i % 2 ? 1 : -1), mean: 128, deviation: 50, saturation: 0.1, aspect: 1.5 }) } : made;
    };
    const find = async photos => {
      const finder = new rules.SeriesFinder();
      await finder.update(photos, () => Promise.resolve(), () => false);
      return finder;
    };
    const brief = list => list.map(item => item.kind === 'join' ? ['join', item.series.id, item.similar.map(({ id }) => id)]
      : item.kind === 'value' ? [item.field, item.value, item.known, item.photos.map(({ id }) => id)] : ['new', item.photos.map(({ id }) => id)]);
    Object.assign(window, { rules, photo, find, brief });
  });
});
const run = (page, work) => page.evaluate(work);

test('a photo is offered the series it looks like, with the most similar photos first', async ({ page }) => {
  expect(await run(page, async () => {
    const trip = { series: { id: 'trip', name: 'Trip' } }, party = { series: { id: 'party', name: 'Party' } };
    const photos = [photo('t1', [1, 0.6], trip), photo('t2', [1, 0.1], trip), photo('t3', [1, 0.3], trip), photo('t4', [1, 1], trip), photo('p1', [0, 0, 1], party), photo('p2', [0, 0, 1, 0.1], party),
      photo('like', [1]), photo('other', [0, 0, 0, 0, 1]), photo('unread', null)];
    const finder = await find(photos);
    return photos.map(item => [item.id, brief(finder.suggest(item))]).filter(([, list]) => list.length);
  })).toEqual([['like', [['join', 'trip', ['t2', 't3', 't1']]]]]);
});

test('dates rule a series out, or count when both are exact; years that only touch do not fit', async ({ page }) => {
  const [none, sameYear, touching, nextYear, month, day, ai] = await run(page, () => {
    const fit = (date, other) => rules.seriesFit(rules.seriesClues({ ...photo('a', null), ...date }), [rules.seriesClues({ ...photo('b', null), dateOfPhoto: other })], [0.5]);
    return [fit({ dateOfPhoto: '' }, '1997-12-24'), fit({ dateOfPhoto: '1997' }, '1997-12-24'), fit({ dateOfPhoto: '1998' }, '1997-12-31'), fit({ dateOfPhoto: '1999' }, '1997'), fit({ dateOfPhoto: '1997-12' }, '1997-12-24'), fit({ dateOfPhoto: '1997-12-24' }, '1997-12-24'),
      fit({ dateOfPhoto: '1999', aiMetadata: { dateOfPhoto: { value: '1999', sourcePhotoIds: [] } } }, '1997')];
  });
  expect(sameYear).toBe(none);
  expect(touching - none).toBeCloseTo(-6.01); expect(nextYear - none).toBeCloseTo(-6.01);
  expect(month - none).toBeCloseTo(2.1); expect(day - none).toBeCloseTo(3.15);
  expect(ai).toBe(none); // a guess nobody confirmed says nothing
});

test('place and people of the series count by how many of its photos have them', async ({ page }) => {
  const [none, half, other, people, guessed] = await run(page, () => {
    const members = [{ location: ' Senica ', people: ['Anna', 'Peter'] }, { people: ['Anna'] }].map(more => rules.seriesClues({ ...photo('m', null), ...more }));
    const fit = more => rules.seriesFit(rules.seriesClues({ ...photo('a', null), ...more }), members, [0.5, 0.4]);
    return [fit({}), fit({ location: 'senica' }), fit({ location: 'Myjava' }), fit({ people: ['Anna', 'Peter'] }), fit({ people: ['Anna'], faceTags: [{ id: 't', name: 'Anna', x: 1, y: 1, aiSuggested: true }] })];
  });
  expect(half - none).toBeCloseTo(2.2); expect(other - none).toBeCloseTo(-1.58); expect(people - none).toBeCloseTo(2.5 * 0.75);
  expect(guessed).toBe(none);
});

test('a declined series is not offered again, another one only if it is likely by itself', async ({ page }) => {
  expect(await run(page, async () => {
    const make = more => [photo('a1', [1], { series: { id: 'a', name: 'A' } }), photo('a2', [1, 0.1], { series: { id: 'a', name: 'A' } }), photo('b1', [1, 0.4], { series: { id: 'b', name: 'B' } }), photo('b2', [1, 0.5], { series: { id: 'b', name: 'B' } }), photo('c1', [0, 1], { series: { id: 'c', name: 'C' } }), photo('x', [1], more)];
    const offered = async more => { const photos = make(more); return brief((await find(photos)).suggest(photos.at(-1))); };
    const photos = make({}), finder = await find(photos), x = photos.at(-1);
    return [await offered({}), await offered({ notInSeries: ['a'] }), await offered({ notInSeries: ['a', 'b'] }), brief(finder.suggest(rules.notInSeries(x, 'a'))), brief(finder.suggest({ ...x, series: { id: 'b', name: 'B' } }))];
  })).toEqual([[['join', 'a', ['a1', 'a2']]], [['join', 'b', ['b1', 'b2']]], [], [], []]);
});

test('taking a photo out of a series by hand declines it, putting it back takes that back', async ({ page }) => {
  expect(await run(page, async () => {
    const { putInSeries } = await import('/utils/photoSeries.ts');
    const out = putInSeries({ ...photo('a', null), series: { id: 's', name: 'S' } }, null), back = putInSeries(out, { id: 's', name: 'S' });
    return [out.series ?? null, out.notInSeries, back.series, back.notInSeries];
  })).toEqual([null, ['s'], { id: 's', name: 'S' }, []]);
});

test('a series shares a place that two photos have for certain and none contradicts', async ({ page }) => {
  expect(await run(page, () => {
    const agreed = list => rules.agreedValue(list.map((more, index) => ({ ...photo(`p${index}`, null), ...more })), 'location') ?? null;
    const at = (location, more = {}) => ({ location, ...more }), guess = location => at(location, { aiMetadata: { location: { value: location, sourcePhotoIds: [] } } });
    return [agreed([at('Senica'), at(' senica'), {}]), agreed([at('Senica'), {}]), agreed([at('Senica'), at('Senica'), at('Myjava')]),
      agreed([at('Senica'), at('Senica', { unconfirmed: { location: true } })]), agreed([at('Senica'), at('Senica'), at('Myjava', { unconfirmed: { location: true } })]),
      agreed([at('Senica'), at('Senica'), guess('Myjava')]), agreed([guess('Senica'), guess('Senica')])];
  })).toEqual([{ value: 'Senica', known: 2 }, null, null, null, null, { value: 'Senica', known: 2 }, null]);
});

test('a series shares its most precise date only when two photos have exactly that', async ({ page }) => {
  expect(await run(page, () => {
    const agreed = (...dates) => rules.agreedValue(dates.map((dateOfPhoto, index) => ({ ...photo(`p${index}`, null), dateOfPhoto })), 'dateOfPhoto')?.value ?? null;
    return [agreed('1989-03-11', '1989-03-11', '1989', '1989-03', ''), agreed('1989-03-11', '1989', '1989'), agreed('1989-03-11', '1989-03-11', '1990'), agreed('1989-03-11', '1989-03-12', '1989'), agreed('1989', '1989', '')];
  })).toEqual(['1989-03-11', null, null, null, '1989']);
  expect(await run(page, () => {
    const lacks = more => rules.lacksValue({ ...photo('a', null), ...more }, 'dateOfPhoto', '1989-03-11');
    return [lacks({}), lacks({ dateOfPhoto: '1989' }), lacks({ dateOfPhoto: '1989', unconfirmed: { date: true } }), lacks({ dateOfPhoto: '1989-03-11' }), lacks({ dateOfPhoto: '1990' }), lacks({ dateOfPhoto: '1989', aiMetadata: { dateOfPhoto: { value: '1989', sourcePhotoIds: [] } } }), lacks({ notFromSeries: { date: '1989-03-11' } }), lacks({ notFromSeries: { date: '1989-03-12' } })];
  })).toEqual([true, true, true, false, false, false, false, true]);
});

test('everyone who lacks the value gets it offered, themselves first, and an answer looks at the stored photo again', async ({ page }) => {
  expect(await run(page, async () => {
    const series = { id: 's', name: 'S' }, make = (id, more) => photo(id, null, { series, ...more });
    const photos = [make('a', { location: 'Senica' }), make('b', { location: 'Senica' }), make('c'), make('d'), make('e', { notFromSeries: { location: 'Senica' } })];
    const finder = await find(photos), [item] = finder.suggest(photos[3]);
    const taken = rules.takeSeriesValue(photos[3], item), meanwhile = { ...photos[3], location: 'Myjava' }, left = { ...photos[3], series: undefined };
    return [brief([item]), taken.location, brief(finder.suggest(taken)), rules.takeSeriesValue(meanwhile, item) === meanwhile, rules.takeSeriesValue(left, item) === left, rules.declineSeriesValue(photos[2], item).notFromSeries, brief(finder.suggest(photos[4]))];
  })).toEqual([[['location', 'Senica', 2, ['d', 'c']]], 'Senica', [], true, true, { location: 'Senica' }, []]);
});

test('a declined place stays declined in another spelling', async ({ page }) => {
  expect(await run(page, () => {
    const one = { ...photo('a', null), notFromSeries: { location: 'Senica' } }, item = { kind: 'value', field: 'location', value: 'senica', series: { id: 's' }, photos: [], known: 2 };
    return [rules.lacksValue(one, 'location', 'senica'), rules.lacksValue(one, 'location', 'Myjava'), rules.declineSeriesValue(one, item) === one];
  })).toEqual([false, true, true]);
});

test('a large archive without any series is worked out in short slices', async ({ page }) => {
  const { longest, groups } = await run(page, async () => {
    const looks = Array.from({ length: 30 }, (_, group) => Array.from({ length: 30 }, (_, index) => index === group ? 1 : 0));
    const photos = Array.from({ length: 1800 }, (_, index) => photo(`p${index}`, [...looks[index % 30], (index % 7) / 20], { dateOfPhoto: `${1950 + index % 4}` }));
    const finder = new rules.SeriesFinder();
    let last = performance.now(), longest = 0;
    await finder.update(photos, async () => { longest = Math.max(longest, performance.now() - last); await new Promise(done => setTimeout(done, 0)); last = performance.now(); }, () => false);
    longest = Math.max(longest, performance.now() - last);
    return { longest, groups: new Set(photos.map(item => finder.suggest(item)[0]?.photos.map(({ id }) => id).sort().join())).size };
  });
  console.log({ longest });
  expect(groups).toBe(60); // 30 looks, and each has photos of two years, which cannot be one series
  expect(longest).toBeLessThan(150);
});

test('photos that belong together and have no series can become one', async ({ page }) => {
  expect(await run(page, async () => {
    const groups = async photos => { const finder = await find(photos); return photos.map(item => [item.id, ...brief(finder.suggest(item))]).filter(item => item.length > 1).map(([id, [, ids]]) => [id, ids.join(' ')]); };
    const three = more => [photo('a', [1], more?.[0]), photo('b', [1, 0.2], more?.[1]), photo('c', [1, 0.4], more?.[2])];
    return [await groups(three()), await groups(three().slice(0, 2)), await groups(three([{ dateOfPhoto: '1980' }, {}, { dateOfPhoto: '1985' }])),
      // Declined pairs do not come back through a third photo.
      await groups([...three([{ notWith: ['b', 'c'] }, { notWith: ['c'] }]), photo('d', [1, 0.3])]),
      // The declined photo was joined into another one since.
      await groups([...three([{ notWith: ['old', 'c'] }, { mergedIds: ['old'] }])])];
  })).toEqual([[['a', 'a b c'], ['b', 'b a c'], ['c', 'c a b']], [], [], [], []]);
});

test('who fits a series is not offered a new one, and "Not a series" declines every pair once', async ({ page }) => {
  expect(await run(page, async () => {
    const photos = [photo('s1', [1], { series: { id: 's', name: 'S' } }), photo('s2', [1, 0.1], { series: { id: 's', name: 'S' } }), photo('a', [1]), photo('b', [1, 0.1]), photo('c', [1, 0.2])];
    const finder = await find(photos), ids = ['a', 'b', 'c'];
    return [photos.slice(2).map(item => finder.suggest(item).map(({ kind }) => kind)), photos.slice(2).map(item => rules.declineTogether(item, ids).notWith ?? null)];
  })).toEqual([[['join'], ['join'], ['join']], [['b', 'c'], ['c'], null]]);
});

test('an update can be stopped and goes on, and only new photos are compared again', async ({ page }) => {
  expect(await run(page, async () => {
    const series = { id: 's', name: 'S' }, photos = [photo('s1', [1], { series }), photo('s2', [1, 0.1], { series }), photo('a', [1])];
    const finder = new rules.SeriesFinder(), now = performance.now.bind(performance);
    let time = 0; performance.now = () => time += 9; // every step takes too long
    const stopped = await finder.update(photos, () => Promise.resolve(), () => true), before = finder.suggest(photos[2]).length;
    performance.now = now;
    const done = await finder.update(photos, () => Promise.resolve(), () => false), added = [...photos, photo('b', [1, 0.05])];
    await finder.update(added, () => Promise.resolve(), () => false);
    return [stopped, before, done, brief(finder.suggest(photos[2])).length, brief(finder.suggest(added[3]))[0][0]];
  })).toEqual([false, 0, true, 1, 'join']);
});
