/**
 * subagent-images.ts — the image processor for the subagents' read tool.
 */

import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";

let photon: Promise<ImageProcessor | undefined> | undefined;

/**
 * pi-durable's Photon processor (in a worker thread), so a subagent's read shrinks
 * an image over the model's limits (2000x2000, the byte cap) and converts BMP, as
 * the main agent's read does, instead of refusing it. One per process, started on
 * first use; `undefined` when Photon cannot load, which leaves read as it was.
 */
export function subagentImages(): Promise<ImageProcessor | undefined> {
  photon ??= createNodePhotonImages().catch(() => undefined);
  return photon;
}
