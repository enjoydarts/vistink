import type { StoredFrame } from "../routes/frame.ts";
import type { PageId } from "../pages.ts";

type FrameMetadata = Omit<StoredFrame, "bytes">;
const lifetime = 86_400;

function frameKey(id: string, page: PageId) {
  return "frame:" + id + (page === "home" ? "" : ":" + page);
}

export function kvFrames(namespace: KVNamespace) {
  return {
    async read(id: string, page: PageId = "home"): Promise<StoredFrame | null> {
      const { value, metadata } =
        await namespace.getWithMetadata<FrameMetadata>(
          frameKey(id, page),
          "arrayBuffer",
        );
      return value && metadata ? { ...metadata, bytes: value } : null;
    },
    async write(
      id: string,
      frame: StoredFrame,
      page: PageId = "home",
    ): Promise<void> {
      const { bytes, ...metadata } = frame;
      await namespace.put(frameKey(id, page), bytes, {
        metadata,
        expirationTtl: lifetime,
      });
    },
  };
}
