export interface Raster {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export const palette = [
  [255, 255, 255],
  [0, 0, 0],
  [192, 0, 0],
  [255, 255, 0],
  [0, 0, 192],
  [0, 128, 0],
] as const;

export function quantize(source: Raster): Raster & { ids: Uint8Array } {
  const { width, height } = source;
  const count = width * height;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    source.rgba.length !== count * 4
  ) {
    throw new RangeError("Invalid RGBA raster dimensions");
  }

  const rgba = new Uint8Array(count * 4);
  const ids = new Uint8Array(count);
  for (let pixel = 0; pixel < count; pixel++) {
    const offset = pixel * 4;
    const alpha = source.rgba[offset + 3] / 255;
    const red = 255 + (source.rgba[offset] - 255) * alpha;
    const green = 255 + (source.rgba[offset + 1] - 255) * alpha;
    const blue = 255 + (source.rgba[offset + 2] - 255) * alpha;

    // Gray antialiasing around black type must stay neutral.
    let closest = red >= 127.5 ? 0 : 1;
    if (red !== green || green !== blue) {
      let distance = Infinity;
      for (let index = 0; index < palette.length; index++) {
        const [r, g, b] = palette[index];
        const candidate = (red - r) ** 2 + (green - g) ** 2 + (blue - b) ** 2;
        if (candidate < distance) {
          closest = index;
          distance = candidate;
        }
      }
    }

    ids[pixel] = closest;
    rgba.set(palette[closest], offset);
    rgba[offset + 3] = 255;
  }
  return { width, height, rgba, ids };
}
