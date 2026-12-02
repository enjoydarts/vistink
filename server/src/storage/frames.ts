import type { StoredFrame } from "../routes/frame.ts";

type FrameMetadata = Omit<StoredFrame, "bytes">;
const lifetime = 86_400;

export function kvFrames(namespace: KVNamespace) {
  return {
    async read(id: string): Promise<StoredFrame | null> {
      const { value, metadata } =
        await namespace.getWithMetadata<FrameMetadata>(
          "frame:" + id,
          "arrayBuffer",
        );
      return value && metadata ? { ...metadata, bytes: value } : null;
    },
    async write(id: string, frame: StoredFrame): Promise<void> {
      const { bytes, ...metadata } = frame;
      await namespace.put("frame:" + id, bytes, {
        metadata,
        expirationTtl: lifetime,
      });
    },
  };
}
