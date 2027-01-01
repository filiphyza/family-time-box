# Unsure suggestions

Approved in chat on 2027-01-01.

**Why:** an estimate ("about 1975", "maybe Senica", "maybe this person") must not turn into an exact-looking fact when it is accepted.

## Behaviour

- **Connector:** date, place and face suggestions can be marked as unsure. Claude can also add or remove the mark on its own waiting suggestions. Reading a photo says which suggestions are unsure; a suggestion is never reported as something the family is unsure about.
- **Editor and review:** an unsure suggestion shows its badge plus "Unconfirmed", with two ways to accept it: **Confirm as unsure** (the value stays marked, "1975 (?)") and **It's certain** (no mark). One without doubt keeps its single button. What was confirmed as unsure does not come back in the same review; it does in a later one, under unconfirmed details.
- **Relatives:** "Suggest a correction" has "I'm not sure" for the date, the place and the person. An editor gets the same two buttons.

## Approaches

1. **The existing `unconfirmed` mark beside the suggestion** (chosen). Places and people read from files are stored so already, and the gallery, viewer, downloads and face matching understand it. No migration.
2. A flag inside the suggestion (`aiMetadata.date.unsure`). Two places would say the same, and the file's suggestions would need changing.
3. "About 1975" as a new kind of date. Touches every place that reads dates; not asked for.

Relatives' suggestions are records of their own, so they get an optional `unsure: true`. The Firestore rules must allow it before the app that sends it is published.

## Rules

- Somebody the family already named on the photo is not made unsure by a suggestion for their face.
- Replacing or withdrawing a suggestion takes its mark with it. So does typing another date or place over it.
- Left out: descriptions, family-tree dates, new kinds of dates.
