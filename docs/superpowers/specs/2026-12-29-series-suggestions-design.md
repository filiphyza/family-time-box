# Series suggestions in Review: design

**Why:** photos of one event belong in one series, but someone has to notice that a photo belongs there, and then enter the same date and place again. The app has already computed what it needs to notice both. This is part 2 of 3 of the owner's "recognition handover" ("occasions"); part 1 was duplicates, part 3 is file details and the Claude connector.

**Decided by the owner**
- An occasion and a series are the same thing. There is no second kind of group.
- Suggestions are part of Review.
- Scan numbers play no part.

**Goals**
- Review says which series a photo probably belongs to.
- A date or place that a series agrees on can be given to its other photos in one step, and taken back in one step.
- More faces get a suggested name, because they are compared with the people of the same series.
- Photos that clearly belong together and have no series can become one.

**Not goals:** a photo in several series; moving photos from one series to another; new suggestions in the upload window; asking a paid AI; changes to the Claude connector; suggested names for new series.

**Must never happen:** a series, date, place or name saved without somebody's yes; a value the family entered replaced by a different one; a declined suggestion that comes back.

This changes one decision of the series design of 2026-12-26, which rejected finding series from date and place. That stays right: here pictures decide, dates mostly rule out, and a person confirms.

## Approaches

- **What a group is:** *the series that exist* (**chosen by the owner**); separate occasions beside them (two kinds of group that mean the same); invisible groups made only for suggestions (nobody can see or correct why something is suggested).
- **How a series is recognized:** *the saved scene fingerprints, together with date, place and people* (**chosen**: free, on the device, measured below); fingerprints alone (finds fewer); asking an AI about each photo (costs money and sends the photos out).
- **Where suggestions are kept:** *worked out while the app is open, like recognized faces* (**chosen**: they follow every correction at once, and nothing goes out of date); saved on each photo (has to be redone whenever a series changes).

## What people see

Editors and the owner. Relatives see none of it.

Review gets one new type in the "AI" group, **Series**, which covers sections 1, 2 and 4 below. It is chosen and counted like the others, and on by default. Suggested names (3) stay under Faces. Suggestions carry the same "AI suggested" mark as today.

### 1. This photo and a series

```
Series                              AI suggested
Birthday at grandma's (1981)          12 photos
[ this photo ]   [ photo ] [ photo ] [ photo ]
[ Add to series ] [ Another series ] [ Doesn't belong ]
```

- The three most similar photos of the series are shown. Each can be enlarged.
- *Add to series* adds the photo. *Another series* opens the present "Add to series" window with this photo, where a new series can also be made.
- *Doesn't belong* is remembered for everybody, for this photo and this series. The next most likely series is then offered only if it passes the limit by itself.
- Only photos without a series get this, and at most one series at a time.

### 2. What a series agrees on

On a photo that lacks it:

```
Place from the series                AI suggested
Senica               on 7 of 9 photos of the series
[x][photo]  [x][photo]
[ Use for 2 photos ]          [ Not for these ]
```

- It lists every photo of the series that lacks the value, not only the one that is open, and each can be left out. The open one is first.
- *Use for…* saves the value on the ticked ones as if entered by hand. Those left out are remembered as declined. *Not for these* declines for all listed.
- *Undo* takes the whole step back, declined ones included (see "Undo" below).
- For a date the button also says what changes: "1989 → 11 March 1989".

### 3. Names of faces

Works and looks as today: a face with a suggested name, *Confirm* or *Not this person*. There are only more of them.

### 4. A new series

On a photo without a series that belongs together with at least two others without one:

```
These photos may be one series       AI suggested
[x][photo]  [x][photo]  [x][photo]
[ Make a series ]                    [ Not a series ]
```

- *Make a series* opens the present window for a new series with the ticked photos, which asks for the name. Those left out are remembered as not belonging to it. *Not a series* declines all listed photos with each other, ticked or not.
- A photo that also fits an existing series gets only suggestion 1.

### Undo

Every button of sections 1, 2 and 4 that saves something is followed by a line in the Review panel itself saying what was done, with *Undo*. It stays until the next such step or until Review ends, also when Review has moved to another photo. The present message at the bottom of the page lies behind the photo editor and cannot be used there. A detail that somebody changed again meanwhile stays as it is, as with today's undo. Faces work as today, without it.

After a yes or no, Review goes on as today. A photo whose suggestion was settled together with another one no longer waits.

## Rules

**Which series fits.** Similarity is the cosine of two scene fingerprints. For a photo and each series, other photos of the series only:

| Clue | Meaning | Weight |
|---|---|---|
| closest | similarity to the most similar photo | 6.73 |
| closest three | mean similarity to the three most similar (fewer: the last one repeated) | 5.81 |
| exact date | both have at least a month and they overlap: 3 for the same day, 2 within a month, otherwise 0 | 1.05 |
| date rules out | the photo has a date, and it overlaps that of no dated photo of the series | −6.01 |
| place | share of the photos of the series with the same place | 4.40 |
| other place | both have places, none the same | −1.58 |
| people | for each person on the photo, the share of photos of the series with that person; averaged | 2.50 |
| start | | −8.12 |

The sums become shares, `exp(sum)` of a series divided by 1 plus those of all series. The best one is suggested from a share of 0.5. The weights are fixed: they were fitted once on this archive, and the app does not learn. An unconfirmed date or place counts like any other here, but AI suggestions that nobody confirmed do not count at all.

Two dates "overlap" when they can mean the same day. "1997" and "1998-12" do not.

**What a series agrees on.** Three kinds of value:
- *Evidence* is a value the family entered or confirmed and did not mark as uncertain.
- A value marked as uncertain is no evidence, but it blocks the suggestion if it contradicts.
- An AI suggestion that nobody confirmed is neither. Its photo is not listed, as that value already waits in Review by itself.

A place is offered when at least two photos have it as evidence and no photo has a different one (case and spaces aside), to photos without a place. For a date, the most precise evidence counts: at least two photos must have exactly that date, and every other date in the series must contain it ("1989" contains "1989-03-11"). It is offered to photos without a date or with a less precise one. If only one photo has the most precise date, nothing is offered, so that one mistake cannot spread. A photo whose date is marked as uncertain is listed only if its date contains the offered one; accepting removes the mark.

**Names of faces.** As now, plus one case: when nobody in the whole archive reaches the present limit of 0.55 for a face, it is compared only with faces tagged on other photos of the same series, from a similarity of 0.40 and with a lead of 0.10 over the next person. When two people are nearly tied, or the person is already on the photo, there is still no name. All present rules stay: rejected names, people not alive at that time, nobody twice on a photo.

**New series.** Only photos without a series. Pairs with a similarity of at least 0.65 are taken from the most similar down, and the groups of the two are joined unless any two photos in them have dates that rule each other out, or were declined as a pair. So a declined pair never comes back together through a third photo. A group needs three photos.

A suggestion needs finished search data. While that is loading or could not be loaded, Series counts nothing, like the jobs. A photo that waits as a possible duplicate can still be suggested for a series.

## Data

New optional fields of a photo, entered by people, so they are signed and in the change history:
- `notInSeries`: ids of series the photo does not belong to.
- `notWith`: ids of photos it does not form a series with; written on one photo of each pair, read from both.
- `notFromSeries`: `{ date?, location? }`, the declined values. A different value may be offered later.

Putting a photo into a series by hand removes that series from `notInSeries`. Joining two duplicates keeps the lists of both, except what the kept photo's own series, date or place contradicts. The access rules already let editors save these fields, so they do not change. Archives in a browser or folder save them the same way.

Series suggestions are worked out in short slices so that the page stays responsive, and again only for what changed. Nothing is stored about suggestions themselves.

## Measured

On December 29, 2026, read-only, on the live archive: 1,818 photos, 1,107 of them in 101 series.

- With its own series hidden, each photo was compared with all series, the weights being fitted on other photos: 925 back in the right one, 9 in a wrong one, 173 without a suggestion. With the fixed weights above: 922 and 8. This flatters the result, as some series were made from the same dates and places. From pictures alone: 428 right and 12 wrong.
- Of the 711 photos without a series, about 43 get a suggestion. 20 of them were looked at, and about half seemed right.
- An earlier version let years that only touch ("1997" and Christmas 1998) count as close. Most of its suggestions were wrong, hence "date rules out".
- A series agrees on a place that 31 photos lack (8 series), and on a more precise date for 63 photos (10 series).
- The new step for faces suggests a name for 64 more faces. On faces that have a name already, this step was right 91 times and wrong 13 times, so about one in eight will be wrong. Using it for near ties too would add 6 names with a similar share of mistakes, so it is not used there.
- 9 possible new series, the largest with 6 photos, and 45 groups of two. Of pairs that similar which are in series, 97 % share one.

## Done when

- The app's own code with the fixed weights, on the live archive as it was on December 29, 2026 (or a later copy) and read-only, puts at least 900 of the 1,107 photos back and at most 20 in a wrong series. If not, the owner hears the numbers before release.
- The owner has seen the suggestions for photos without a series before release.
- Tests cover: each rule above, each button of sections 1, 2 and 4 with its *Undo*, a declined suggestion after a reload and for another editor, a save that fails for some photos, all three kinds of archive, and that relatives get nothing.
- With 1,800 photos the page stays usable while suggestions are worked out, also on a slow phone, and the first download of the app does not grow noticeably.
- Slovak and English texts; works on a phone.

## Builder's calls

- "Series" is one review type, not three, so that the list of types stays short.
- Photos that are in a series already are never suggested for another one.
- Groups of two are not offered as a new series: there would be about 45, mostly two shots of one moment.
- Making a series of what is left after somebody unticks photos needs at least two.
- The clue of a shared "Album: …" tag was tried and left out: it is a habit of this family and hardly helps (4 photos).
- The limits and weights stay in the code, not in Settings.
- Wording and names of functions and files are open.
