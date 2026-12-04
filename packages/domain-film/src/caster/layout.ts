/**
 * Who stands where in the director camera's picture (pure, headless): each performer's box in the frame, where in the frame it is,
 * which way it faces, and what it is doing. The Character Caster numbers the figures from this, draws the numbered boxes into the
 * markup image, and writes the prompt that tells the image model which design belongs to which figure.
 */
import { PerspectiveCamera, Vector3 } from 'three';
import { POSE_WORDS, describeLook, type Look, type Pose } from '../cast';
import { motionAt, positionAt, type FilmState } from '../shot';

export const FRAME_W = 1920;
export const FRAME_H = 1080;
/** The director camera's lens (matches the inset canvas and its export). */
export const DIRECTOR_FOV = 46;
export const AIM_HEIGHT = 1;
/** Height of a standing performer in stage units (TARGET_HEIGHT in stage/figure.ts). */
export const FIGURE_HEIGHT = 2;

export interface Rig {
  readonly x: number;
  readonly z: number;
  readonly height: number;
  readonly targetX: number;
  readonly targetZ: number;
}

export interface FrameFigure {
  /** 1-based number, left to right across the frame. */
  readonly n: number;
  readonly id: string;
  readonly name: string;
  /** Box in frame pixels (FRAME_W x FRAME_H), clipped to the frame. */
  readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly where: string;
  readonly facing: string;
  readonly action: string;
  readonly look: Look;
}

const POSE_HEIGHT: Partial<Record<Pose, number>> = { sitting: 0.7, fallen: 0.32, jump: 1.08 };

export function directorCamera(rig: Rig): PerspectiveCamera {
  const cam = new PerspectiveCamera(DIRECTOR_FOV, FRAME_W / FRAME_H, 0.1, 200);
  cam.position.set(rig.x, rig.height, rig.z);
  cam.lookAt(new Vector3(rig.targetX, AIM_HEIGHT, rig.targetZ));
  cam.updateMatrixWorld(true);
  return cam;
}

function project(cam: PerspectiveCamera, p: Vector3): { x: number; y: number; front: boolean } {
  const front = p.clone().applyMatrix4(cam.matrixWorldInverse).z < 0;
  const n = p.clone().project(cam);
  return { x: ((n.x + 1) / 2) * FRAME_W, y: ((1 - n.y) / 2) * FRAME_H, front };
}

function facingWords(heading: number, rig: Rig): string {
  const fx = rig.targetX - rig.x;
  const fz = rig.targetZ - rig.z;
  const len = Math.hypot(fx, fz) || 1;
  const f = { x: fx / len, z: fz / len };
  const face = { x: Math.sin(heading), z: Math.cos(heading) };
  const toward = -(face.x * f.x + face.z * f.z);
  if (toward > 0.7) return 'facing the camera';
  if (toward < -0.7) return 'facing away from the camera';
  const right = face.x * -f.z + face.z * f.x;
  const side = right > 0 ? 'frame right' : 'frame left';
  return toward > 0.2 ? `turned three-quarters toward the camera, looking to ${side}` : toward < -0.2 ? `turned mostly away, toward ${side}` : `in profile, facing ${side}`;
}

function whereWords(cx: number, h: number): string {
  const col = cx < FRAME_W / 3 ? 'left third' : cx > (2 * FRAME_W) / 3 ? 'right third' : 'centre';
  const depth = h > FRAME_H * 0.55 ? 'foreground' : h > FRAME_H * 0.28 ? 'middle ground' : 'background';
  return `${col} of the frame, ${depth}`;
}

/**
 * Figures visible in the director camera at shot time `t`, numbered left to right. A figure counts as in frame when any part of its
 * box is inside the picture and it is in front of the camera.
 */
export function frameFigures(o: { state: FilmState; rig: Rig; t: number; nameOf: (id: string) => string; lookOf: (id: string) => Look }): FrameFigure[] {
  const cam = directorCamera(o.rig);
  const found: Omit<FrameFigure, 'n'>[] = [];
  for (const id of o.state.performerIds) {
    const cues = o.state.cues[id];
    if (!cues?.length) continue;
    const pos = positionAt(cues, o.t);
    const m = motionAt(cues, o.t);
    const look = o.lookOf(id);
    const tall = FIGURE_HEIGHT * (m.moving ? 1 : (POSE_HEIGHT[look.pose] ?? 1));
    const foot = project(cam, new Vector3(pos.x, 0, pos.y));
    const head = project(cam, new Vector3(pos.x, tall, pos.y));
    if (!foot.front || !head.front) continue;
    const h = Math.abs(foot.y - head.y);
    const w = h * (look.pose === 'fallen' && !m.moving ? 2.2 : 0.42);
    const x0 = (foot.x + head.x) / 2 - w / 2;
    const y0 = Math.min(foot.y, head.y);
    const bx = Math.max(0, x0);
    const by = Math.max(0, y0);
    const bw = Math.min(FRAME_W, x0 + w) - bx;
    const bh = Math.min(FRAME_H, y0 + h) - by;
    if (bw <= 2 || bh <= 2) continue;
    found.push({
      id,
      name: o.nameOf(id),
      box: { x: Math.round(bx), y: Math.round(by), w: Math.round(bw), h: Math.round(bh) },
      where: whereWords(x0 + w / 2, h),
      facing: facingWords(m.heading, o.rig),
      action: m.moving ? 'walking' : POSE_WORDS[look.pose],
      look,
    });
  }
  return found.sort((a, b) => a.box.x + a.box.w / 2 - (b.box.x + b.box.w / 2) || a.id.localeCompare(b.id)).map((f, i) => ({ ...f, n: i + 1 }));
}

// ------------------------------------------------------------------ prompts

export const STYLE_PRESETS = [
  { id: 'animated', label: 'Animated feature', words: 'a stylized 3D animated feature film look, appealing proportions, soft cinematic lighting' },
  { id: 'graphic', label: 'Graphic novel', words: 'a graphic novel illustration, bold ink lines and flat colour' },
  { id: 'painterly', label: 'Painterly concept art', words: 'painterly film concept art with visible brush strokes' },
  { id: 'anime', label: 'Anime film', words: 'an anime feature film look with clean cel shading' },
  { id: 'live', label: 'Live action', words: 'a photoreal live-action film still, natural skin texture, 35mm film grain' },
] as const;
export type StyleId = (typeof STYLE_PRESETS)[number]['id'];
export const MAX_STYLE = 300;
export const MAX_SCENE = 400;

export function styleWords(id: StyleId, custom: string): string {
  const preset = STYLE_PRESETS.find((s) => s.id === id)?.words ?? STYLE_PRESETS[0].words;
  const extra = custom.trim();
  return extra ? `${preset}; ${extra}` : preset;
}

/** Prompt for one character design. Image 1 is the fitting-room render of the performer's mannequin. */
export function characterPrompt(o: { name: string; look: Look; style: string }): string {
  return [
    `Character design for a film: ${o.name}.`,
    'Image 1 is a plain 3D mannequin. Use it only for the character\'s colours, hair, headwear and pose, not for the art style or the face.',
    `Draw ${o.name} in ${o.style}. ${o.name} has ${describeLook(o.look)}.`,
    `Full body from head to toe, ${POSE_WORDS[o.look.pose]}, facing the viewer, centred, on a plain light grey studio background.`,
    'Exactly one character. No text, no labels, no border, no turnaround sheet.',
  ].join('\n');
}

/**
 * Prompt for the first frame. Image 1 is the director camera's blocking render; images 2.. are the designs of the figures that have
 * one, in figure order. The markup (when sent) draws box n around figure n.
 */
export function firstFramePrompt(o: { figures: readonly FrameFigure[]; designed: ReadonlySet<string>; style: string; scene: string; markup: boolean }): { prompt: string; designOrder: string[] } {
  const designOrder = o.figures.filter((f) => o.designed.has(f.id)).map((f) => f.id);
  const lines = [
    `The first frame of a film shot, in ${o.style}. 16:9.`,
    "Image 1 is a rough 3D blocking render from the director's camera. Keep its camera position, angle, lens and framing exactly, and keep every figure where it is: same place in the frame, same size, same facing, same pose.",
    o.markup ? 'The markup over image 1 draws a numbered box around each figure. Use the numbers only to tell the figures apart; draw no boxes or numbers.' : 'The figures are listed from left to right across the frame.',
    o.scene.trim() ? `The set: ${o.scene.trim()}. Replace the grey studio stage with this set, keeping the floor where it is.` : 'Keep the set a film studio stage, finished and lit.',
    'Remove the coloured floor tape marks. Replace each mannequin with its character:',
  ];
  for (const f of o.figures) {
    const img = designOrder.indexOf(f.id);
    const who = img >= 0 ? `looks exactly like the character in image ${img + 2} (same face, hair, clothes and colours)` : `has ${describeLook(f.look)}`;
    lines.push(`${f.n}. ${f.name}, in the ${f.where}, ${f.facing}, ${f.action}. ${f.name} ${who}.`);
  }
  if (!o.figures.length) lines.push('(No performer is in frame.)');
  lines.push(`Exactly ${o.figures.length} ${o.figures.length === 1 ? 'person' : 'people'} in the frame. No text, no boxes, no numbers, no watermark.`);
  return { prompt: lines.join('\n'), designOrder };
}
