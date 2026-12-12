import { beforeEach, describe, expect, it, vi } from "vitest";

const { createNodePhotonImages } = vi.hoisted(() => ({ createNodePhotonImages: vi.fn() }));

vi.mock("@earendil-works/pi-durable/images/node", () => ({ createNodePhotonImages }));

beforeEach(() => {
  vi.resetModules();
  createNodePhotonImages.mockReset();
});

describe("subagentImages", () => {
  it("starts one Photon processor per process and hands it to every caller", async () => {
    const processor = { prepare: vi.fn() };
    createNodePhotonImages.mockResolvedValue(processor);
    const { subagentImages } = await import("../src/runner/subagent-images.js");

    expect(await subagentImages()).toBe(processor);
    expect(await subagentImages()).toBe(processor);
    expect(createNodePhotonImages).toHaveBeenCalledTimes(1);
  });

  it("resolves to no processor when Photon cannot load, leaving read as it was", async () => {
    createNodePhotonImages.mockRejectedValue(new Error("no wasm"));
    const { subagentImages } = await import("../src/runner/subagent-images.js");

    await expect(subagentImages()).resolves.toBeUndefined();
  });
});
