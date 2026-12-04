import type { StoredFrame } from "../routes/frame.ts";
import type { PageId } from "../pages.ts";

type FrameMetadata = Omit<StoredFrame, "bytes">;
const lifetime = 86_400;

function frameKey(id: string, page: PageId, part: number) {
  return (
    "frame:" +
    id +
    (page === "home" ? "" : ":" + page) +
    (page === "weather" && part > 1 ? ":" + part : "")
  );
}

export function kvFrames(namespace: KVNamespace) {
  return {
    async read(
      id: string,
      page: PageId = "home",
      part = 1,
    ): Promise<StoredFrame | null> {
      const { value, metadata } =
        await namespace.getWithMetadata<FrameMetadata>(
          frameKey(id, page, part),
          "arrayBuffer",
        );
      return value && metadata ? { ...metadata, bytes: value } : null;
    },
    async write(
      id: string,
      frame: StoredFrame,
      page: PageId = "home",
      part = 1,
    ): Promise<void> {
      const { bytes, ...metadata } = frame;
      await namespace.put(frameKey(id, page, part), bytes, {
        metadata,
        expirationTtl: lifetime,
      });
    },
  };
}
