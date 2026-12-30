# Finding photos with missing details

**Why:** filters only find photos that have a value, so the gaps (no date, no place, no one tagged) cannot be listed and filled in.

**What:** a "Missing details" button in the filters of the Photos page opens three checkboxes: No date, No place, No one tagged.

- Several ticked: photos missing *any* of them. Together with other filters they narrow each other, so "No date" with a year range finds nothing.
- No date means no year is known, as in the year range. Unconfirmed and AI-suggested values count as filled in: the review covers them.
- A completed photo leaves the list; Previous/Next keep going through the photos the reader started with (as with every filter).
- Address: `missing=date,place,person`. "Reset all filters" clears it. Photos only; documents have no such filter. For every role.
- On a computer the button is an icon with a tooltip, because the Slovak toolbar has no spare width at 1280 px.

**Approaches:** (1) one button, chosen: "any of them" is possible and dates have a place. (2) "No place" / "No one tagged" inside the existing lists: no new button, but ticking both would mean "missing both", and dates have no list.

**Limit:** "No one tagged" also lists photos with no people in them; the app cannot tell them apart.
