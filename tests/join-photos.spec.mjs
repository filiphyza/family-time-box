import { test, expect } from '@playwright/test';

const photo = (id, details = {}) => ({ id, originalUrl: `${id}.png`, originalRevision: `${id}-1`, fileName: `${id}.tif`, uploadDate: 5, description: '', people: [], tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false, ...details });
const tag = (id, name, x, y, more = {}) => ({ id, name, x, y, ...more });
const ai = { aiSuggested: true, aiAddedPerson: true };
/** Detected faces, given by their middle. */
const faces = (...boxes) => ({ modelId: 'test', faces: boxes.map(([x, y, width, height = width], index) => ({ id: `f${index}`, x: x - width / 2, y: y - height / 2, width, height, confidence: 1, embedding: [] })) });
/** Both scans show the same. */
const SAME = { similarity: 0.9, outer: 'first', frame: { x: 0, y: 0, width: 100, height: 100 } };
/** The kept scan shows more: the other one lies in its middle, half as wide and high. */
const WIDER = { similarity: 0.9, outer: 'first', frame: { x: 25, y: 25, width: 50, height: 50 } };
/** The kept scan shows only the middle of the other one. */
const NARROWER = { ...WIDER, outer: 'second' };
const SCAN = { id: 's1', originalUrl: 'b-copy.png', fileName: 'b.tif', width: 800, height: 600 };

/** Asks and joins, and makes sure that neither photo was changed on the way. */
const join = async (page, kept, removed, { match = SAME, choices = { fields: {}, faces: {} }, scans = [SCAN] } = {}) => {
  if (page.url() === 'about:blank') await page.goto('/');
  return page.evaluate(async ({ kept, removed, match, choices, scans }) => {
    const { joinQuestions, preselected, joinPhotos } = await import('/utils/joinPhotos.ts');
    const before = JSON.stringify([kept, removed, match, choices, scans]);
    const questions = joinQuestions(kept, removed, match);
    const answers = preselected(kept, removed, questions.fields);
    const result = joinPhotos(kept, removed, match, choices, scans);
    if (JSON.stringify([kept, removed, match, choices, scans]) !== before) throw new Error('joining changed its arguments');
    return { questions, answers, result };
  }, { kept, removed, match, choices, scans });
};
const names = result => result.faceTags.map(({ name }) => name);

test('people and tags: all from both, a person counts once', async ({ page }) => {
  const { result } = await join(page, photo('a', { people: ['Anna', 'Boris'], tags: ['garden'], taggedAt: { 'name:anna': 3, 'name:boris': 9 } }),
    photo('b', { people: ['anna', 'Cyril'], personIds: ['p1'], tags: ['garden', 'summer'], taggedAt: { 'name:boris': 4, 'name:cyril': 7 } }));
  expect(result).toMatchObject({ people: ['Anna', 'Boris', 'Cyril'], personIds: ['p1'], tags: ['garden', 'summer'], taggedAt: { 'name:anna': 3, 'name:boris': 9, 'name:cyril': 7 } });
});

test('two people with one name and different tree ids both stay', async ({ page }) => {
  const { questions, result } = await join(page, photo('a', { people: ['Anna'], personIds: ['p1'], faceTags: [tag('k', 'Anna', 50, 50, { personId: 'p1' })] }),
    photo('b', { people: ['Anna'], personIds: ['p2'], faceTags: [tag('r', 'Anna', 80, 50, { personId: 'p2' })] }));
  expect(questions.faces).toEqual([]);
  expect(result).toMatchObject({ people: ['Anna'], personIds: ['p1', 'p2'], faceTags: [{ personId: 'p1' }, { personId: 'p2' }] });

  // The tree id may be on the photo only, not on the tag: these are still two people, on one face.
  const bare = await join(page, photo('a', { people: ['Anna'], personIds: ['p1'], faceTags: [tag('k', 'Anna', 50, 50)] }),
    photo('b', { people: ['Anna'], personIds: ['p2'], faceTags: [tag('r', 'Anna', 50, 50)] }));
  expect(bare.questions.faces).toEqual([{ keptTagId: 'k', removedTagId: 'r' }]);
  expect(bare.result.faceTags.map(({ personId }) => personId)).toEqual(['p1', 'p2']);
});

test('the same person with a tree id on one copy only is one person, with the id', async ({ page }) => {
  const { questions, result } = await join(page, photo('a', { people: ['Anna'], faceTags: [tag('k', 'Anna', 50, 50)] }),
    photo('b', { people: ['Anna'], personIds: ['p1'], faceTags: [tag('r', 'Anna', 51, 50, { personId: 'p1' })] }));
  expect(questions.faces).toEqual([]);
  expect(result).toMatchObject({ people: ['Anna'], personIds: ['p1'] });
  expect(result.faceTags).toEqual([tag('k', 'Anna', 50, 50, { personId: 'p1' })]);
});

test('one person under an old and a new name counts once, by tree id', async ({ page }) => {
  const { result } = await join(page, photo('a', { people: ['Anna New'], personIds: ['p1'], faceTags: [tag('k', 'Anna New', 50, 50, { personId: 'p1' })] }),
    photo('b', { people: ['Anna Old'], personIds: ['p1'], faceTags: [tag('r', 'Anna Old', 80, 50, { personId: 'p1' })] }));
  expect(result.people).toEqual(['Anna New']);
  expect(names(result)).toEqual(['Anna New', 'Anna New']);
});

test('date, place, description, notes: the same is kept, an empty one is filled', async ({ page }) => {
  const { questions, result } = await join(page, photo('a', { dateOfPhoto: '1967', location: 'Old Mill ', notes: '' }),
    photo('b', { dateOfPhoto: '1967', location: 'Old Mill', description: 'By the river', notes: 'From the blue album' }));
  expect(questions.fields).toEqual([]);
  expect(result).toMatchObject({ dateOfPhoto: '1967', location: 'Old Mill ', description: 'By the river', notes: 'From the blue album' });
});

test('date, place, description, notes: different ones are asked', async ({ page }) => {
  const kept = photo('a', { dateOfPhoto: '1967', location: 'Old Mill', description: 'By the river', notes: 'One' });
  const removed = photo('b', { dateOfPhoto: '1968', location: 'New Mill', description: 'A picnic', notes: 'Two' });
  const { questions, answers, result } = await join(page, kept, removed, { choices: { fields: { dateOfPhoto: 'removed', location: 'kept', description: 'both', notes: 'both' }, faces: {} } });
  expect(questions.fields).toEqual(['dateOfPhoto', 'location', 'description', 'notes']);
  expect(answers).toEqual({ dateOfPhoto: 'kept', location: 'kept', description: 'both', notes: 'both' });
  expect(result).toMatchObject({ dateOfPhoto: '1968', location: 'Old Mill', description: 'By the river\n\nA picnic', notes: 'One\n\nTwo' });
  // A question that was not answered takes what is preselected.
  expect((await join(page, kept, removed)).result).toMatchObject({ dateOfPhoto: '1967', description: 'By the river\n\nA picnic' });
});

test('a description or notes that contain the other one are preselected, and nothing is there twice', async ({ page }) => {
  const long = photo('a', { description: 'By the river\n\nA picnic', notes: 'Attic\r\n\r\nAlbum 3' }), short = photo('b', { description: 'A picnic', notes: 'Attic' });
  for (const [kept, removed, side] of [[long, short, 'kept'], [short, long, 'removed']]) {
    const { questions, answers, result } = await join(page, kept, removed);
    expect([questions.fields, answers]).toEqual([['description', 'notes'], { description: side, notes: side }]);
    expect(result).toMatchObject({ description: long.description, notes: long.notes });
    expect((await join(page, kept, removed, { choices: { fields: { description: 'both', notes: 'both' }, faces: {} } })).result).toMatchObject({ description: long.description, notes: long.notes });
  }
  // Part of a line is something else.
  expect((await join(page, photo('a', { notes: 'Attics' }), photo('b', { notes: 'Attic' }))).result.notes).toBe('Attics\n\nAttic');
});

test('what a joined photo got afterwards is noticed, and an unchanged one is not', async ({ page }) => {
  const kept = photo('a', { people: ['Anna'], faceTags: [tag('k', 'Anna', 50, 50)], description: 'One', unconfirmed: { date: true }, dateOfPhoto: '1950' });
  const removed = photo('b', { people: ['Boris'], personIds: ['p1'], faceTags: [tag('r', 'Boris', 60, 40, { personId: 'p1' }), tag('s', 'Dana', 2, 2, ai)], description: 'Two', notes: 'Attic', location: 'Nitra', series: { id: 't', name: 'Trip' },
    unconfirmed: { date: true, people: [{ name: 'Boris', personId: 'p1' }] }, dateOfPhoto: '1950', tags: ['garden'], rejectedFaces: [{ x: 5, y: 5, name: 'Cyril' }], separateFrom: ['x'], taggedAt: { 'name:boris': 4 } });
  const misses = (result, changes, match) => page.evaluate(async ({ result, removed, match }) => (await import('/utils/joinPhotos.ts')).missesDetails(result, removed, match), { result, removed: { ...removed, ...changes }, match });
  for (const match of [SAME, WIDER, NARROWER, null]) expect(await misses((await join(page, kept, removed, { match })).result, {}, match)).toBe(false);
  const { result } = await join(page, kept, removed);
  for (const changes of [{ dateOfPhoto: '1950-05-01' }, { dateOfPhoto: '1951' }, { location: 'Trnava' }, { description: 'Two\nand more' }, { notes: 'Cellar' }, { series: { id: 'w', name: 'Wedding' } }, { series: { id: 't', name: 'Trip', cover: true } }, { unconfirmed: undefined },
    { rejectedFaces: [{ x: 5, y: 5, name: 'Cyril' }, { x: 90, y: 90, name: 'Cyril' }] }, { faceTags: [tag('r', 'Boris', 60, 80, { personId: 'p1' })] }, { tags: ['summer'] }, { mergedIds: ['c'] }, { separateFrom: ['y'] }]) {
    expect(await misses(result, changes, SAME), JSON.stringify(changes)).toBe(true);
  }
  // Less precise, or on the same face: the kept photo has it already.
  for (const changes of [{ description: '' }, { faceTags: [tag('r', 'Boris', 61, 40, { personId: 'p1' })] }]) expect(await misses(result, changes, SAME)).toBe(false);
  expect(await misses({ ...result, dateOfPhoto: '1950-05-01', location: 'Park, Nitra' }, { unconfirmed: undefined }, SAME)).toBe(true); // Boris is certain now
  expect(await misses({ ...result, dateOfPhoto: '1950-05-01', location: 'Park, Nitra', unconfirmed: { people: result.unconfirmed.people } }, {}, SAME)).toBe(false);
});

test('the more precise of two agreeing dates is preselected', async ({ page }) => {
  const year = photo('a', { dateOfPhoto: '1967' }), day = photo('b', { dateOfPhoto: '1967-01-21' });
  const forward = await join(page, year, day), back = await join(page, day, year);
  expect([forward.questions.fields, forward.answers]).toEqual([['dateOfPhoto'], { dateOfPhoto: 'removed' }]);
  expect([back.questions.fields, back.answers]).toEqual([['dateOfPhoto'], { dateOfPhoto: 'kept' }]);
});

test('marked as not certain: only if the kept value was uncertain wherever it was recorded', async ({ page }) => {
  const unsure = { date: true, location: true, people: [{ name: 'Anna', personId: 'p1' }, { name: 'Boris' }] };
  const details = { dateOfPhoto: '1967', location: 'Old Mill', people: ['Anna', 'Boris'], personIds: ['p1'] };
  const guess = photo('a', { ...details, unconfirmed: unsure }), certain = photo('b', details);
  expect((await join(page, guess, certain)).result.unconfirmed).toBeUndefined();
  expect((await join(page, certain, guess)).result.unconfirmed).toBeUndefined();
  expect((await join(page, guess, { ...guess, id: 'b' })).result.unconfirmed).toEqual(unsure);
  // Nothing on the other photo says anything about them.
  expect((await join(page, photo('a'), { ...guess, id: 'b' })).result.unconfirmed).toEqual(unsure);
  // A namesake who is certain does not make this one certain.
  expect((await join(page, guess, photo('b', { people: ['Anna'], personIds: ['p2'] }))).result.unconfirmed.people).toEqual(unsure.people);
  // The chosen value brings its own mark.
  const other = photo('b', { dateOfPhoto: '1968' });
  const chosen = async (kept, removed, side) => (await join(page, kept, removed, { choices: { fields: { dateOfPhoto: side }, faces: {} } })).result.unconfirmed?.date;
  expect(await chosen(guess, other, 'kept')).toBe(true);
  expect(await chosen(guess, other, 'removed')).toBeUndefined();
  expect(await chosen(other, { ...guess, id: 'c' }, 'removed')).toBe(true);
});

test('waiting AI suggestions: only for details that are still empty', async ({ page }) => {
  const suggested = { dateOfPhoto: '1950', location: 'Old Mill', aiMetadata: { dateOfPhoto: { value: '1950', sourcePhotoIds: ['x'] }, location: { value: 'Old Mill', sourcePhotoIds: ['y'] } }, autoSuggestions: { faces: true, metadata: true } };
  const family = { dateOfPhoto: '1967' };
  for (const [kept, removed] of [[photo('a', suggested), photo('b', family)], [photo('a', family), photo('b', suggested)]]) {
    const { questions, result } = await join(page, kept, removed);
    expect(questions.fields).toEqual([]);
    expect(result).toMatchObject({ dateOfPhoto: '1967', location: 'Old Mill' });
    expect(result.aiMetadata).toEqual({ location: suggested.aiMetadata.location });
    expect(result).not.toHaveProperty('autoSuggestions');
  }
  // What the AI only guessed on one copy and the family entered on the other is the family's.
  expect((await join(page, photo('a', suggested), photo('b', { dateOfPhoto: '1950', location: 'Old Mill' }))).result).not.toHaveProperty('aiMetadata');
});

test('two different AI suggestions are asked and stay suggestions', async ({ page }) => {
  const guess = (id, value) => photo(id, { description: value, aiMetadata: { description: { value, sourcePhotoIds: [id], reason: `because ${id}` } } });
  const kept = guess('a', 'A picnic'), removed = guess('b', 'A trip');
  const { questions, result } = await join(page, kept, removed, { choices: { fields: { description: 'both' }, faces: {} } });
  expect(questions.fields).toEqual(['description']);
  expect(result.aiMetadata.description).toEqual({ value: result.description, sourcePhotoIds: ['a', 'b'], reason: 'because a\nbecause b' });
  expect((await join(page, kept, removed, { choices: { fields: { description: 'removed' }, faces: {} } })).result.aiMetadata).toEqual(removed.aiMetadata);
});

test('face tags and rejected faces are moved to the shown scan', async ({ page }) => {
  const { result } = await join(page, photo('a', { faceTags: [tag('k', 'Anna', 10, 10)], rejectedFaces: [{ x: 10, y: 10, name: 'Boris' }] }),
    photo('b', { faceTags: [tag('r', 'Boris', 60, 40)], rejectedFaces: [{ x: 60, y: 40, name: 'Anna' }] }), { match: WIDER });
  expect(result.faceTags).toEqual([tag('k', 'Anna', 10, 10), tag('r', 'Boris', 55, 45)]);
  expect(result.rejectedFaces).toEqual([{ x: 10, y: 10, name: 'Boris' }, { x: 55, y: 45, name: 'Anna' }]);
});

test('two tags on one face: one for the same person, asked for different people', async ({ page }) => {
  const at = (name, x, more) => photo(name === 'Anna' ? 'a' : 'b', { people: [name], faceTags: [tag(name, name, x, 50)], ...more });
  const same = await join(page, at('Anna', 50), photo('b', { people: ['Anna'], faceTags: [tag('r', 'Anna', 53, 50)] }));
  expect(same.questions.faces).toEqual([]);
  expect(same.result.faceTags).toEqual([tag('Anna', 'Anna', 50, 50)]);

  const answered = choice => join(page, at('Anna', 50), at('Boris', 53), { choices: { fields: {}, faces: choice ? { Boris: choice } : {} } });
  const kept = await answered('kept'), removed = await answered('removed'), open = await answered();
  expect(kept.questions.faces).toEqual([{ keptTagId: 'Anna', removedTagId: 'Boris' }]);
  expect([names(kept.result), names(removed.result), names(open.result)]).toEqual([['Anna'], ['Boris'], ['Anna', 'Boris']]);
  // Whose face it is was asked, not who is on the photo.
  for (const { result } of [kept, removed, open]) expect(result.people).toEqual(['Anna', 'Boris']);
});

test('one face is half the width of the detected face, or 4 percent without one', async ({ page }) => {
  const conflicts = async (distance, kept = {}, removed = {}, match = SAME) => (await join(page, photo('a', { faceTags: [tag('k', 'Anna', 50, 50)], ...kept }),
    photo('b', { faceTags: [tag('r', 'Boris', 50 + distance, 50)], ...removed }), { match })).questions.faces.length;
  expect([await conflicts(3.9), await conflicts(4.1)]).toEqual([1, 0]);
  const large = { faceRecognition: faces([50, 50, 20]) }, small = { faceRecognition: faces([50, 50, 4]) };
  expect([await conflicts(9.9, large), await conflicts(10.1, large), await conflicts(1.9, small), await conflicts(2.1, small)]).toEqual([1, 0, 1, 0]);
  // Two detected faces side by side are two faces, however close the tags are.
  expect(await conflicts(3, { faceRecognition: faces([48, 50, 7], [55, 50, 7]) })).toBe(0);
  // A face that was detected on the removed scan only counts where it lies on the kept one, here half as large.
  const onOther = distance => join(page, photo('a', { faceTags: [tag('k', 'Anna', 50, 50)] }),
    photo('b', { faceTags: [tag('r', 'Boris', 50 + distance * 2, 50)], faceRecognition: faces([50, 50, 24]) }), { match: WIDER }).then(({ questions }) => questions.faces.length);
  expect([await onOther(5.9), await onOther(6.1)]).toEqual([1, 0]);
});

test('each tag belongs to one face at most', async ({ page }) => {
  const { questions, result } = await join(page, photo('a', { faceTags: [tag('k', 'Anna', 50, 50)] }),
    photo('b', { faceTags: [tag('r1', 'Boris', 50, 50), tag('r2', 'Anna', 52, 50)] }));
  expect(questions.faces).toEqual([]);
  expect(names(result)).toEqual(['Anna', 'Boris']);

  const namesakes = await join(page, photo('a', { faceTags: [tag('k', 'Anna', 50, 50)] }),
    photo('b', { faceTags: [tag('r1', 'Anna', 50, 50, { personId: 'p1' }), tag('r2', 'Anna', 52, 50, { personId: 'p2' })] }));
  expect(namesakes.result.faceTags.map(({ personId }) => personId)).toEqual(['p1', 'p2']);
});

test('suggested tags give way to confirmed ones without a question', async ({ page }) => {
  const guess = (id, name) => photo(id, { people: [name], faceTags: [tag(`${id}1`, name, 50, 50, ai)] }), sure = (id, name) => photo(id, { people: [name], faceTags: [tag(`${id}1`, name, 51, 50)] });
  for (const [kept, removed] of [[guess('a', 'Boris'), sure('b', 'Anna')], [sure('a', 'Anna'), guess('b', 'Boris')]]) {
    const { questions, result } = await join(page, kept, removed);
    expect(questions.faces).toEqual([]);
    // The name was on the photo only because of the suggestion.
    expect([names(result), result.people]).toEqual([['Anna'], ['Anna']]);
  }
  const confirmed = await join(page, guess('a', 'Anna'), sure('b', 'Anna'));
  expect(confirmed.result.faceTags).toEqual([tag('a1', 'Anna', 50, 50)]);
  // Two suggestions: nobody has decided yet, and the chosen one is still a suggestion.
  const both = await join(page, guess('a', 'Anna'), guess('b', 'Boris'), { choices: { fields: {}, faces: { b1: 'removed' } } });
  expect(both.questions.faces).toEqual([{ keptTagId: 'a1', removedTagId: 'b1' }]);
  expect(both.result).toMatchObject({ people: ['Boris'], faceTags: [{ name: 'Boris', ...ai }] });
});

test('a suggested tag no longer brings its person once the other copy has them by hand', async ({ page }) => {
  const { result } = await join(page, photo('a', { people: ['Anna'], faceTags: [tag('k', 'Anna', 50, 50, ai)] }), photo('b', { people: ['Anna'] }));
  expect(result.faceTags).toEqual([tag('k', 'Anna', 50, 50, { aiSuggested: true })]);
});

test('without a place the person stays and the position is dropped', async ({ page }) => {
  const removed = photo('b', { people: ['Boris'], faceTags: [tag('r1', 'Boris', 50, 50), tag('r2', 'Cyril', 5, 5, { personId: 'p3' })], rejectedFaces: [{ x: 5, y: 5, name: 'Anna' }] });
  const kept = photo('a', { people: ['Anna'], faceTags: [tag('k', 'Anna', 20, 20)] });
  const apart = await join(page, kept, removed, { match: null });
  expect(apart.questions).toEqual({ fields: [], faces: [], unplaced: removed.faceTags, unplacedRejections: 1 });
  expect(apart.result).toMatchObject({ people: ['Anna', 'Boris', 'Cyril'], personIds: ['p3'], faceTags: kept.faceTags });
  const outside = await join(page, kept, removed, { match: NARROWER });
  expect(outside.questions.unplaced.map(({ id }) => id)).toEqual(['r2']);
  expect(outside.questions.unplacedRejections).toBe(1);
  expect((await join(page, kept, removed)).questions.unplacedRejections).toBe(0);
  expect(outside.result.people).toEqual(['Anna', 'Boris', 'Cyril']);
  expect(names(outside.result)).toEqual(['Anna', 'Boris']);
});

test('nobody is told about a dropped position of someone tagged on the kept photo anyway', async ({ page }) => {
  const kept = photo('a', { people: ['Anna'], faceTags: [tag('k1', 'Anna', 20, 20), tag('k2', 'Boris', 40, 40, ai)] });
  const removed = photo('b', { people: ['Anna', 'Boris', 'Cyril'], faceTags: [tag('r1', 'Anna', 50, 50), tag('r2', 'Boris', 60, 60), tag('r3', 'Cyril', 70, 70)] });
  // For Boris the kept photo has only a guess.
  expect((await join(page, kept, removed, { match: null })).questions.unplaced.map(({ id }) => id)).toEqual(['r2', 'r3']);
});

test('a suggested tree id never becomes the identity of someone entered by hand', async ({ page }) => {
  const hand = id => photo(id, { people: ['Anna'], faceTags: [tag(`${id}1`, 'Anna', 50, 50)] });
  const guess = id => photo(id, { people: ['Anna'], faceTags: [tag(`${id}1`, 'Anna', 51, 50, { ...ai, personId: 'p1' })] });
  // On one face, either way round.
  for (const [kept, removed] of [[hand('a'), guess('b')], [guess('a'), hand('b')]]) {
    const { questions, result } = await join(page, kept, removed);
    expect(questions.faces).toEqual([]);
    expect(result.faceTags).toEqual([tag('a1', 'Anna', kept.faceTags[0].x, 50)]);
    expect(result).not.toHaveProperty('personIds');
  }
  // An id that was chosen by hand does count.
  const chosen = photo('b', { people: ['Anna'], personIds: ['p1'], faceTags: [tag('b1', 'Anna', 50, 50, { personId: 'p1' })] });
  expect((await join(page, guess('a'), chosen)).result.faceTags).toEqual([tag('a1', 'Anna', 51, 50, { personId: 'p1' })]);
  // Not lined up, also beside someone else who has an id.
  for (const more of [{}, { people: ['Anna', 'Boris'], personIds: ['p5'] }]) {
    const { result } = await join(page, { ...hand('a'), ...more }, guess('b'), { match: null });
    expect(result.personIds).toEqual(more.personIds);
    expect(result).not.toHaveProperty('unconfirmed');
  }
  // Somebody who was only suggested keeps the id, as a guess.
  expect((await join(page, photo('a'), guess('b'), { match: null })).result).toMatchObject({ personIds: ['p1'], unconfirmed: { people: [{ name: 'Anna', personId: 'p1' }] } });
  // Within one photo.
  const both = photo('a', { people: ['Anna'], faceTags: [tag('k', 'Anna', 20, 20), tag('s', 'Anna', 80, 80, { aiSuggested: true, personId: 'p1' })] });
  expect((await join(page, both, photo('b'))).result.faceTags).toEqual(both.faceTags);
});

test('a tree id is not given to somebody with another name', async ({ page }) => {
  // The second id is of another Anna, who was chosen without a tag; Boris has none.
  const kept = photo('a', { people: ['Anna', 'Boris'], personIds: ['p1', 'p2'], faceTags: [tag('k1', 'Anna', 20, 20, { personId: 'p1' }), tag('k2', 'Boris', 50, 50)] });
  const { result } = await join(page, kept, photo('b', { people: ['Anna'], personIds: ['p2'], faceTags: [tag('r', 'Anna', 80, 80, { personId: 'p2' })] }));
  expect(result.people).toEqual(['Anna', 'Boris']);
  expect(result.faceTags).toEqual([...kept.faceTags, tag('r', 'Anna', 80, 80, { personId: 'p2' })]);
});

test('a suggested tag gives way when the other photo says that it is not this person', async ({ page }) => {
  const guess = id => photo(id, { people: ['Anna'], faceTags: [tag(`${id}1`, 'Anna', 50, 50, ai)] });
  const rejected = (id, x, more = {}) => photo(id, { rejectedFaces: [{ x, y: 50, name: 'Anna' }], ...more });
  for (const [kept, removed] of [[guess('a'), rejected('b', 51)], [rejected('a', 51), guess('b')]]) {
    expect((await join(page, kept, removed)).result).toMatchObject({ people: [], faceTags: [], rejectedFaces: [{ name: 'Anna' }] });
  }
  expect(names((await join(page, guess('a'), rejected('b', 80))).result)).toEqual(['Anna']); // another face
  expect(names((await join(page, photo('a', { faceTags: [tag('k', 'Anna', 50, 50)] }), rejected('b', 51))).result)).toEqual(['Anna']); // set by hand
  // Nothing to ask when only one of two suggestions is left.
  const other = await join(page, guess('a'), rejected('b', 51, { people: ['Boris'], faceTags: [tag('r', 'Boris', 50, 50, ai)] }));
  expect([other.questions.faces, names(other.result), other.result.people]).toEqual([[], ['Boris'], ['Boris']]);
});

test('a suggested person whose position is dropped does not become certain', async ({ page }) => {
  const removed = photo('b', { people: ['Anna'], faceTags: [tag('r', 'Anna', 50, 50, ai)] });
  expect((await join(page, photo('a'), removed, { match: null })).result).toMatchObject({ people: ['Anna'], faceTags: [], unconfirmed: { people: [{ name: 'Anna' }] } });
  expect((await join(page, photo('a', { people: ['Anna'] }), removed, { match: null })).result).not.toHaveProperty('unconfirmed');
});

test('enhanced version, needs rescanning: each stays with its own scan', async ({ page }) => {
  const own = { id: 's0', originalUrl: 'old.png', fileName: 'old.tif', width: 10, height: 10 };
  const other = { ...SCAN, needsRescan: true, restoredUrl: 'b-restored.png', restoredFrame: { x: 1, y: 1, width: 98, height: 98 } };
  const kept = photo('a', { restoredUrl: 'a-restored.png', needsRescan: false, otherScans: [own], faceRecognition: faces([1, 1, 1]), thumbnailUrl: 'a-small.png' });
  const removed = photo('b', { restoredUrl: 'b-old.png', restoredFrame: other.restoredFrame, needsRescan: true, faceRecognition: faces([2, 2, 2]), thumbnailUrl: 'b-small.png' });
  const { result } = await join(page, kept, removed, { scans: [other, own] });
  for (const field of ['id', 'originalUrl', 'originalRevision', 'fileName', 'restoredUrl', 'needsRescan', 'faceRecognition', 'thumbnailUrl']) expect(result[field]).toEqual(kept[field]);
  expect(result).not.toHaveProperty('restoredFrame');
  expect(result.otherScans).toEqual([own, other]);
  // The mark of the removed scan does not reach the shown one.
  expect((await join(page, photo('a'), removed)).result).not.toHaveProperty('needsRescan');
});

test('series: the only one is kept, different ones are asked', async ({ page }) => {
  const trip = { id: 't', name: 'Trip', cover: true }, wedding = { id: 'w', name: 'Wedding' };
  const only = await join(page, photo('a'), photo('b', { series: trip }));
  expect([only.questions.fields, only.result.series]).toEqual([[], trip]);
  const same = await join(page, photo('a', { series: { id: 't', name: 'Trip' } }), photo('b', { series: trip }));
  expect([same.questions.fields, same.result.series]).toEqual([[], trip]); // still the cover
  const chosen = await join(page, photo('a', { series: wedding }), photo('b', { series: trip }), { choices: { fields: { series: 'removed' }, faces: {} } });
  expect([chosen.questions.fields, chosen.answers, chosen.result.series]).toEqual([['series'], { series: 'kept' }, trip]);
});

test('the earlier upload date, the ids of both and the separate shots of both', async ({ page }) => {
  const { result } = await join(page, photo('a', { uploadDate: 9, mergedIds: ['m1'], separateFrom: ['b', 'x'] }), photo('b', { uploadDate: 4, mergedIds: ['m2'], separateFrom: ['a', 'x', 'y'] }));
  expect(result).toMatchObject({ uploadDate: 4, mergedIds: ['m1', 'm2', 'b'], separateFrom: ['x', 'y'] });
  expect((await join(page, photo('a', { separateFrom: ['b'] }), photo('b'))).result).not.toHaveProperty('separateFrom');
});

test('what a photo is a better scan of: gone between the two once they are one, and kept towards others', async ({ page }) => {
  const mark = async (kept, removed) => {
    const { result } = await join(page, photo('a', kept), photo('b', removed));
    const done = await page.evaluate(async ({ result, removed }) => (await import('/utils/joinPhotos.ts')).withoutOwnRescan(result), { result });
    return [result.rescanOf, done.rescanOf];
  };
  expect(await mark({}, { rescanOf: 'a' })).toEqual([undefined, undefined]);
  // It is needed until the other photo is gone: a join that broke off is found by it.
  expect(await mark({ rescanOf: 'b' }, {})).toEqual(['b', undefined]);
  expect(await mark({ rescanOf: 'm' }, { mergedIds: ['m'] })).toEqual(['m', undefined]);
  expect(await mark({ mergedIds: ['m'] }, { rescanOf: 'm' })).toEqual([undefined, undefined]);
  expect(await mark({ rescanOf: 'x' }, {})).toEqual(['x', 'x']);
  expect(await mark({}, { rescanOf: 'x' })).toEqual(['x', 'x']);
  expect(await mark({ rescanOf: 'x' }, { rescanOf: 'a' })).toEqual(['x', 'x']);
  expect(await mark({ rescanOf: 'b' }, { rescanOf: 'x' })).toEqual(['x', 'x']); // at once: only the removed photo knows it
  expect((await join(page, photo('a'), photo('b', { rescanOf: 'a' }))).result).not.toHaveProperty('rescanOf');
});

test.describe('a better scan decides only which picture is shown', () => {
  const trip = { id: 't', name: 'Výlet', cover: true }, wedding = { id: 'w', name: 'Svadba' };
  const family = { dateOfPhoto: '1974', location: 'Vzorov', description: 'Dvor', notes: 'Album', series: trip };
  const file = { dateOfPhoto: '1974-06', location: 'Vzorov, Dolná', description: 'Dvor a dom', notes: 'Zo súboru', series: wedding, unconfirmed: { date: true } };
  const old = more => photo('a', { ...family, ...more }), better = more => photo('b', { ...file, rescanOf: 'a', ...more });
  /** Joins with what is preselected, once with each of the two as the shown one. */
  const both = async (page, one, other) => {
    const results = [];
    for (const [kept, removed] of [[one, other], [other, one]]) {
      const { answers } = await join(page, kept, removed);
      results.push({ answers, id: kept.id, ...(await join(page, kept, removed, { choices: { fields: answers, faces: {} } })) });
    }
    return results;
  };

  test('the old photo has the preselected answer to every question, whichever scan is shown', async ({ page }) => {
    for (const { answers, questions, result, id } of await both(page, old(), better())) {
      const side = id === 'a' ? 'kept' : 'removed';
      expect(questions.fields).toEqual(['dateOfPhoto', 'location', 'description', 'notes', 'series']);
      expect(answers).toEqual({ dateOfPhoto: side, location: side, description: side, notes: 'both', series: side });
      expect(result).toMatchObject({ id, dateOfPhoto: '1974', location: 'Vzorov', description: 'Dvor', series: trip }); // still the cover
      expect(result).not.toHaveProperty('unconfirmed');
      for (const text of ['Album', 'Zo súboru']) expect(result.notes).toContain(text);
    }
    // The same photos without the mark: as always.
    const [kept] = await both(page, old(), better({ rescanOf: undefined }));
    expect(kept.answers).toEqual({ dateOfPhoto: 'removed', location: 'kept', description: 'both', notes: 'both', series: 'kept' });
  });

  test('also of a photo that the old one was joined into, and not of a third one', async ({ page }) => {
    const date = async (kept, removed) => (await join(page, kept, removed)).answers.dateOfPhoto;
    expect(await date(better({ rescanOf: 'm' }), old({ mergedIds: ['m'] }))).toBe('removed');
    expect(await date(better({ rescanOf: 'x' }), old())).toBe('kept');
  });

  test('a value that the family is not sure about goes before a guess of the file, and keeps its mark', async ({ page }) => {
    const unsure = { unconfirmed: { date: true, location: true } };
    for (const { result } of await both(page, old(unsure), better({ unconfirmed: undefined }))) expect(result).toMatchObject({ dateOfPhoto: '1974', ...unsure });
    // Both say the same, so nothing is asked.
    const same = { dateOfPhoto: '1974', location: 'Vzorov' };
    for (const { questions, result } of await both(page, old(unsure), better({ ...same, unconfirmed: undefined }))) {
      expect(questions.fields).not.toContain('dateOfPhoto');
      expect(result).toMatchObject({ ...same, ...unsure });
    }
    for (const { result } of await both(page, old(), better({ ...same, ...unsure }))) expect(result).not.toHaveProperty('unconfirmed');
  });

  test('fills what the old photo does not have', async ({ page }) => {
    for (const { questions, result } of await both(page, photo('a'), better())) {
      expect(questions.fields).toEqual([]);
      expect(result).toMatchObject(file);
    }
  });

  test('a person keeps the name that the old photo has for the same tree id', async ({ page }) => {
    const named = name => ({ people: [name], personIds: ['p1'], faceTags: [tag(name, name, 50, 50, { personId: 'p1' })] });
    for (const { result } of await both(page, old(named('Eva Vzorová')), better(named('Eva Nová')))) expect([result.people, names(result)]).toEqual([['Eva Vzorová'], ['Eva Vzorová']]);
  });

  test('an interrupted join that has everything is not asked again', async ({ page }) => {
    const named = name => ({ people: [name], personIds: ['p1'], faceTags: [tag(name, name, 50, 50, { personId: 'p1' })] }), same = { ...family, unconfirmed: undefined };
    const one = old({ ...named('Eva Vzorová'), unconfirmed: { date: true }, notFromSeries: { date: '1970' } }), other = better({ ...same, ...named('Eva Nová'), notFromSeries: { date: '1971' } });
    for (const { id, result } of await both(page, one, other))
      expect(await page.evaluate(async ({ result, removed, match }) => (await import('/utils/joinPhotos.ts')).missesDetails(result, removed, match), { result, removed: id === 'a' ? other : one, match: SAME })).toBe(false);
  });
});

test('a tag id that both photos use stays unique', async ({ page }) => {
  // A scan that was made a photo of its own took the tags with it.
  const { result } = await join(page, photo('a', { faceTags: [tag('t', 'Anna', 20, 20)] }), photo('b', { faceTags: [tag('t', 'Anna', 80, 80)] }));
  expect(new Set(result.faceTags.map(({ id }) => id)).size).toBe(2);
});

test('joining again changes nothing', async ({ page }) => {
  const removed = photo('b', { dateOfPhoto: '1968', description: 'Two', people: ['Boris'], faceTags: [tag('r', 'Boris', 50, 50)], series: { id: 'w', name: 'Wedding' } });
  const { result } = await join(page, photo('a', { dateOfPhoto: '1967', description: 'One', people: ['Anna'], faceTags: [tag('k', 'Anna', 50, 50)], series: { id: 't', name: 'Trip' } }), removed);
  const again = await join(page, result, removed);
  expect(again.result).toEqual(result);
  expect(again.questions).toEqual({ fields: [], faces: [], unplaced: [], unplacedRejections: 0 });
});

test('positions follow when another scan is shown', async ({ page }) => {
  await page.goto('/');
  const moved = await page.evaluate(async ({ photo, bare, match }) => {
    const { movePhotoPositions } = await import('/utils/joinPhotos.ts');
    return [movePhotoPositions(photo, match, 'second'), movePhotoPositions(photo, match, 'first'), movePhotoPositions(bare, match, 'first')];
  }, { photo: photo('a', { faceTags: [tag('k', 'Anna', 50, 60), tag('l', 'Boris', 2, 2)], rejectedFaces: [{ x: 50, y: 60, name: 'Cyril' }, { x: 2, y: 2, name: 'Cyril' }] }), bare: photo('b'), match: WIDER });
  expect(moved[0]).toEqual({ faceTags: [tag('k', 'Anna', 50, 55), tag('l', 'Boris', 26, 26)], rejectedFaces: [{ x: 50, y: 55, name: 'Cyril' }, { x: 26, y: 26, name: 'Cyril' }] });
  expect(moved[1]).toEqual({ faceTags: [tag('k', 'Anna', 50, 70)], rejectedFaces: [{ x: 50, y: 70, name: 'Cyril' }] });
  expect(moved[2]).toEqual({ faceTags: [] });
});

test('file details are no detail of the photo: they are neither asked nor missed, and those of the kept photo stay', async ({ page }) => {
  const [a, b] = [photo('a', { fileDetails: { 'a-1': { fileName: 'a.tif' } } }), photo('b', { fileDetails: { 'b-1': { fileName: 'b.tif', back: 'To Eva' } } })];
  const { questions, result } = await join(page, a, b);
  expect(questions.fields).toEqual([]);
  expect(result.fileDetails).toEqual(a.fileDetails); // scanStorage.ts copies the others, step by step
  expect(await page.evaluate(async ({ result, b, match }) => (await import('/utils/joinPhotos.ts')).missesDetails(result, b, match), { result, b, match: SAME })).toBe(false);
});

test('file details are compared three ways: whoever changed a field last has the say, and only a conflict keeps both', async ({ page }) => {
  await page.goto('/');
  const merge = (base, source, target) => page.evaluate(async sides => (await import('/utils/movedDetails.ts')).mergeDetails(...sides.map(side => side ?? undefined)), [base, source, target]);
  const all = { fileName: 'b.tif', title: 'Lake', byClaude: true, printSize: '9 × 13 cm', printSizeCalculated: true, camera: { make: 'Vzor' }, back: '1975' };
  expect(await merge(null, all, null)).toEqual({ details: all, conflict: false });
  expect(await merge(null, all, { ...all, path: 'c' })).toEqual({ details: { ...all, path: 'c' }, conflict: false });
  // Without a copy in between, nobody knows who is right. A mark is about a value, so it does not go to another one.
  expect(await merge(null, all, { back: '1976', printSize: '10 × 15 cm' })).toEqual({ details: { ...all, back: '1976', printSize: '10 × 15 cm', printSizeCalculated: undefined }, conflict: true });
  const { back: _back, ...cleared } = all, { printSizeCalculated: _mark, ...sized } = { ...all, printSize: '10 × 15 cm' };
  expect(await merge(all, cleared, all)).toEqual({ details: cleared, conflict: false });
  expect(await merge(all, all, cleared)).toEqual({ details: cleared, conflict: false });
  expect(await merge(all, sized, { ...all, back: '1976' })).toEqual({ details: { ...sized, back: '1976' }, conflict: false });
  expect(await merge(all, { ...all, back: '1976' }, { ...all, back: '1976' })).toEqual({ details: { ...all, back: '1976' }, conflict: false });
  expect(await merge(all, { ...all, back: '1976' }, { ...all, back: '1977' })).toEqual({ details: { ...all, back: '1977' }, conflict: true });
});

test('a mark of Claude that would be dropped keeps both sides, unless somebody took it away', async ({ page }) => {
  await page.goto('/');
  const merge = (base, source, target) => page.evaluate(async sides => (await import('/utils/movedDetails.ts')).mergeDetails(...sides.map(side => side ?? undefined)), [base, source, target]);
  const claude = { title: 'Lake', byClaude: true };
  expect(await merge(null, claude, { comment: 'By hand' })).toEqual({ details: { title: 'Lake', comment: 'By hand' }, conflict: true });
  expect(await merge(null, claude, { title: 'Lake', comment: 'By hand' })).toMatchObject({ conflict: true });
  // What has none does not come under the kept photo's own mark: it is shown, and the mark goes.
  expect(await merge(null, { title: 'Lake', comment: 'By hand' }, claude)).toEqual({ details: { title: 'Lake', comment: 'By hand' }, conflict: false });
  expect(await merge(null, { title: 'Lake' }, { ...claude, comment: 'Pier' })).toEqual({ details: { ...claude, comment: 'Pier' }, conflict: true });
  expect(await merge(claude, claude, { title: 'By hand' })).toEqual({ details: { title: 'By hand' }, conflict: false });
  expect(await merge(null, claude, null)).toEqual({ details: claude, conflict: false });
});

test('a title or comment that is not by Claude never gets that mark', async ({ page }) => {
  await page.goto('/');
  const merge = (base, source, target) => page.evaluate(async sides => (await import('/utils/movedDetails.ts')).mergeDetails(...sides.map(side => side ?? undefined)), [base, source, target]);
  const title = { title: 'Lake' }, comment = { comment: 'Pier' }, byClaude = { byClaude: true };
  for (const [base, source, target, details] of [
    [null, { ...title, ...byClaude }, title, title],
    [null, { ...title, ...comment, ...byClaude }, title, { ...title, ...comment }],
    [null, title, { ...title, ...byClaude }, { ...title, ...byClaude }],
    [null, { title: 'Sea', ...comment }, { ...title, ...byClaude }, { ...title, ...comment }],
  ]) expect(await merge(base, source, target), JSON.stringify([source, target])).toEqual({ details, conflict: true });
  // Both texts are shown, so nothing has to be kept beside them.
  for (const [base, source, target, details] of [
    [null, comment, { ...title, ...byClaude }, { ...title, ...comment }], [null, title, { ...comment, ...byClaude }, { ...title, ...comment }],
    [{ ...title, ...byClaude }, { ...title, ...comment }, { title: 'Sea', ...byClaude }, { title: 'Sea', ...comment }],
  ]) expect(await merge(base, source, target), JSON.stringify([source, target])).toEqual({ details, conflict: false });
  // Only one side changed: that is how it is now. The other fields are not held up.
  expect(await merge(title, { ...title, ...comment, ...byClaude }, title)).toEqual({ details: { ...title, ...comment, ...byClaude }, conflict: false });
  expect(await merge(title, title, { ...title, ...byClaude })).toEqual({ details: { ...title, ...byClaude }, conflict: false });
  expect(await merge(null, { ...comment, back: '1975' }, { ...title, ...byClaude })).toEqual({ details: { ...title, ...comment, back: '1975' }, conflict: false });
});

test('what was copied is trusted only for the same two entries, and only while both photos know it', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { copyDetails, withEntries } = await import('/utils/movedDetails.ts');
    const photo = (id, scans, fileDetails) => ({ id, originalRevision: `${id}-0`, otherScans: scans.map(scan => ({ id: scan })), fileDetails });
    const b = photo('b', ['x'], { x: { back: 'Of b' } }), a = photo('a', ['x', 'x-b'], { 'x-b': { back: 'Of a' } });
    const [kept, other] = copyDetails(a, 'x', b, 'x'), entries = ([{ fileDetails }]) => Object.fromEntries(Object.entries(fileDetails).filter(([name]) => !name.endsWith('~base')));
    const corrected = withEntries(kept, { x: { back: 'Corrected' } });
    return [entries(copyDetails(corrected, 'x', other, 'x')), entries(copyDetails(kept, 'x-b', other, 'x')), entries(copyDetails(corrected, 'x', b, 'x'))];
  });
  expect(result[0]).toEqual({ x: { back: 'Corrected' }, 'x-b': { back: 'Of a' } });
  expect(result[1]).toEqual({ x: { back: 'Of b' }, 'x-b': { back: 'Of a' }, 'x-b~b': { back: 'Of b' } });
  expect(result[2]).toEqual({ x: { back: 'Corrected' }, 'x-b': { back: 'Of a' }, 'x~b': { back: 'Of b' } });
});

test('what a photo said about a scan never replaces something else that it said before', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { copyAllDetails, copyDetails, isCopied, moveDetails, renameDetails } = await import('/utils/movedDetails.ts');
    const photo = (id, scans, fileDetails) => ({ id, originalRevision: `${id}-0`, otherScans: scans.map(scan => ({ id: scan })), fileDetails });
    const entries = ({ fileDetails }) => Object.fromEntries(Object.entries(fileDetails).filter(([name]) => !name.endsWith('~base')).map(([name, { back }]) => [name, back]));
    const own = photo('a', ['x'], { x: { back: 'Own' }, 'x~b': { back: 'Earlier' } }), b = photo('b', ['x'], { x: { back: 'Now' } }), gone = photo('b', [], { x: { back: 'Now' } });
    const names = new Map([['b-0', 'b-0']]), [joined, other] = copyAllDetails(own, gone, names), twice = copyAllDetails(joined, other, names)[0];
    return { copied: entries(copyDetails(own, 'x', b, 'x')[0]), moved: entries(moveDetails(own, b, 'x')[0]), joined: entries(joined), twice: entries(twice), complete: isCopied(twice, other, names), before: isCopied(own, gone, names),
      turned: entries(renameDetails({ ...photo('a', ['y'], { x: { back: 'Typed' }, y: { back: 'Own' }, 'x~a': { back: 'Earlier' } }) }, 'x', 'y', undefined)) };
  });
  const both = { x: 'Own', 'x~b': 'Earlier', 'x~b~b': 'Now' };
  expect(result).toEqual({ copied: both, moved: both, joined: both, twice: both, complete: true, before: false, turned: { y: 'Own', 'y~a': 'Typed', 'y~a~a': 'Earlier' } });
});

test('no text is lost in thousands of archives in which scans move, changes break off and another device types', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(async () => {
    const [{ findLostText }, rules, { hasScan, shownScanId }] = await Promise.all([import('/tests/moved-details-model.mjs'), import('/utils/movedDetails.ts'), import('/utils/fileSource.ts')]);
    return findLostText({ rules, hasScan, shownScanId }, { seeds: 15000 });
  })).toBeNull();
});
