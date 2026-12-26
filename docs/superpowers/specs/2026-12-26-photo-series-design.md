# Photo series: design

**Why:** a wedding, trip or Christmas should take up one tile in Photos, so that big events do not bury single photos.

**Approaches**
- *Detect from date and place:* no data entry, but wrong in this archive: one year and town can hold several weddings, one trip can span several places, and many dates are only a year. Rejected.
- *Only by hand:* exact, but about 1,600 photos to sort.
- *Stored series, prefilled from a drafted list the family checks:* **chosen by the owner.**

**Behaviour**
- Setting "Group photo series", off by default, per device (like "Show places"). Off: the gallery looks as before and series are kept.
- Tile: a stack like a document with several pages: cover, name, dates, photo count, placed where its first photo is in the chosen sort order.
- Opening it shows only its photos, with a way back to the same place. Previous/next, Play and Review stay within the open series; outside, Play and Review go through every photo.
- Select, then "Add to series": new, existing, or take out. "Edit series": name, cover, dissolve. All can be undone. Photos are never deleted; a photo is in one series at most.
- Search and filters: a series shows when any of its photos match, with only those photos.

**Storage:** on each photo, `series?: { id, name, cover? }`. It needs no new store, no new cloud rules, and leaves nothing behind when photos are deleted. If a rename is interrupted, the most common name counts.

**Not included:** automatic detection in the app, nested series, a photo in several series, series in the Claude connector.

**Prefill:** a separate read-only draft for the owner to check. Nothing is written to the archive before they approve it.
