export const logoMedia = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  ico: "image/x-icon",
} as const;

export type LogoMedia = (typeof logoMedia)[keyof typeof logoMedia];

export function isLogoMedia(value: unknown): value is LogoMedia {
  return Object.values(logoMedia).some((media) => media === value);
}

type Dimensions = { width: number; height: number };

const pngSignature = [
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
];

function dataView(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function pngDimensions(bytes: Uint8Array): Dimensions | null {
  if (
    bytes.length < 24 ||
    !pngSignature.every((byte, index) => bytes[index] === byte)
  )
    return null;
  const view = dataView(bytes);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width && height ? { width, height } : null;
}

function jpegDimensions(bytes: Uint8Array): Dimensions | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = dataView(bytes);
  let position = 2;
  while (position + 3 < bytes.length) {
    if (bytes[position++] !== 0xff) return null;
    while (bytes[position] === 0xff) position++;
    const marker = bytes[position++];
    if (marker === 0xda || marker === 0xd9 || position + 2 > bytes.length)
      return null;
    const length = view.getUint16(position);
    if (length < 2 || position + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (length < 8) return null;
      return {
        width: view.getUint16(position + 5),
        height: view.getUint16(position + 3),
      };
    }
    position += length;
  }
  return null;
}

function webpDimensions(bytes: Uint8Array): Dimensions | null {
  if (bytes.length < 25) return null;
  const view = dataView(bytes);
  const tag = (offset: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (
    tag(0) !== "RIFF" ||
    tag(8) !== "WEBP" ||
    view.getUint32(4, true) + 8 !== bytes.length
  )
    return null;
  const size = view.getUint32(16, true);
  if (size + 20 > bytes.length) return null;
  switch (tag(12)) {
    case "VP8X": {
      if (size !== 10 || bytes[20] & 2) return null;
      const length = (offset: number) =>
        1 +
        bytes[offset] +
        (bytes[offset + 1] << 8) +
        (bytes[offset + 2] << 16);
      return { width: length(24), height: length(27) };
    }
    case "VP8L": {
      if (size < 5 || bytes[20] !== 0x2f) return null;
      const dimensions = view.getUint32(21, true);
      return {
        width: 1 + (dimensions & 0x3fff),
        height: 1 + ((dimensions >>> 14) & 0x3fff),
      };
    }
    case "VP8 ":
      if (
        size < 10 ||
        bytes[20] & 1 ||
        bytes[23] !== 0x9d ||
        bytes[24] !== 1 ||
        bytes[25] !== 0x2a
      )
        return null;
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    default:
      return null;
  }
}

function validIcon(bytes: Uint8Array) {
  if (bytes.length < 22) return false;
  const view = dataView(bytes);
  const count = view.getUint16(4, true);
  const directoryEnd = 6 + 16 * count;
  if (
    view.getUint16(0, true) !== 0 ||
    view.getUint16(2, true) !== 1 ||
    !count ||
    directoryEnd > bytes.length
  )
    return false;
  for (let entry = 6; entry < directoryEnd; entry += 16) {
    const width = bytes[entry] || 256;
    const height = bytes[entry + 1] || 256;
    const size = view.getUint32(entry + 8, true);
    const offset = view.getUint32(entry + 12, true);
    if (size < 24 || offset < directoryEnd || offset + size > bytes.length)
      return false;
    const png = pngDimensions(bytes.subarray(offset, offset + size));
    if (png) {
      if (png.width !== width || png.height !== height) return false;
    } else {
      const headerSize = view.getUint32(offset, true);
      if (
        headerSize < 40 ||
        headerSize > size ||
        view.getInt32(offset + 4, true) !== width ||
        Math.abs(view.getInt32(offset + 8, true)) !== 2 * height
      )
        return false;
    }
  }
  return true;
}

export function validRasterLogo(
  bytes: Uint8Array,
  media: Exclude<LogoMedia, "image/svg+xml">,
) {
  if (media === "image/x-icon") return validIcon(bytes);
  const dimensions =
    media === "image/png"
      ? pngDimensions(bytes)
      : media === "image/jpeg"
        ? jpegDimensions(bytes)
        : webpDimensions(bytes);
  return (
    !!dimensions &&
    dimensions.width > 0 &&
    dimensions.width <= 1024 &&
    dimensions.height > 0 &&
    dimensions.height <= 1024
  );
}
