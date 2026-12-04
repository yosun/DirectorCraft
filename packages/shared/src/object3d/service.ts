/**
 * The 3D-object service contract. A vertical that wants generated 3D objects (text to 3D, picture to 3D) takes an `ObjectService` in its
 * `register*()` options and never learns who makes them. The host composes a real one (apps/host builds the fal.ai one from
 * `@directorcraft/addon-art`). A vertical without one still imports, loads and shapes objects; its Create buttons say why they cannot run.
 *
 * Two kinds of object: a `mesh` (triangles with materials: GLB, glTF, OBJ, STL, mesh PLY) and a `splat` (3D Gaussian splats: a 3DGS PLY or a
 * `.splat` file). Pure types: no React, no DOM, no timers, no network. `generate` is always a person's act (a button), never something that
 * happens on mount, on replay or on reload.
 */
import type { ImageAccess, ImageStore } from '../image/service';

export type ObjectKind = 'mesh' | 'splat';
export const OBJECT_KIND_LABEL: Readonly<Record<ObjectKind, string>> = { mesh: 'Mesh', splat: 'Splat' };

/** `ply-points`: a PLY with vertices and colours but no faces and no splat fields; drawn as a point cloud (a mesh-kind object). */
export type ObjectFormat = 'glb' | 'gltf' | 'obj' | 'stl' | 'ply-mesh' | 'ply-points' | 'ply-splat' | 'splat';
export const OBJECT_FORMAT_LABEL: Readonly<Record<ObjectFormat, string>> = {
  glb: 'GLB (binary glTF)',
  gltf: 'glTF (self-contained)',
  obj: 'OBJ',
  stl: 'STL',
  'ply-mesh': 'PLY mesh',
  'ply-points': 'PLY point cloud',
  'ply-splat': 'Gaussian splat (PLY)',
  splat: 'Gaussian splat (.splat)',
};
export const KIND_OF_FORMAT: Readonly<Record<ObjectFormat, ObjectKind>> = {
  glb: 'mesh',
  gltf: 'mesh',
  obj: 'mesh',
  stl: 'mesh',
  'ply-mesh': 'mesh',
  'ply-points': 'mesh',
  'ply-splat': 'splat',
  splat: 'splat',
};

/**
 * How an object is made from words or a picture. Splats are the default: image-to-splat models answer in seconds.
 * - `text-splat`: a description becomes a picture, and the picture becomes a splat.
 * - `image`: a picture of one object becomes a splat. `prompt` is optional (it names the object in the library).
 * - `image-cutout`: one object is picked out of a busier picture by name (`prompt`, e.g. "chair") and becomes a splat and a mesh.
 * - `text-mesh`: a description becomes a textured mesh (slower; for when a mesh is needed).
 * Journals written before `image-cutout` existed keep `image` and `text-splat` as sources; they still read as "AI generated".
 */
export type ObjectRoute = 'text-splat' | 'image' | 'image-cutout' | 'text-mesh';

export interface ObjectImageInput {
  readonly bytes: Uint8Array;
  readonly type: 'image/png' | 'image/jpeg' | 'image/webp';
}

export interface ObjectGenRequest {
  readonly route: ObjectRoute;
  /** The description (text routes), or the object to cut out of the picture (image route). */
  readonly prompt: string;
  /** Required for the picture routes, ignored otherwise. */
  readonly image?: ObjectImageInput | undefined;
  /** Picture routes: true for a photograph, false (default) for a render or a generated picture. Models frame the two differently. */
  readonly photo?: boolean | undefined;
  /** Which of the route's `choices` makes it (e.g. a splat model), when the route offers a choice. Default: the first. */
  readonly choice?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Plain-words progress ("waiting in the queue", "building the mesh", "downloading"). */
  readonly onStatus?: ((words: string) => void) | undefined;
}

export interface GeneratedObjectFile {
  readonly kind: ObjectKind;
  readonly format: ObjectFormat;
  readonly bytes: Uint8Array;
  /** A file name for the library and for downloads, e.g. "chair.glb". */
  readonly fileName: string;
}

export interface ObjectGenResult {
  /** At least one file. The image routes may return both a splat and a mesh of the same object. */
  readonly files: readonly GeneratedObjectFile[];
  /** Model ids that made it, e.g. "fal-ai/sam-3/3d-objects". */
  readonly model: string;
  /** Estimated dollars for the whole route (the provider's real charge can differ). */
  readonly costUsd: number;
  /** The picture the object was made from (text-splat), or the model's thumbnail, when there is one. PNG or JPEG bytes. */
  readonly preview?: Uint8Array | undefined;
}

/** What one route does, shown beside its button before anything is spent. */
export interface ObjectRouteInfo {
  readonly route: ObjectRoute;
  /** Button text, e.g. "Text to 3D mesh". */
  readonly label: string;
  /** Who makes it, e.g. "Hunyuan 3D 3.1 Pro (fal.ai)". */
  readonly modelLabel: string;
  /** What comes back. */
  readonly output: readonly ObjectKind[];
  /** Estimated dollars for one run. */
  readonly estimateUsd: number;
  /** About how long one run takes, in seconds (shown as "about 2 minutes"). */
  readonly typicalSeconds: number;
  /** One sentence about the route ("Best for a single object on a plain background."). */
  readonly note: string;
  /**
   * Set when the route starts from a picture the service draws (an intermediary model). The person sees that picture, may have it
   * checked and fixed, and must approve it before `generate` runs: `generate` then takes the approved picture as `image` and refuses
   * without one. `estimateUsd` above covers the 3D step only; this is the drawing.
   */
  readonly draft?: { readonly modelLabel: string; readonly estimateUsd: number; readonly typicalSeconds: number } | undefined;
  /** Models the person may pick for the 3D step, first is the default. `estimateUsd` and `typicalSeconds` above are the first one's. */
  readonly choices?: readonly ObjectChoice[] | undefined;
  /** Keys (`ObjectService.keys` ids) this route needs. */
  readonly keys: readonly string[];
}

export interface ObjectChoice {
  readonly id: string;
  readonly label: string;
  readonly estimateUsd: number;
  readonly typicalSeconds: number;
  readonly note: string;
}

/** One credential the person brings (bring your own key). The page keeps it in memory, and in this browser only when asked. */
export interface ObjectKeySlot {
  readonly id: string;
  /** "AI3D key", "Meta Model API key". */
  readonly label: string;
  /** What it is used for, one sentence ("Draws the picture and makes the splat."). */
  readonly purpose: string;
  /** Where to get one. */
  readonly getUrl: string;
  access(): ImageAccess;
  /** Returns a plain-words problem, or null. */
  saveKey(key: string, remember: boolean): string | null;
  forgetKey(): void;
}

/** A picture drawn for a route with a `draft` step, waiting for the person's approval. */
export interface PictureDraft {
  readonly bytes: Uint8Array;
  readonly type: ObjectImageInput['type'];
  /** The words it was drawn (or fixed) from. */
  readonly prompt: string;
  /** "Sana Sprint (AI3D)", or the fixer's model label. */
  readonly modelLabel: string;
  readonly costUsd: number;
}

/** A vision model's opinion of a picture as input for picture-to-3D. Advice only: the person decides. */
export interface PictureCheck {
  readonly ok: boolean;
  /** Plain words, each one problem ("The legs are cut off at the bottom edge."). */
  readonly problems: readonly string[];
  /** A suggested instruction for a fixer, when the picture is not ok. */
  readonly fix?: string | undefined;
  readonly modelLabel: string;
  readonly costUsd: number;
}

/** A model that can redraw a picture from an instruction ("fix it"). */
export interface PictureFixer {
  readonly id: string;
  readonly label: string;
  readonly modelLabel: string;
  readonly estimateUsd: number;
  /** Key id it needs. */
  readonly key: string;
}

export interface DraftRequest {
  readonly route: ObjectRoute;
  readonly prompt: string;
  readonly signal?: AbortSignal | undefined;
  readonly onStatus?: ((words: string) => void) | undefined;
}

export interface ObjectService {
  /** Label carried by every generated object (status honesty), e.g. "AI generated (fal.ai)". */
  readonly sourceLabel: string;
  /** One sentence shown above the routes (for example who pays and the daily limits), or undefined. */
  readonly notice?: string | undefined;
  readonly routes: readonly ObjectRouteInfo[];
  /** Every key the routes, the checker and the fixers may need. */
  readonly keys: readonly ObjectKeySlot[];
  /** Where object files are kept (the host uses IndexedDB). Imported and generated files alike. */
  readonly store: ImageStore;
  /** Called when a key changes. */
  subscribe(fn: () => void): () => void;
  /** Draw the intermediary picture of a route with a `draft` step. */
  drawPicture?(req: DraftRequest): Promise<PictureDraft>;
  /** Who checks pictures, or null when no checker is set up. */
  readonly checker?: { readonly modelLabel: string; readonly estimateUsd: number; readonly key: string } | null;
  checkPicture?(o: { image: ObjectImageInput; prompt: string; signal?: AbortSignal | undefined }): Promise<PictureCheck>;
  readonly fixers?: readonly PictureFixer[];
  fixPicture?(o: { image: ObjectImageInput; prompt: string; instruction: string; fixer: string; signal?: AbortSignal | undefined; onStatus?: ((words: string) => void) | undefined }): Promise<PictureDraft>;
  /** Plain words when this page cannot reach the provider (its security policy blocks it), else null. Calls nothing outside the page. */
  blockedReason(): Promise<string | null>;
  /** Make one object. Rejects with an Error whose message is plain words (never the key). */
  generate(req: ObjectGenRequest): Promise<ObjectGenResult>;
}
