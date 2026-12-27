/**
 * Valve Texture Format (.vtf), the texture file of every Source engine game (Half-Life 2, Garry's Mod, Counter-Strike:
 * Source and Global Offensive, Team Fortress 2, Left 4 Dead, Portal, Source Filmmaker): READ in every version (7.0 to
 * 7.5) with every frame, cubemap face, volume slice and mip level, in nearly every pixel format, and WRITTEN as 7.2,
 * the version every Source branch loads, in DXT1, DXT5, BGRA8888 or BGR888 with mipmaps and the small DXT1 thumbnail
 * Valve's own files carry. ISOMORPHIC and pure (no DOM, no canvas): a browser canvas premultiplies alpha and loses the
 * colour under fully transparent pixels, where Source keeps specular, phong and self-illumination masks, so both
 * directions keep every channel exactly.
 *
 *   LAYOUT     the header (80 bytes in 7.2, plus a resource list from 7.3), the low-resolution thumbnail, then the
 *              image data: mip levels smallest first, each with every frame, then every face, then every slice.
 *   CUBEMAPS   a cubemap (the ENVMAP flag) has 6 faces, and 7 before version 7.5 when its start frame is not 0xffff
 *              (the 7th is a sphere map), as VTFLib and the engine count them.
 *   WRITING    the colour mips are filtered in linear light (sRGB decoded, averaged, encoded again), alpha as it is and
 *              a normal map as vectors (averaged, then renormalised). DXT blocks are fitted along the colours'
 *              principal axis and refined by least squares, as stb_dxt does; a flat colour block uses the endpoint
 *              pair whose blend comes closest to it. Reflectivity is the image's average colour in linear light
 *              (2.2 gamma), as vtex and VTFLib compute it, and the alpha flags (one-bit or eight-bit) follow the alpha.
 */

import { decodeDxt, encodeAlphaBlock, encodeBlocks, encodeColourBlock, rgb565, widen5 } from "./dxt";
import { alphaKind, halfToFloat, halve, isPowerOfTwo, linearToSrgb, type RgbaImage } from "./texture-math";

/** Pixel formats of the VTF header, by number. */
export const VTF = { RGBA8888: 0, ABGR8888: 1, RGB888: 2, BGR888: 3, RGB565: 4, I8: 5, IA88: 6, P8: 7, A8: 8, RGB888_BLUESCREEN: 9, BGR888_BLUESCREEN: 10, ARGB8888: 11, BGRA8888: 12, DXT1: 13, DXT3: 14, DXT5: 15, BGRX8888: 16, BGR565: 17, BGRX5551: 18, BGRA4444: 19, DXT1_ONEBITALPHA: 20, BGRA5551: 21, UV88: 22, UVWQ8888: 23, RGBA16161616F: 24, RGBA16161616: 25, UVLX8888: 26 } as const;

const FORMAT_NAMES = new Map<number, string>(Object.entries(VTF).map(([name, id]) => [id, name]));

/** Texture flags this module reads or writes. */
export const VTF_FLAG = {
  POINTSAMPLE: 0x1,
  TRILINEAR: 0x2,
  CLAMPS: 0x4,
  CLAMPT: 0x8,
  ANISOTROPIC: 0x10,
  SRGB: 0x40,
  NORMAL: 0x80,
  NOMIP: 0x100,
  NOLOD: 0x200,
  ONEBITALPHA: 0x1000,
  EIGHTBITALPHA: 0x2000,
  ENVMAP: 0x4000,
  SSBUMP: 0x8000000,
} as const;

export interface VtfInfo {
  version: string;
  width: number;
  height: number;
  depth: number;
  frames: number;
  faces: number;
  mips: number;
  format: number;
  formatName: string;
  flags: number;
  reflectivity: [number, number, number];
  /** Whether this module can decode the pixel format. */
  readable: boolean;
  /** Byte offset of the high-resolution image data. */
  dataStart: number;
}

/** Bytes of one image (one frame, face and slice) of a format at a size; -1 for a format not handled here. */
function imageBytes(format: number, w: number, h: number): number {
  const blocks = Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4));
  switch (format) {
    case VTF.DXT1: case VTF.DXT1_ONEBITALPHA: return blocks * 8;
    case VTF.DXT3: case VTF.DXT5: return blocks * 16;
    case VTF.RGBA8888: case VTF.ABGR8888: case VTF.ARGB8888: case VTF.BGRA8888: case VTF.BGRX8888: case VTF.UVWQ8888: case VTF.UVLX8888: return w * h * 4;
    case VTF.RGB888: case VTF.BGR888: case VTF.RGB888_BLUESCREEN: case VTF.BGR888_BLUESCREEN: return w * h * 3;
    case VTF.RGB565: case VTF.BGR565: case VTF.IA88: case VTF.BGRX5551: case VTF.BGRA4444: case VTF.BGRA5551: case VTF.UV88: return w * h * 2;
    case VTF.I8: case VTF.A8: return w * h;
    case VTF.RGBA16161616F: case VTF.RGBA16161616: return w * h * 8;
    default: return -1;
  }
}

/** The header of a .vtf, or null when the bytes are not one. */
export function readVtfInfo(bytes: Uint8Array): VtfInfo | null {
  if (bytes.byteLength < 64 || bytes[0] !== 0x56 || bytes[1] !== 0x54 || bytes[2] !== 0x46 || bytes[3] !== 0) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const major = v.getUint32(4, true), minor = v.getUint32(8, true);
  if (major !== 7 || minor > 6) return null;
  const headerSize = v.getUint32(12, true);
  const width = v.getUint16(16, true), height = v.getUint16(18, true);
  const flags = v.getUint32(20, true);
  const frames = Math.max(1, v.getUint16(24, true));
  const startFrame = v.getUint16(26, true);
  const reflectivity: [number, number, number] = [v.getFloat32(32, true), v.getFloat32(36, true), v.getFloat32(40, true)];
  const format = v.getInt32(52, true);
  const mips = Math.max(1, bytes[56]);
  const lowFormat = v.getInt32(57, true);
  const lowW = bytes[61], lowH = bytes[62];
  const depth = minor >= 2 ? Math.max(1, v.getUint16(63, true)) : 1;
  const faces = flags & VTF_FLAG.ENVMAP ? (minor < 5 && startFrame !== 0xffff ? 7 : 6) : 1;
  if (!width || !height) return null;
  let start = -1;
  if (minor >= 3 && bytes.byteLength >= 72) {
    const resources = v.getUint32(68, true);
    for (let i = 0; i < Math.min(resources, 32); i++) {
      const at = 80 + i * 8;
      if (at + 8 > bytes.byteLength) break;
      if (bytes[at] === 0x30 && bytes[at + 1] === 0 && bytes[at + 2] === 0) start = v.getUint32(at + 4, true);
    }
  }
  if (start < 0) start = headerSize + (lowFormat >= 0 && lowW && lowH ? Math.max(0, imageBytes(lowFormat, lowW, lowH)) : 0);
  return {
    version: `${major}.${minor}`,
    width, height, depth, frames, faces, mips, format,
    formatName: FORMAT_NAMES.get(format) ?? `format ${format}`,
    flags,
    reflectivity,
    readable: imageBytes(format, 1, 1) > 0,
    dataStart: start,
  };
}

/** A lighter copy of a .vtf with no side over `longest`, or null when it holds none. The format keeps its small mip levels
 *  first and its full size last, so the copy is the start of the same file with the size in its header changed: nothing
 *  is decoded, and what is left is exactly what the game draws from further away. */
export function lighterVtf(bytes: Uint8Array, longest: number): Uint8Array<ArrayBuffer> | null {
  const info = readVtfInfo(bytes);
  if (!info?.readable || info.depth > 1) return null;
  let drop = 0;
  while (drop < info.mips - 1 && Math.max(info.width, info.height) >> drop > longest) drop++;
  if (!drop) return null;
  let end = info.dataStart;
  for (let m = info.mips - 1; m >= drop; m--) end += imageBytes(info.format, Math.max(1, info.width >> m), Math.max(1, info.height >> m)) * info.frames * info.faces;
  if (end > bytes.byteLength) return null;
  const copy = bytes.slice(0, end);
  const view = new DataView(copy.buffer);
  view.setUint16(16, Math.max(1, info.width >> drop), true);
  view.setUint16(18, Math.max(1, info.height >> drop), true);
  copy[56] = info.mips - drop;
  return copy;
}

/** One image of a .vtf (a mip level, frame, face and slice) as RGBA; null when it cannot be read. */
export function decodeVtfImage(bytes: Uint8Array, info: VtfInfo, at: { mip?: number; frame?: number; face?: number; slice?: number } = {}): RgbaImage | null {
  if (!info.readable) return null;
  const mip = Math.min(at.mip ?? 0, info.mips - 1);
  const w = Math.max(1, info.width >> mip), h = Math.max(1, info.height >> mip);
  const slicesAt = (m: number) => Math.max(1, info.depth >> m);
  const sliceBytes = (m: number) => imageBytes(info.format, Math.max(1, info.width >> m), Math.max(1, info.height >> m));
  let offset = info.dataStart;
  for (let m = info.mips - 1; m > mip; m--) offset += sliceBytes(m) * slicesAt(m) * info.frames * info.faces;
  const slices = slicesAt(mip);
  const frame = Math.min(at.frame ?? 0, info.frames - 1), face = Math.min(at.face ?? 0, info.faces - 1), slice = Math.min((at.slice ?? 0) >> mip, slices - 1);
  offset += sliceBytes(mip) * ((frame * info.faces + face) * slices + slice);
  const size = sliceBytes(mip);
  if (offset < 0 || offset + size > bytes.byteLength) return null;
  return decodePixels(info.format, bytes.subarray(offset, offset + size), w, h);
}

/** A .vtf's largest mip level, first frame, face and slice as RGBA; null for a file or format not read here. */
export function decodeVtf(bytes: Uint8Array): RgbaImage | null {
  const info = readVtfInfo(bytes);
  return info ? decodeVtfImage(bytes, info) : null;
}

function decodePixels(format: number, src: Uint8Array, width: number, height: number): RgbaImage | null {
  if (format === VTF.DXT1 || format === VTF.DXT1_ONEBITALPHA || format === VTF.DXT3 || format === VTF.DXT5) {
    return { width, height, rgba: decodeDxt(src, width, height, format === VTF.DXT3 ? "BC2" : format === VTF.DXT5 ? "BC3" : "BC1") };
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  const put = (i: number, r: number, g: number, b: number, a: number) => { rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = a; };
  const n = width * height;
  switch (format) {
    case VTF.RGBA8888: case VTF.UVWQ8888: case VTF.UVLX8888: for (let i = 0; i < n; i++) put(i, src[i * 4], src[i * 4 + 1], src[i * 4 + 2], src[i * 4 + 3]); break;
    case VTF.ABGR8888: for (let i = 0; i < n; i++) put(i, src[i * 4 + 3], src[i * 4 + 2], src[i * 4 + 1], src[i * 4]); break;
    case VTF.ARGB8888: for (let i = 0; i < n; i++) put(i, src[i * 4 + 1], src[i * 4 + 2], src[i * 4 + 3], src[i * 4]); break;
    case VTF.BGRA8888: for (let i = 0; i < n; i++) put(i, src[i * 4 + 2], src[i * 4 + 1], src[i * 4], src[i * 4 + 3]); break;
    case VTF.BGRX8888: for (let i = 0; i < n; i++) put(i, src[i * 4 + 2], src[i * 4 + 1], src[i * 4], 255); break;
    case VTF.RGB888: for (let i = 0; i < n; i++) put(i, src[i * 3], src[i * 3 + 1], src[i * 3 + 2], 255); break;
    case VTF.BGR888: for (let i = 0; i < n; i++) put(i, src[i * 3 + 2], src[i * 3 + 1], src[i * 3], 255); break;
    case VTF.RGB888_BLUESCREEN: for (let i = 0; i < n; i++) { const r = src[i * 3], g = src[i * 3 + 1], b = src[i * 3 + 2]; put(i, r, g, b, r === 0 && g === 0 && b === 255 ? 0 : 255); } break;
    case VTF.BGR888_BLUESCREEN: for (let i = 0; i < n; i++) { const b = src[i * 3], g = src[i * 3 + 1], r = src[i * 3 + 2]; put(i, r, g, b, r === 0 && g === 0 && b === 255 ? 0 : 255); } break;
    case VTF.I8: for (let i = 0; i < n; i++) put(i, src[i], src[i], src[i], 255); break;
    case VTF.IA88: for (let i = 0; i < n; i++) put(i, src[i * 2], src[i * 2], src[i * 2], src[i * 2 + 1]); break;
    case VTF.A8: for (let i = 0; i < n; i++) put(i, 255, 255, 255, src[i]); break;
    case VTF.UV88: for (let i = 0; i < n; i++) put(i, src[i * 2], src[i * 2 + 1], 255, 255); break;
    // Valve's RGB565 keeps red in the low bits and BGR565 (Direct3D's R5G6B5) keeps it in the high bits.
    case VTF.BGR565: for (let i = 0; i < n; i++) { const [r, g, b] = rgb565(src[i * 2] | (src[i * 2 + 1] << 8)); put(i, r, g, b, 255); } break;
    case VTF.RGB565: for (let i = 0; i < n; i++) { const [b, g, r] = rgb565(src[i * 2] | (src[i * 2 + 1] << 8)); put(i, r, g, b, 255); } break;
    case VTF.BGRA4444: for (let i = 0; i < n; i++) { const x = src[i * 2] | (src[i * 2 + 1] << 8); put(i, ((x >> 8) & 15) * 17, ((x >> 4) & 15) * 17, (x & 15) * 17, ((x >> 12) & 15) * 17); } break;
    case VTF.BGRX5551: case VTF.BGRA5551: for (let i = 0; i < n; i++) { const x = src[i * 2] | (src[i * 2 + 1] << 8); put(i, widen5((x >> 10) & 31), widen5((x >> 5) & 31), widen5(x & 31), format === VTF.BGRX5551 || x & 0x8000 ? 255 : 0); } break;
    case VTF.RGBA16161616: for (let i = 0; i < n; i++) put(i, src[i * 8 + 1], src[i * 8 + 3], src[i * 8 + 5], src[i * 8 + 7]); break;
    case VTF.RGBA16161616F: {
      // Linear HDR: clipped to 0..1 and encoded as sRGB, as an 8-bit image of it reads.
      const hv = new DataView(src.buffer, src.byteOffset, src.byteLength);
      const c = (x: number) => Math.round(linearToSrgb(Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0))) * 255);
      const a = (x: number) => Math.round(Math.min(1, Math.max(0, Number.isFinite(x) ? x : 1)) * 255);
      for (let i = 0; i < n; i++) put(i, c(halfToFloat(hv.getUint16(i * 8, true))), c(halfToFloat(hv.getUint16(i * 8 + 2, true))), c(halfToFloat(hv.getUint16(i * 8 + 4, true))), a(halfToFloat(hv.getUint16(i * 8 + 6, true))));
      break;
    }
    default:
      return null;
  }
  return { width, height, rgba };
}

// ---------------------------------------------------------------------------------------------------------------
// Writing

export type VtfWriteFormat = "DXT1" | "DXT5" | "BGRA8888" | "BGR888";

export interface VtfWriteOptions {
  format: VtfWriteFormat;
  mipmaps: boolean;
  /** A tangent-space normal map: mips are filtered as vectors and the NORMAL flag is set. */
  normalMap?: boolean;
  /** Further texture flags (clamping, point sampling and the like). */
  flags?: number;
}

/** One image in a VTF pixel format. */
function encodePixels(image: RgbaImage, format: VtfWriteFormat): Uint8Array {
  const { width: w, height: h, rgba } = image;
  if (format === "BGRA8888" || format === "BGR888") {
    const size = format === "BGRA8888" ? 4 : 3;
    const out = new Uint8Array(w * h * size);
    for (let i = 0; i < w * h; i++) {
      out[i * size] = rgba[i * 4 + 2]; out[i * size + 1] = rgba[i * 4 + 1]; out[i * size + 2] = rgba[i * 4];
      if (size === 4) out[i * 4 + 3] = rgba[i * 4 + 3];
    }
    return out;
  }
  const pal = new Float64Array(12);
  return format === "DXT1"
    ? encodeBlocks(image, 8, (px, out, at) => encodeColourBlock(px, out, at, pal))
    : encodeBlocks(image, 16, (px, out, at) => { encodeAlphaBlock(px, out, at); encodeColourBlock(px, out, at + 8, pal); });
}

const FORMAT_ID: Record<VtfWriteFormat, number> = { DXT1: VTF.DXT1, DXT5: VTF.DXT5, BGRA8888: VTF.BGRA8888, BGR888: VTF.BGR888 };

/**
 * A 7.2 .vtf of one image, or of several (the frames of an animated texture or spray), every side a power of two.
 */
export function encodeVtf(frames: RgbaImage[], options: VtfWriteOptions): Uint8Array {
  if (!frames.length) throw new Error("No image to write");
  const { width, height } = frames[0];
  if (!isPowerOfTwo(width) || !isPowerOfTwo(height) || width > 65535 || height > 65535) throw new Error("Every side of a VTF must be a power of two");
  if (frames.some((f) => f.width !== width || f.height !== height)) throw new Error("Every frame must have the same size");
  const normalMap = options.normalMap === true;
  const chains = frames.map((f) => {
    const chain = [f];
    while (chain[chain.length - 1].width > 1 || chain[chain.length - 1].height > 1) chain.push(halve(chain[chain.length - 1], normalMap ? "normal" : "colour"));
    return chain;
  });
  const mips = options.mipmaps ? chains[0].length : 1;

  // The thumbnail: DXT1 at the first halving with both sides 16 or less, as Valve's files carry it.
  let tw = width, th = height, level = 0;
  while (tw > 16 || th > 16) { tw = Math.max(1, tw >> 1); th = Math.max(1, th >> 1); level++; }
  const thumbnail = encodePixels(chains[0][level], "DXT1");

  const parts: Uint8Array[] = [];
  for (let m = mips - 1; m >= 0; m--) for (const chain of chains) parts.push(encodePixels(chain[m], options.format));

  let flags = (options.flags ?? 0) & ~(VTF_FLAG.ONEBITALPHA | VTF_FLAG.EIGHTBITALPHA | VTF_FLAG.ENVMAP);
  if (options.format === "DXT5" || options.format === "BGRA8888") {
    const alpha = alphaKind(frames);
    if (alpha === "binary") flags |= VTF_FLAG.ONEBITALPHA;
    else if (alpha === "smooth") flags |= VTF_FLAG.EIGHTBITALPHA;
  }
  if (!options.mipmaps) flags |= VTF_FLAG.NOMIP | VTF_FLAG.NOLOD;
  if (normalMap) flags |= VTF_FLAG.NORMAL;

  // Reflectivity: the average colour in linear light (2.2 gamma) over every frame, as vtex computes it.
  const refl = [0, 0, 0];
  for (const f of frames) {
    const sum = [0, 0, 0];
    for (let i = 0; i < f.rgba.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += Math.pow(f.rgba[i + c] / 255, 2.2);
    for (let c = 0; c < 3; c++) refl[c] += sum[c] / (f.width * f.height) / frames.length;
  }

  const HEADER = 80;
  const total = HEADER + thumbnail.byteLength + parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  out.set([0x56, 0x54, 0x46, 0], 0);
  v.setUint32(4, 7, true);
  v.setUint32(8, 2, true);
  v.setUint32(12, HEADER, true);
  v.setUint16(16, width, true);
  v.setUint16(18, height, true);
  v.setUint32(20, flags >>> 0, true);
  v.setUint16(24, frames.length, true);
  v.setUint16(26, 0, true);
  v.setFloat32(32, refl[0], true);
  v.setFloat32(36, refl[1], true);
  v.setFloat32(40, refl[2], true);
  v.setFloat32(48, 1, true);
  v.setInt32(52, FORMAT_ID[options.format], true);
  out[56] = mips;
  v.setInt32(57, VTF.DXT1, true);
  out[61] = tw;
  out[62] = th;
  v.setUint16(63, 1, true);
  let at = HEADER;
  out.set(thumbnail, at);
  at += thumbnail.byteLength;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}
