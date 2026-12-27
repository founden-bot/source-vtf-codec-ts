/**
 * What the texture formats share (vtf.ts, dds.ts, the texture workers): the RGBA image they all read into and write
 * from, light and half-float maths, the next mip level and what an alpha channel holds. ISOMORPHIC, no canvas.
 */

export interface RgbaImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
}

export function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
  if (e === 0) return s * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * Math.pow(2, e - 15) * (1 + f / 1024);
}

export const SRGB_TO_LINEAR = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    t[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return t;
})();

export function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** Linear light to an 8-bit sRGB value, through a 4096-step table. */
export const LINEAR_TO_SRGB8 = (() => {
  const t = new Uint8Array(4097);
  for (let i = 0; i <= 4096; i++) t[i] = Math.round(linearToSrgb(i / 4096) * 255);
  return t;
})();

export function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

/** How pixels are averaged: colour in linear light, a normal map as vectors, a mask or height as plain numbers. */
export type MipFilter = "colour" | "normal" | "data";

/** The next mip level: each side halved (down to 1), averaged as `filter` says; alpha always as plain numbers. */
export function halve(image: RgbaImage, filter: MipFilter): RgbaImage {
  const { width: w, height: h, rgba: src } = image;
  const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
  const sx = w > 1 ? 2 : 1, sy = h > 1 ? 2 : 1;
  const out = new Uint8ClampedArray(nw * nh * 4);
  const count = sx * sy;
  const normalMap = filter === "normal", data = filter === "data";
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < sy; dy++) {
        for (let dx = 0; dx < sx; dx++) {
          const i = ((y * sy + dy) * w + (x * sx + dx)) * 4;
          if (normalMap) { r += src[i] / 127.5 - 1; g += src[i + 1] / 127.5 - 1; b += src[i + 2] / 127.5 - 1; }
          else if (data) { r += src[i]; g += src[i + 1]; b += src[i + 2]; }
          else { r += SRGB_TO_LINEAR[src[i]]; g += SRGB_TO_LINEAR[src[i + 1]]; b += SRGB_TO_LINEAR[src[i + 2]]; }
          a += src[i + 3];
        }
      }
      const o = (y * nw + x) * 4;
      if (normalMap) {
        const l = Math.hypot(r, g, b) || 1;
        out[o] = Math.round((r / l + 1) * 127.5); out[o + 1] = Math.round((g / l + 1) * 127.5); out[o + 2] = Math.round((b / l + 1) * 127.5);
      } else if (data) {
        out[o] = Math.round(r / count); out[o + 1] = Math.round(g / count); out[o + 2] = Math.round(b / count);
      } else {
        out[o] = LINEAR_TO_SRGB8[Math.round((r / count) * 4096)];
        out[o + 1] = LINEAR_TO_SRGB8[Math.round((g / count) * 4096)];
        out[o + 2] = LINEAR_TO_SRGB8[Math.round((b / count) * 4096)];
      }
      out[o + 3] = Math.round(a / count);
    }
  }
  return { width: nw, height: nh, rgba: out };
}

/** What an image's alpha holds: nothing (all opaque), only 0 and 255, or in-between values. */
export function alphaKind(images: RgbaImage[]): "none" | "binary" | "smooth" {
  let kind: "none" | "binary" | "smooth" = "none";
  for (const image of images) {
    for (let i = 3; i < image.rgba.length; i += 4) {
      const a = image.rgba[i];
      if (a === 255) continue;
      if (a !== 0) return "smooth";
      kind = "binary";
    }
  }
  return kind;
}
