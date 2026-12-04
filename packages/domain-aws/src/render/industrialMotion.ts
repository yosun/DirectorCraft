import { FAMILIES } from '../assets/registry';
import { shade } from './color';

type Point = readonly [number, number];
type Movement = { slide: Point } | { pivot: Point; degrees: number };
interface Mechanism {
  /** Polygon in percent of the cropped PNG. Follow the seams of the painted part. */
  readonly outline: readonly Point[];
  /** An exposed part reveals the map. An inset part reveals the inside of its housing. */
  readonly exposed?: boolean;
  readonly movement: Movement;
  readonly periodMs: number;
}

const machines: Readonly<Record<string, Mechanism>> = {
  // A rack blade rides in its guides. The gantry raises its hanging cartridge.
  'ec2:instance': { outline: [[47,46],[71,21],[85,17],[85,58],[72,64],[55,72],[46,70]], movement: { slide: [0,-4] }, periodMs: 3200 },
  'autoscaling:group': { outline: [[36,64],[45,52],[55,45],[56,61],[51,81],[41,90],[37,88]], exposed: true, movement: { slide: [0,-7] }, periodMs: 2800 },
  // The upper switch arm pivots on the hub. A target socket slides on its isolation mount.
  'elb:application-load-balancer': { outline: [[40,34],[55,10],[75,0],[100,0],[100,32],[84,32],[77,25],[65,28],[57,33],[50,40],[44,40]], exposed: true, movement: { pivot: [46,39], degrees: 8 }, periodMs: 3400 },
  'elb:target-group': { outline: [[36,73],[40,63],[45,57],[51,56],[55,62],[54,77],[47,84],[37,82]], movement: { slide: [0,4] }, periodMs: 2900 },
  'route53:alias-record': { outline: [[0,0],[46,0],[46,14],[39,17],[37,20],[39,23],[32,23],[24,21],[0,17]], exposed: true, movement: { pivot: [36,21], degrees: 11 }, periodMs: 3700 },
  'rds:db-instance': { outline: [[26,53],[33,57],[54,58],[67,54],[66,61],[55,65],[33,64],[26,61]], movement: { slide: [0,-3.5] }, periodMs: 2200 },
  's3:bucket': { outline: [[31,26],[40,22],[51,24],[53,28],[48,34],[37,35],[31,33]], movement: { slide: [2,5] }, periodMs: 3200 },
  'lambda:function': { outline: [[42,43],[45,40],[50,39],[56,42],[55,48],[53,53],[48,58],[44,51]], movement: { slide: [0,7] }, periodMs: 1700 },
  // One visible packet advances along the feeder. A drawer shifts along its guide rail.
  'sqs:queue': { outline: [[39,52],[45,47],[53,50],[53,54],[47,58],[40,58]], movement: { slide: [-5,4] }, periodMs: 2100 },
  'dynamodb:table': { outline: [[30,48],[42,44],[46,43],[76,35],[80,35],[79,46],[44,57],[33,59]], movement: { slide: [-4,1.5] }, periodMs: 3000 },
  'cloudfront:distribution': { outline: [[18,45],[25,37],[34,34],[43,37],[49,44],[52,54],[50,62],[45,72],[40,73],[38,65],[28,62],[15,63],[12,65],[12,56]], movement: { slide: [-2,4] }, periodMs: 2600 },
  'iam:role': { outline: [[56,69],[62,67],[68,76],[73,80],[84,83],[86,96],[74,96],[64,90],[60,81],[55,76]], exposed: true, movement: { pivot: [59,71], degrees: -11 }, periodMs: 3200 },
  'route53:hosted-zone': { outline: [[14,4],[20,1],[26,1],[25,8],[22,13],[17,15],[13,14],[11,11]], exposed: true, movement: { pivot: [21,14], degrees: 22 }, periodMs: 4100 },
  'ec2:security-group': { outline: [[58,62],[81,44],[83,45],[60,66]], exposed: true, movement: { pivot: [82,45], degrees: 15 }, periodMs: 4200 },
  'elb:listener': { outline: [[14,70],[19,65],[24,68],[28,67],[32,70],[34,73],[28,77],[21,76]], movement: { slide: [2,-3] }, periodMs: 2500 },
  'ec2:launch-template': { outline: [[48,31],[66,20],[82,38],[69,49],[58,54],[55,50]], movement: { slide: [-3,3] }, periodMs: 3500 },
};

interface Cutout {
  readonly chassis: HTMLCanvasElement;
  readonly part: HTMLCanvasElement;
  readonly left: number;
  readonly top: number;
}
const cutouts = new WeakMap<HTMLImageElement, Cutout>();
const recess = shade(FAMILIES.group.dark, 0.27);

function prepare(img: HTMLImageElement, spec: Mechanism): Cutout | undefined {
  const width = img.naturalWidth;
  const height = img.naturalHeight;
  if (!width || !height) return undefined;
  const xs = spec.outline.map(([x]) => x * width / 100);
  const ys = spec.outline.map(([,y]) => y * height / 100);
  const left = Math.floor(Math.min(...xs));
  const top = Math.floor(Math.min(...ys));
  const chassis = document.createElement('canvas');
  chassis.width = width;
  chassis.height = height;
  const part = document.createElement('canvas');
  part.width = Math.ceil(Math.max(...xs)) - left;
  part.height = Math.ceil(Math.max(...ys)) - top;
  const base = chassis.getContext('2d');
  const cut = part.getContext('2d');
  if (!base || !cut) return undefined;
  const path = new Path2D();
  spec.outline.forEach(([x,y], i) => {
    if (i === 0) path.moveTo(x * width / 100, y * height / 100);
    else path.lineTo(x * width / 100, y * height / 100);
  });
  path.closePath();
  cut.translate(-left, -top);
  cut.clip(path);
  cut.drawImage(img, 0, 0);
  base.drawImage(img, 0, 0);
  base.globalCompositeOperation = spec.exposed ? 'destination-out' : 'source-atop';
  base.fillStyle = recess;
  base.fill(path);
  const result = { chassis, part, left, top };
  cutouts.set(img, result);
  return result;
}

/** Draw the complete industrial machine in place. Each warm frame uses two images and no pixel reads. */
export function drawIndustrialMotion(ctx: CanvasRenderingContext2D, id: string, x: number, y: number, w: number, h: number, t: number, busy: boolean, img: HTMLImageElement): boolean {
  const spec = machines[id];
  // Zero is the renderer's frozen clock for reduced motion and the placement preview.
  if (!spec || t <= 0 || Math.max(w,h) < 24) return false;
  const layers = cutouts.get(img) ?? prepare(img, spec);
  if (!layers) return false;
  const phase = t / spec.periodMs * (busy ? 1.7 : 1) * Math.PI * 2;
  const travel = (1 - Math.cos(phase)) / 2 * (busy ? 1 : 0.68);
  ctx.drawImage(layers.chassis, x, y, w, h);
  ctx.save();
  ctx.translate(x, y);
  const motion = spec.movement;
  if ('slide' in motion) {
    ctx.translate(w * motion.slide[0] * travel / 100, h * motion.slide[1] * travel / 100);
  } else {
    const px = w * motion.pivot[0] / 100;
    const py = h * motion.pivot[1] / 100;
    ctx.translate(px, py);
    ctx.rotate(motion.degrees * Math.PI / 180 * travel);
    ctx.translate(-px, -py);
  }
  const sx = w / img.naturalWidth;
  const sy = h / img.naturalHeight;
  ctx.drawImage(layers.part, layers.left * sx, layers.top * sy, layers.part.width * sx, layers.part.height * sy);
  ctx.restore();
  return true;
}
