/** Original inline SVG art. `currentColor` only: the host theme decides colour, nothing is hard-coded. */
const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const WORKER_ART = svg('<circle cx="32" cy="20" r="10"/><path d="M14 56c0-12 8-20 18-20s18 8 18 20z"/><path d="M27 18h2M35 18h2"/>');
export const OBJECTIVE_ART = svg('<rect x="12" y="8" width="40" height="48" rx="4"/><path d="M20 22h24M20 32h24M20 42h14"/>');
