# @directorcraft/shared

Small, dependency-free helpers that any DirectorCraft vertical (domain package, addon or widget) may use. It imports no other
workspace package, no React and no Three.js, and nothing here starts a timer or touches the DOM at import time, so it loads in a
headless test.

Add a helper here when two verticals need it. Keep a helper out of here when only one does, or when it knows a domain.

## Contents

| Folder | What | Environment |
| --- | --- | --- |
| `src/mp4/muxer.ts` | `Mp4Muxer`: writes H.264 samples into a fast-start MP4 file (no ffmpeg, no CDN). | any (pure bytes) |
| `src/image/service.ts` | `ImageService` (the picture-drawing contract), `scopeImageStore`, `memoryImageStore`. See `docs/image-service.md`. | any |
| `src/csp.ts` | `connectAllows`, `pagePolicies`: ask a Content-Security-Policy whether the page may connect to an address. | any (the page header read uses `fetch`) |
| `src/mp4/encode.ts` | `encodeMp4`, `isMp4EncodingSupported`: renders frames one at a time through the browser's WebCodecs `VideoEncoder` and muxes them. | browser (Chrome, Edge, recent Safari) |

## Using the movie export

```ts
import { encodeMp4, isMp4EncodingSupported } from '@directorcraft/shared';

if (await isMp4EncodingSupported(1920, 1080, 30)) {
  const blob = await encodeMp4({
    width: 1920, height: 1080, fps: 30, frames: 121,
    renderFrame: async (index, seconds) => { /* draw the frame, return a canvas */ return canvas; },
    onProgress: (done, total) => {},
    signal, // optional AbortSignal
  });
}
```

`renderFrame` is called in order and awaited, so the render is deterministic and independent of real time.
