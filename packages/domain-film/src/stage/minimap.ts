import type { MinimapRenderer } from '@directorcraft/surface';
import { filmState } from '../film';
import { scenePlayer } from '../player';
import { FLOOR, MARK_IDS, positionAt } from '../shot';

/** Top-down tactical minimap of the stage: marks, performers at the current shot time, selection. Theme from CSS variables only. */
export const filmMinimap: MinimapRenderer = (canvas, view, ctx) => {
  const g = canvas.getContext('2d');
  if (!g) return;
  const cs = getComputedStyle(canvas);
  const v = (n: string, fb: string) => cs.getPropertyValue(n).trim() || fb;
  const W = canvas.width;
  const H = canvas.height;
  // stage ground is 40 x 30 world units centred on the origin
  const sx = W / 40;
  const sy = H / 30;
  const P = (x: number, y: number): [number, number] => [W / 2 + x * sx, H / 2 + y * sy];
  g.clearRect(0, 0, W, H);
  g.fillStyle = v('--dc-world-ground', '#2b2f36');
  g.fillRect(0, 0, W, H);
  g.strokeStyle = v('--dc-world-grid', '#3d434d');
  g.lineWidth = 1;
  for (let i = 0; i <= 40; i += 5) {
    g.beginPath();
    g.moveTo(i * sx, 0);
    g.lineTo(i * sx, H);
    g.stroke();
  }
  // the stage floor: performers and marks live inside it
  const [fx0, fy0] = P(FLOOR.x0, FLOOR.y0);
  const [fx1, fy1] = P(FLOOR.x1, FLOOR.y1);
  g.strokeStyle = v('--dc-panel-edge', '#4a505b');
  g.setLineDash([3, 2]);
  g.strokeRect(fx0, fy0, fx1 - fx0, fy1 - fy0);
  g.setLineDash([]);
  const s = filmState(view);
  g.font = '9px system-ui, sans-serif';
  for (const id of MARK_IDS) {
    const [x, y] = P(s.marks[id].x, s.marks[id].y);
    g.strokeStyle = v('--dc-text-dim', '#b9c0cc');
    g.beginPath();
    g.arc(x, y, 5, 0, Math.PI * 2);
    g.stroke();
    g.fillStyle = v('--dc-text', '#e8eaed');
    g.fillText(id, x - 3, y + 3);
  }
  g.fillStyle = v('--dc-text-dim', '#b9c0cc');
  g.fillText('Stage map', 4, 10);
  const sel = new Set(ctx.selection);
  for (const id of s.performerIds) {
    const p = positionAt(s.cues[id] ?? [], scenePlayer.time());
    const [x, y] = P(p.x, p.y);
    g.fillStyle = v('--dc-accent', '#6aa8ff');
    g.beginPath();
    g.arc(x, y, 3, 0, Math.PI * 2);
    g.fill();
    // name next to the dot (first word), so every performer can be found on the map
    g.fillStyle = v('--dc-text', '#e8eaed');
    g.fillText(((view.entity(id)?.label ?? id).split(/[\s(]+/)[0] ?? id).slice(0, 8), x + 5, y - 4);
    if (sel.has(id)) {
      g.strokeStyle = v('--dc-select', '#5fe08a');
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, y, 6, 0, Math.PI * 2);
      g.stroke();
    }
  }
};
