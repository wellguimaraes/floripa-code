import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";

import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import {
  wrapExpandedImageIndex,
  attachVideoThumbnail,
  buildAttachmentVideoPreview,
  buildExpandedImagePreview,
  resolveMarkdownMediaPreview,
} from "./ExpandedImagePreview";

describe("resolveMarkdownMediaPreview", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["floripacode:", "https:"],
    ["floripacode-dev:", "https:"],
    ["http:", "http:"],
    ["https:", "https:"],
  ])(
    "resolves protocol-relative media on %s without changing its source",
    async (pageProtocol, mediaProtocol) => {
      vi.stubGlobal("window", { location: { protocol: pageProtocol } });
      const source = "//cdn.example.com/recording.mp4?token=a%2FB&v=1#t=2";
      const preview = await resolveMarkdownMediaPreview({
        source,
        createAssetUrl: async () => {
          throw new Error("Remote media must not request a local asset URL.");
        },
      });

      expect(preview?.images[0]).toMatchObject({
        src: `${mediaProtocol}${source}`,
        originalUrl: source,
        actionsSource: {
          src: `${mediaProtocol}${source}`,
          reference: { kind: "url", url: source },
        },
      });
    },
  );
});

describe("buildExpandedImagePreview", () => {
  it("builds a signed-asset preview for a persisted video attachment", () => {
    const preview = buildAttachmentVideoPreview(EnvironmentId.make("environment-1"), {
      type: "file",
      id: "attachment-video-1",
      name: "demo.mp4",
      mimeType: "video/mp4",
      sizeBytes: 42,
    });

    expect(preview).toEqual({
      images: [
        {
          src: null,
          name: "demo.mp4",
          type: "video",
          actionsSource: {
            kind: "video",
            name: "demo.mp4",
            src: null,
            asset: {
              environmentId: "environment-1",
              resource: {
                _tag: "attachment",
                attachmentId: "attachment-video-1",
                fileName: "demo.mp4",
                mimeType: "video/mp4",
              },
            },
          },
        },
      ],
      index: 0,
    });
  });

  it("builds a video preview for a local video attachment", () => {
    const file = new File([new Uint8Array([1, 2, 3])], "demo.mp4", { type: "video/mp4" });
    const attachment: ComposerFileAttachment = {
      type: "file",
      id: "video-1",
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    };

    const preview = buildExpandedImagePreview([attachment], attachment.id);

    expect(preview).toMatchObject({
      images: [{ name: "demo.mp4", type: "video" }],
      index: 0,
    });
    expect(preview?.images[0]?.src).toMatch(/^blob:/);
    URL.revokeObjectURL(preview?.images[0]?.src ?? "");
  });

  describe("draft images", () => {
    const image = (name: string, mimeType: string, source?: ComposerImageAttachment["source"]) => {
      const file = new File([new Uint8Array([1])], name, { type: mimeType });
      return {
        type: "image",
        id: name,
        name,
        mimeType,
        sizeBytes: file.size,
        previewUrl: `blob:${name}`,
        file,
        ...(source ? { source } : {}),
      } satisfies ComposerImageAttachment;
    };
    const snapShot = {
      kind: "snap-shot",
      capturedAt: "2026-01-01T00:00:00.000Z",
      appName: "Finder",
      windowTitle: "Downloads",
    } as const;

    it("offers drawing only for images the draft can rewrite", async () => {
      const save = vi.fn(async () => null);
      const png = image("shot.png", "image/png");
      const heic = image("photo.heic", "image/heic");

      const drawable = buildExpandedImagePreview([png, heic], png.id, undefined, save);
      expect(drawable?.images[0]?.edit).toMatchObject({ name: "shot.png", mimeType: "image/png" });
      // A HEIC draft keeps its original bytes: the browser cannot decode it to paint on.
      expect(drawable?.images[1]?.edit).toBeUndefined();
      // Without a save callback there is nowhere to put the drawing.
      expect(buildExpandedImagePreview([png], png.id)?.images[0]?.edit).toBeUndefined();

      const edited = new File([new Uint8Array([2])], "shot.png", { type: "image/png" });
      await drawable?.images[0]?.edit?.save(edited);
      expect(save).toHaveBeenCalledWith("shot.png", edited);
    });

    it("offers snapshot copying only for snapshots", async () => {
      const copy = vi.fn(async () => undefined);
      const snap = image("snap.png", "image/png", snapShot);
      const plain = image("plain.png", "image/png");

      const preview = buildExpandedImagePreview([snap, plain], snap.id, copy);
      await preview?.images[0]?.onCopySnapshot?.();
      expect(copy).toHaveBeenCalledWith("snap.png");
      expect(preview?.images[1]?.onCopySnapshot).toBeUndefined();
    });
  });

  it("releases a video thumbnail URL when detached", async () => {
    const video = { src: "" } as HTMLVideoElement;
    const file = new File([new Uint8Array([1, 2, 3])], "demo.mp4", { type: "video/mp4" });

    const detach = attachVideoThumbnail(video, file);
    const url = video.src;

    expect((await fetch(url)).ok).toBe(true);
    detach();
    await expect(fetch(url)).rejects.toThrow();
  });
});

it("keeps backward media navigation visible beyond a complete cycle", () => {
  const images = ["first", "second"];
  expect(
    Array.from({ length: 7 }, (_, step) => images[wrapExpandedImageIndex(-step, images.length)]),
  ).toEqual(["first", "second", "first", "second", "first", "second", "first"]);
  let index = 0;
  for (let step = 1; step <= 7; step++) {
    index = wrapExpandedImageIndex(index - 1, images.length);
    expect(images[index]).toBe(step % 2 === 1 ? "second" : "first");
  }
});
