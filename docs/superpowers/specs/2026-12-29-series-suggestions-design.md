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
- The present message "Photos changed" with *Undo* takes the whole step back, declined ones included.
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

- *Make a series* opens the present window for a new series with the ticked photos, which asks for the name. *Not a series* is remembered.
- A photo that also fits an existing series gets only suggestion 1.

After a yes or no, Review goes on as today. A photo whose suggestion was settled together with another one no longer waits.

## Rules

**Which series fits.** Similarity is the cosine of two scene fingerprints. For a photo and each series, other photos of the series only:

| Clue | Meaning | Weight |
|---|---|---|
| closest | similarity to the most similar photo | 6.4 |
| closest three | mean similarity to the three most similar (fewer: the last one repeated) | 5.5 |
| exact date | both have at least a month and they overlap: 3 for the same day, 2 within a month, otherwise 0 | 1.1 |
| date rules out | the photo has a date, and it overlaps that of no dated photo of the series | −6.0 |
| place | share of the photos of the series with the same place | 4.4 |
| other place | both have places, none the same | −1.3 |
| people | for each person on the photo, the share of photos of the series with that person; averaged | 2.3 |
| start | | −8.1 |

The sums become shares, `exp(sum)` of a series divided by 1 plus those of all series. The best one is suggested from a share of 0.5. The measurement also had a clue for a shared "Album: …" tag, weight 2.1. That is a habit of this family, so it is left out, and the weights are fitted again without it before release. An unconfirmed date or place counts like any other here, but AI suggestions that nobody confirmed do not count at all.

Two dates "overlap" when they can mean the same day. "1997" and "1998-12" do not.

**What a series agrees on.** At least two of its photos have the value, entered or confirmed by the family and not marked as uncertain, and no photo of the series has one that contradicts it. For places that means the same text (case and spaces aside). For dates the most precise value counts, if all others contain it ("1989" contains "1989-03-11"); it is offered to photos without a date or with a less precise one.

**Names of faces.** As now, plus: when the whole archive gives no name, the face is compared only with faces tagged on other photos of the same series, from a similarity of 0.40 and with a lead of 0.10 over the next person. All present rules stay: rejected names, people not alive at that time, nobody twice on a photo.

**New series.** Photos without a series, joined when their similarity is at least 0.65 and their dates do not rule each other out; a group needs three. Pairs somebody declined are not joined.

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

- With its own series hidden, each photo was compared with all series, the weights being fitted on other photos: 929 back in the right one, 8 in a wrong one, 170 without a suggestion. This flatters the result, as some series were made from the same dates and places. From pictures and the album tag alone, 552 right and 21 wrong.
- Of the 711 photos without a series, 43 get a suggestion. 20 of them were looked at, and about half seemed right.
- An earlier version let years that only touch ("1997" and Christmas 1998) count as close. Most of its suggestions were wrong, hence "date rules out".
- A series agrees on a place that 31 photos lack (8 series), and on a more precise date for 63 photos (10 series).
- Within a series, limits of 0.40 and 0.10 name 1,363 of the already named faces rightly and 40 wrongly (2.9 %), and suggest 154 unnamed ones. The present limits suggest 8 there.
- 10 possible new series, the largest with 11 photos. Of pairs that similar which are in series, 97 % share one.

## Done when

- The app's own code, on the live archive and read-only, puts at least 900 of the 1,107 photos back and at most 20 in a wrong series. If not, the owner hears the numbers before release.
- The owner has seen the suggestions for photos without a series before release.
- Tests cover: each rule above, each button with its *Undo*, a declined suggestion after a reload and for another editor, a save that fails for some photos, all three kinds of archive, and that relatives get nothing.
- With 1,800 photos the page stays usable while suggestions are worked out, also on a slow phone, and the first download of the app does not grow noticeably.
- Slovak and English texts; works on a phone.

## Builder's calls

- "Series" is one review type, not three, so that the list of types stays short.
- Photos that are in a series already are never suggested for another one.
- Groups of two are not offered as a new series: there would be about 40, mostly two shots of one moment.
- Making a series of what is left after somebody unticks photos needs at least two.
- Wording and names of functions and files are open.
