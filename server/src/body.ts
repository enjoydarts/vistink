type ByteBody = {
  getReader(): Pick<
    ReadableStreamDefaultReader<Uint8Array>,
    "read" | "cancel" | "releaseLock"
  >;
};

export async function readBounded(
  body: ByteBody | null,
  maximum: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const bytes = new Uint8Array(maximum);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return bytes.subarray(0, offset);
      if (offset + value.byteLength > maximum) {
        await reader.cancel();
        throw new RangeError("Body exceeds limit");
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}
