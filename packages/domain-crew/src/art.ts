/** Original inline SVG art. `currentColor` only: the host theme decides colour, nothing is hard-coded. */
const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const n = (v: number): string => String(Math.round(v * 100) / 100);

/** Proportions of the Crew ghost, in units of `r`: a plump bean with a round dome, soft bottom corners and two black pill eyes. No outline. */
export const GHOST = { halfWidth: 0.75, top: -0.95, bottom: 0.8, corner: 0.3, eyeX: 0.27, eyeY: -0.12, eyeRx: 0.1, eyeRy: 0.2 } as const;

/** Filled outline of the ghost centred on (cx, cy). Original drawing in the spirit of the Kiro Crew mascot, not a copy of its artwork. */
export function ghostPath(cx: number, cy: number, r: number): string {
  const w = GHOST.halfWidth * r;
  const rc = GHOST.corner * r;
  const top = cy + GHOST.top * r;
  const bottom = cy + GHOST.bottom * r;
  return `M${n(cx - w)} ${n(bottom - rc)}V${n(top + w)}A${n(w)} ${n(w)} 0 0 1 ${n(cx + w)} ${n(top + w)}V${n(bottom - rc)}Q${n(cx + w)} ${n(bottom)} ${n(cx + w - rc)} ${n(bottom)}H${n(cx - w + rc)}Q${n(cx - w)} ${n(bottom)} ${n(cx - w)} ${n(bottom - rc)}Z`;
}

const eye = (cx: number, cy: number, r: number, side: -1 | 1) => `<ellipse cx="${n(cx + side * GHOST.eyeX * r)}" cy="${n(cy + GHOST.eyeY * r)}" rx="${n(GHOST.eyeRx * r)}" ry="${n(GHOST.eyeRy * r)}" fill="#000" stroke="none"/>`;

/** Palette, portrait and inspector art for a Kiro Crew agent: a solid ghost whose eyes are cut out, so it takes the panel colour behind it. */
export const WORKER_ART = svg(`<mask id="dc-crew-ghost-eyes"><rect width="64" height="64" fill="#fff" stroke="none"/>${eye(32, 34, 28, -1)}${eye(32, 34, 28, 1)}</mask><path d="${ghostPath(32, 34, 28)}" fill="currentColor" stroke="none" mask="url(#dc-crew-ghost-eyes)"/>`);
/** Report objective and documents: a page outline with text lines and a small solid ghost. */
export const OBJECTIVE_ART = svg(`<rect x="12" y="6" width="40" height="52" rx="8"/><path d="M20 18h24M20 27h24"/><mask id="dc-crew-doc-eyes"><rect width="64" height="64" fill="#fff" stroke="none"/>${eye(32, 43, 11, -1)}${eye(32, 43, 11, 1)}</mask><path d="${ghostPath(32, 43, 11)}" fill="currentColor" stroke="none" mask="url(#dc-crew-doc-eyes)"/>`);
