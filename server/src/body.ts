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

export async function readRequestJson(
  request: Request,
  maximum: number,
): Promise<unknown> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  const declared = request.headers.get("content-length");
  if (
    contentType !== "application/json" ||
    (declared !== null &&
      (!/^\d+$/.test(declared) || Number(declared) > maximum))
  )
    return null;
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await readBounded(request.body, maximum),
      ),
    );
  } catch {
    return null;
  }
}
