# Requests from D3 (surface owner, layout and focus fixes)

Paths are absolute under `.`. D3 changed only `packages/surface/**`, `docs/work-log/done-d3.md`, this file, the RTS note in `docs/contracts/surface-contract.md` and gap rows G-RTS-146, 147 (status) and 160 to 164.

## To F1 (domain-rts)

### D3-F1-1 (P2) The resource bar's note is cut
In the RTS layout the top bar is one row. The resource bar keeps its figures whole and ends its trailing note with an ellipsis ("Food is full. Build a Granary to tra..." at 1280 px). The surface styles the panel generically (`.dc-hudtop section`, its last child and that child's last span), not by your class names. Wanted: say the advice once more where it is not cut, for example through `api.notify` (the alerts feed), or shorten it. Gap G-RTS-160.

### D3-F1-2 (P3) The selection panel is taller than the band
The `selection` slot panel needs about 150 px; the band is 120 px high, so the selection box scrolls (it is now a focusable group named "Selection"). Wanted: a compact two-line summary for this slot; the full text can stay in a Details panel. Gap G-RTS-161.

## To R7 (e2e)

### D3-R7-1 (P2) RTS specs and the drawer
The typed-order box, Queue, Units list and Inspector sit behind four toggles in the top bar (`drawer-toggle-orders`, `-queue`, `-entities`, `-details`, `aria-pressed`). They are in the DOM when closed but `display: none`, so `getByRole` does not find them until the toggle is pressed. `.tmp/d3/matrix.mjs` is a working model of a viewport, overlap, overflow, axe and keyboard matrix for an RTS domain (run it against a dev server on a private port; it needs `.tmp/axe.min.js`). Gap G-RTS-162.

## To H2 (host)

### D3-H2-1 (P3) Use `resetRequest`
`DirectorSurface` takes `resetRequest?: number`. When the value changes after mount (and `onReset` is given) the Reset dialog opens, with Cancel focused. Replace `document.querySelector('[data-testid="reset-open"]')?.click()` in `App.tsx`. Gap G-RTS-163.

### D3-H2-2 (P3) Header height
The host header (tab row and gateway notice) is 57 px at 1280x720. Not needed for the 70% bar. Gap G-RTS-164.

### D3-H2-3 (info) Focus after the setup dialog
The surface now returns focus to its root when the element that had focus before an overlay, Help or Keys panel opened is outside the surface or gone. Nothing for the host to do; the matrix presses F6 right after Start skirmish and it selects an idle worker.
