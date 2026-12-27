# Dragging photos into and out of a series

**Why:** putting a photo in a series takes a selection, a dialog and a choice. With a mouse it should be one movement.

**Behaviour** (edit mode and "Group photo series" on; mouse or trackpad only)
- Drag a photo onto a series in the gallery: it joins that series. A photo of another series moves.
- While dragging, a bar at the bottom shows the series closest in date to the grabbed photo, "New series", and "Take out of the series" first when a dragged photo is in one.
- Drop a photo on another photo of the gallery, or on "New series": the "Add to series" window opens with those photos, to give the new series a name. Inside an open series only the bar does this. (Added at the user's request.)
- Dragging a selected photo moves all selected photos.
- The page scrolls when the pointer nears its top, or the edge above the bar. Escape, or letting go elsewhere, cancels.
- Afterwards the usual "Photos changed / Undo" message. When saving stops halfway, the message says how many are left and can try again.

**Not included:** touch (press and hold is the browser's image menu; Select does the same), dragging whole series.

**Approaches**
- Drop only on visible series and on "back to all photos": simple, but the gallery is dozens of screens long.
- With a bar of nearby series: reaches distant series and gives a clear way out. **Chosen by the user.**

**Builder's call:** pointer events, not HTML drag and drop, which is unreliable on buttons and would also start on touch.
