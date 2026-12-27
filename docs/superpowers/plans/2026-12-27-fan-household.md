# Fan chart household Implementation Plan

**Goal:** children in the center of the fan chart, the couple around them, then the ancestors of both.

**Architecture:** `layoutFamilyFan` stays pure and returns center cells (`core`) beside ring `segments`. Generation 0 is the couple's ring, 1 is parents, so ancestor rules keep their numbers. The component, legend and arrow keys read that layout.

**Spec:** `docs/superpowers/specs/2026-12-27-fan-household-design.md`

## Global Constraints
- English and Slovak texts; no new dependencies; first download stays under the 420 KB test limit.

## Review Focus
- Children without a known spouse: the parent fills the whole ring.
- A couple without children: both in the center, aligned with their ancestors.
- Many children: every one keeps a cell inside the circle.
- One side with far more ancestors: the other keeps a third.
- A loop in broken data: the layout still ends.

### Task 1: Layout (`utils/familyFan.ts`, `tests/family-fan.spec.mjs`)
**Produces:** `FanCell { personId, startAngle, endAngle, path, center }`, `FanLayout.core: FanCell[]`, `FanSegment.generation` 0 for the couple, `FanLineage` with 4–7 and `spouse-paternal` / `spouse-maternal`.
- [ ] Failing tests for the behaviour and the five lines above; implement; pass; commit

### Task 2: Drawing, legend, hint (`components/FamilyFan.tsx`, `FamilyTree.tsx`, `FamilyTree.css`, `utils/translations.ts`)
- [ ] Browser test: spouse and children selectable, eight lines in the legend, "?" on the spouse's side; implement; pass; commit

### Task 3: Arrow keys (`utils/familyNavigation.ts`, `tests/search-and-keyboard.spec.mjs`)
**Produces:** `fanNeighbour(layout, rootId, id, direction)`, unchanged signature.
- [ ] Test: up from a child leads to the starting person, down leads back, sideways to the spouse or sibling; implement; pass; commit

### Task 4: Verify
- [ ] Type check, build, family-tree and keyboard specs, full suite, look at it on desktop, phone and in dark theme
