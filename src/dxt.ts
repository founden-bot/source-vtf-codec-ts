/**
 * S3 texture compression in 4x4 blocks, as Valve's VTF (vtf.ts) and Microsoft's DDS (dds.ts) both store it: the DXT1
 * colour block (BC1, and the colour part of BC2 and BC3) and the 8-value alpha block (the alpha of DXT5/BC3, and each
 * channel of BC4 and BC5), read and written. ISOMORPHIC, no canvas. BC7 is its own file (bc7.ts).
 */

/** 5 or 6 bits widened to 8 by repeating the high bits, as the GPU does. */
export const widen5 = (v: number) => (v << 3) | (v >> 2);
export const widen6 = (v: number) => (v << 2) | (v >> 4);

export function rgb565(v: number): [number, number, number] {
  return [widen5((v >> 11) & 31), widen6((v >> 5) & 63), widen5(v & 31)];
}

/** One 8-byte colour block as 16 RGBA pixels. With `oneBitAlpha` (DXT1/BC1), endpoints in ascending order mean three colours and a transparent black. */
export function decodeColourBlock(src: Uint8Array, at: number, oneBitAlpha: boolean, out: Uint8ClampedArray): void {
  const c0 = src[at] | (src[at + 1] << 8), c1 = src[at + 2] | (src[at + 3] << 8);
  const r0 = widen5(c0 >> 11), g0 = widen6((c0 >> 5) & 63), b0 = widen5(c0 & 31);
  const r1 = widen5(c1 >> 11), g1 = widen6((c1 >> 5) & 63), b1 = widen5(c1 & 31);
  const four = c0 > c1 || !oneBitAlpha;
  const bits = src[at + 4] | (src[at + 5] << 8) | (src[at + 6] << 16) | (src[at + 7] << 24);
  for (let i = 0; i < 16; i++) {
    const o = i * 4;
    out[o + 3] = 255;
    switch ((bits >>> (i * 2)) & 3) {
      case 0: out[o] = r0; out[o + 1] = g0; out[o + 2] = b0; break;
      case 1: out[o] = r1; out[o + 1] = g1; out[o + 2] = b1; break;
      case 2:
        if (four) { out[o] = (2 * r0 + r1) / 3; out[o + 1] = (2 * g0 + g1) / 3; out[o + 2] = (2 * b0 + b1) / 3; }
        else { out[o] = (r0 + r1) / 2; out[o + 1] = (g0 + g1) / 2; out[o + 2] = (b0 + b1) / 2; }
        break;
      default:
        if (four) { out[o] = (r0 + 2 * r1) / 3; out[o + 1] = (g0 + 2 * g1) / 3; out[o + 2] = (b0 + 2 * b1) / 3; }
        else { out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 0; }
    }
  }
}

/** One 8-byte alpha block (DXT5's alpha, a BC4 channel) into every fourth byte of 16 RGBA pixels, from `channel` on. */
export function decodeAlphaBlock(src: Uint8Array, at: number, out: Uint8ClampedArray, channel: number): void {
  const table = alphaTable(src[at], src[at + 1]);
  // 16 three-bit indices in six bytes: the first eight in the low three bytes, the last eight in the high.
  const low = src[at + 2] | (src[at + 3] << 8) | (src[at + 4] << 16);
  const high = src[at + 5] | (src[at + 6] << 8) | (src[at + 7] << 16);
  for (let i = 0; i < 8; i++) {
    out[i * 4 + channel] = table[(low >> (3 * i)) & 7];
    out[(i + 8) * 4 + channel] = table[(high >> (3 * i)) & 7];
  }
}

/** Every 4x4 block of an image, decoded by `block` into 16 RGBA pixels and placed; pixels past the image's edge are dropped. */
export function decodeBlocks(width: number, height: number, blockBytes: number, block: (at: number, out: Uint8ClampedArray) => void): Uint8ClampedArray<ArrayBuffer> {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const bw = Math.max(1, Math.ceil(width / 4)), bh = Math.max(1, Math.ceil(height / 4));
  const px = new Uint8ClampedArray(64);
  for (let by = 0; by < bh; by++) {
    const rows = Math.min(4, height - by * 4);
    for (let bx = 0; bx < bw; bx++) {
      block((by * bw + bx) * blockBytes, px);
      const cols = Math.min(4, width - bx * 4) * 4;
      for (let y = 0; y < rows; y++) {
        const o = ((by * 4 + y) * width + bx * 4) * 4;
        for (let x = 0; x < cols; x++) rgba[o + x] = px[y * 16 + x];
      }
    }
  }
  return rgba;
}

/** An image in DXT1 (BC1), DXT3 (BC2) or DXT5 (BC3). */
export function decodeDxt(src: Uint8Array, width: number, height: number, kind: "BC1" | "BC2" | "BC3"): Uint8ClampedArray<ArrayBuffer> {
  if (kind === "BC1") return decodeBlocks(width, height, 8, (at, px) => decodeColourBlock(src, at, true, px));
  return decodeBlocks(width, height, 16, (at, px) => {
    decodeColourBlock(src, at + 8, false, px);
    if (kind === "BC3") decodeAlphaBlock(src, at, px, 3);
    else for (let i = 0; i < 16; i++) px[i * 4 + 3] = ((src[at + (i >> 1)] >> ((i & 1) * 4)) & 15) * 17;
  });
}

/** The eight alphas a DXT5 block's two endpoints stand for. */
export function alphaTable(a0: number, a1: number): number[] {
  const table = [a0, a1];
  if (a0 > a1) for (let k = 1; k <= 6; k++) table.push(Math.floor(((7 - k) * a0 + k * a1) / 7));
  else { for (let k = 1; k <= 4; k++) table.push(Math.floor(((5 - k) * a0 + k * a1) / 5)); table.push(0, 255); }
  return table;
}

/** For each 8-bit value, the pair of 5-bit (or 6-bit) endpoints whose 2:1 blend comes closest to it. */
function singleColourTable(bits: number): Uint8Array {
  const size = 1 << bits;
  const widen = bits === 5 ? widen5 : widen6;
  const table = new Uint8Array(512);
  for (let v = 0; v < 256; v++) {
    let best = Infinity;
    for (let hi = 0; hi < size; hi++) {
      for (let lo = 0; lo < size; lo++) {
        const blend = Math.floor((2 * widen(hi) + widen(lo)) / 3);
        const err = Math.abs(blend - v) + Math.abs(widen(hi) - widen(lo)) * 0.03;
        if (err < best) { best = err; table[v * 2] = hi; table[v * 2 + 1] = lo; }
      }
    }
  }
  return table;
}

let match5: Uint8Array | null = null;
let match6: Uint8Array | null = null;

const pack565 = (r: number, g: number, b: number) => (r << 11) | (g << 5) | b;
const quant = (v: number, max: number) => Math.min(max, Math.max(0, Math.round((v * max) / 255)));

/** The four colours of a block's endpoints (4-colour mode), 12 numbers. */
function palette4(c0: number, c1: number, out: Float64Array): void {
  const r0 = widen5((c0 >> 11) & 31), g0 = widen6((c0 >> 5) & 63), b0 = widen5(c0 & 31);
  const r1 = widen5((c1 >> 11) & 31), g1 = widen6((c1 >> 5) & 63), b1 = widen5(c1 & 31);
  out[0] = r0; out[1] = g0; out[2] = b0;
  out[3] = r1; out[4] = g1; out[5] = b1;
  out[6] = (2 * r0 + r1) / 3; out[7] = (2 * g0 + g1) / 3; out[8] = (2 * b0 + b1) / 3;
  out[9] = (r0 + 2 * r1) / 3; out[10] = (g0 + 2 * g1) / 3; out[11] = (b0 + 2 * b1) / 3;
}

/** Each pixel's nearest palette entry: the 32-bit index word and its total squared error. */
function matchIndices(px: Int32Array, pal: Float64Array): { bits: number; error: number } {
  let bits = 0, error = 0;
  for (let i = 0; i < 16; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    let best = 0, bestErr = Infinity;
    for (let k = 0; k < 4; k++) {
      const dr = r - pal[k * 3], dg = g - pal[k * 3 + 1], db = b - pal[k * 3 + 2];
      const e = dr * dr + dg * dg + db * db;
      if (e < bestErr) { bestErr = e; best = k; }
    }
    bits |= best << (i * 2);
    error += bestErr;
  }
  return { bits: bits >>> 0, error };
}

const WEIGHT_A = [1, 0, 2 / 3, 1 / 3];

/** Endpoints refitted by least squares to a block's current indices; null when the fit is degenerate. */
function refit(px: Int32Array, bits: number): [number, number] | null {
  let aa = 0, bb = 0, ab = 0;
  const ax = [0, 0, 0], bx = [0, 0, 0];
  for (let i = 0; i < 16; i++) {
    const a = WEIGHT_A[(bits >>> (i * 2)) & 3], b = 1 - a;
    aa += a * a; bb += b * b; ab += a * b;
    for (let c = 0; c < 3; c++) { ax[c] += a * px[i * 4 + c]; bx[c] += b * px[i * 4 + c]; }
  }
  const det = aa * bb - ab * ab;
  if (Math.abs(det) < 1e-6) return null;
  const e0 = [0, 0, 0], e1 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    e0[c] = (ax[c] * bb - bx[c] * ab) / det;
    e1[c] = (bx[c] * aa - ax[c] * ab) / det;
  }
  return [pack565(quant(e0[0], 31), quant(e0[1], 63), quant(e0[2], 31)), pack565(quant(e1[0], 31), quant(e1[1], 63), quant(e1[2], 31))];
}

/** One 4x4 block's DXT colour part (8 bytes), always in 4-colour mode (DXT1 opaque, and the DXT5 colour block). */
export function encodeColourBlock(px: Int32Array, out: Uint8Array, at: number, pal: Float64Array): void {
  let c0: number, c1: number, bits: number;
  let same = true;
  for (let i = 1; i < 16 && same; i++) if (px[i * 4] !== px[0] || px[i * 4 + 1] !== px[1] || px[i * 4 + 2] !== px[2]) same = false;
  if (same) {
    match5 ??= singleColourTable(5);
    match6 ??= singleColourTable(6);
    c0 = pack565(match5[px[0] * 2], match6[px[1] * 2], match5[px[2] * 2]);
    c1 = pack565(match5[px[0] * 2 + 1], match6[px[1] * 2 + 1], match5[px[2] * 2 + 1]);
    bits = 0xaaaaaaaa; // every pixel the 2:1 blend
  } else {
    // The colours' principal axis (covariance, power iteration), its two extreme pixels as the first endpoints.
    let mr = 0, mg = 0, mb = 0;
    for (let i = 0; i < 16; i++) { mr += px[i * 4]; mg += px[i * 4 + 1]; mb += px[i * 4 + 2]; }
    mr /= 16; mg /= 16; mb /= 16;
    let crr = 0, crg = 0, crb = 0, cgg = 0, cgb = 0, cbb = 0;
    for (let i = 0; i < 16; i++) {
      const r = px[i * 4] - mr, g = px[i * 4 + 1] - mg, b = px[i * 4 + 2] - mb;
      crr += r * r; crg += r * g; crb += r * b; cgg += g * g; cgb += g * b; cbb += b * b;
    }
    let vr = 1, vg = 1, vb = 1;
    for (let k = 0; k < 8; k++) {
      const r = vr * crr + vg * crg + vb * crb, g = vr * crg + vg * cgg + vb * cgb, b = vr * crb + vg * cgb + vb * cbb;
      const m = Math.max(Math.abs(r), Math.abs(g), Math.abs(b));
      if (m < 1e-9) { vr = 0.299; vg = 0.587; vb = 0.114; break; }
      vr = r / m; vg = g / m; vb = b / m;
    }
    let lo = Infinity, hi = -Infinity, iLo = 0, iHi = 0;
    for (let i = 0; i < 16; i++) {
      const d = px[i * 4] * vr + px[i * 4 + 1] * vg + px[i * 4 + 2] * vb;
      if (d < lo) { lo = d; iLo = i; }
      if (d > hi) { hi = d; iHi = i; }
    }
    c0 = pack565(quant(px[iHi * 4], 31), quant(px[iHi * 4 + 1], 63), quant(px[iHi * 4 + 2], 31));
    c1 = pack565(quant(px[iLo * 4], 31), quant(px[iLo * 4 + 1], 63), quant(px[iLo * 4 + 2], 31));
    palette4(c0, c1, pal);
    let best = matchIndices(px, pal);
    bits = best.bits;
    // Least-squares refinement, kept only while it lowers the error.
    for (let k = 0; k < 4; k++) {
      const fit = refit(px, bits);
      if (!fit) break;
      palette4(fit[0], fit[1], pal);
      const next = matchIndices(px, pal);
      if (next.error >= best.error) break;
      best = next; bits = next.bits; c0 = fit[0]; c1 = fit[1];
    }
    // Then a local search: each endpoint channel one step up or down, kept while the error falls.
    const fields: [number, number][] = [[11, 31], [5, 63], [0, 31]];
    for (let round = 0; round < 2 && best.error > 0; round++) {
      let improved = false;
      for (let e = 0; e < 2; e++) {
        for (const [shift, max] of fields) {
          for (const step of [1, -1]) {
            const end = e === 0 ? c0 : c1;
            const value = ((end >> shift) & max) + step;
            if (value < 0 || value > max) continue;
            const moved = (end & ~(max << shift)) | (value << shift);
            const t0 = e === 0 ? moved : c0, t1 = e === 0 ? c1 : moved;
            palette4(t0, t1, pal);
            const next = matchIndices(px, pal);
            if (next.error < best.error) { best = next; bits = next.bits; c0 = t0; c1 = t1; improved = true; }
          }
        }
      }
      if (!improved) break;
    }
  }
  if (c0 < c1) {
    // 4-colour mode needs the larger endpoint first: swap them, and with them indices 0/1 and 2/3.
    [c0, c1] = [c1, c0];
    bits = (bits ^ 0x55555555) >>> 0;
  } else if (c0 === c1) bits = 0;
  out[at] = c0 & 255; out[at + 1] = c0 >> 8; out[at + 2] = c1 & 255; out[at + 3] = c1 >> 8;
  out[at + 4] = bits & 255; out[at + 5] = (bits >>> 8) & 255; out[at + 6] = (bits >>> 16) & 255; out[at + 7] = (bits >>> 24) & 255;
}

/**
 * One channel of a 4x4 block as an alpha block (8 bytes): DXT5's alpha, or a BC4 or BC5 channel. The 8-value mode, or
 * the 6-value mode with exact 0 and 255 when that fits better. `refine` also moves the endpoints inwards while that
 * lowers the error (normal maps and masks, where a block's extremes are often single pixels).
 */
export function encodeAlphaBlock(px: Int32Array, out: Uint8Array, at: number, channel = 3, refine = false): void {
  let min = 255, max = 0, innerMin = 255, innerMax = 0;
  for (let i = 0; i < 16; i++) {
    const a = px[i * 4 + channel];
    if (a < min) min = a;
    if (a > max) max = a;
    if (a !== 0 && a !== 255) { if (a < innerMin) innerMin = a; if (a > innerMax) innerMax = a; }
  }
  const fit = (a0: number, a1: number) => {
    const table = alphaTable(a0, a1);
    let error = 0;
    const idx: number[] = [];
    for (let i = 0; i < 16; i++) {
      const a = px[i * 4 + channel];
      let best = 0, bestErr = Infinity;
      for (let k = 0; k < 8; k++) { const e = Math.abs(table[k] - a); if (e < bestErr) { bestErr = e; best = k; } }
      idx.push(best);
      error += bestErr * bestErr;
    }
    return { a0, a1, idx, error };
  };
  let chosen = max > min ? fit(max, min) : fit(min, min);
  if (innerMin <= innerMax && (min === 0 || max === 255)) {
    const six = fit(innerMin, innerMax);
    if (six.error < chosen.error) chosen = six;
  }
  if (refine && chosen.error > 0) {
    for (let step = max - min > 24 ? 4 : 2; step >= 1; step >>= 1) {
      for (let moved = true; moved; ) {
        moved = false;
        for (const [d0, d1] of [[-step, 0], [0, step], [step, 0], [0, -step]]) {
          const a0 = chosen.a0 + d0, a1 = chosen.a1 + d1;
          // Each mode is told by the order of its endpoints, so a move never crosses them.
          if (a0 < 0 || a0 > 255 || a1 < 0 || a1 > 255 || a0 > a1 !== chosen.a0 > chosen.a1) continue;
          const next = fit(a0, a1);
          if (next.error < chosen.error) { chosen = next; moved = true; }
        }
      }
    }
  }
  out[at] = chosen.a0; out[at + 1] = chosen.a1;
  let low = 0, high = 0;
  for (let i = 0; i < 8; i++) low |= chosen.idx[i] << (3 * i);
  for (let i = 0; i < 8; i++) high |= chosen.idx[i + 8] << (3 * i);
  out[at + 2] = low & 255; out[at + 3] = (low >> 8) & 255; out[at + 4] = (low >> 16) & 255;
  out[at + 5] = high & 255; out[at + 6] = (high >> 8) & 255; out[at + 7] = (high >> 16) & 255;
}

/** DXT3's alpha (8 bytes): four bits a pixel, as they are. */
export function encodeSharpAlphaBlock(px: Int32Array, out: Uint8Array, at: number): void {
  for (let i = 0; i < 8; i++) out[at + i] = Math.round(px[i * 8 + 3] / 17) | (Math.round(px[i * 8 + 7] / 17) << 4);
}

/** One DXT1 block with on-or-off alpha: pixels under half opacity become transparent, the rest share three colours. */
export function encodeCutoutBlock(px: Int32Array, out: Uint8Array, at: number, pal: Float64Array): void {
  let solid = 0;
  for (let i = 0; i < 16; i++) if (px[i * 4 + 3] >= 128) solid++;
  if (solid === 16) { encodeColourBlock(px, out, at, pal); return; }
  let c0 = 0, c1 = 0, bits = 0xffffffff;
  if (solid) {
    // Endpoints along the axis between the two solid pixels furthest apart, then refitted once.
    let far = -1, a = 0, b = 0;
    for (let i = 0; i < 16; i++) {
      if (px[i * 4 + 3] < 128) continue;
      for (let k = i; k < 16; k++) {
        if (px[k * 4 + 3] < 128) continue;
        const dr = px[i * 4] - px[k * 4], dg = px[i * 4 + 1] - px[k * 4 + 1], db = px[i * 4 + 2] - px[k * 4 + 2];
        const d = dr * dr + dg * dg + db * db;
        if (d > far) { far = d; a = i; b = k; }
      }
    }
    const pack = (r: number, g: number, bl: number) => pack565(quant(r, 31), quant(g, 63), quant(bl, 31));
    const match = (e0: number, e1: number) => {
      const p = [widen5(e0 >> 11), widen6((e0 >> 5) & 63), widen5(e0 & 31), widen5(e1 >> 11), widen6((e1 >> 5) & 63), widen5(e1 & 31)];
      let word = 0, error = 0;
      for (let i = 0; i < 16; i++) {
        if (px[i * 4 + 3] < 128) { word |= 3 << (i * 2); continue; }
        let best = 0, bestErr = Infinity;
        for (let k = 0; k < 3; k++) {
          let e = 0;
          for (let c = 0; c < 3; c++) { const v = k === 0 ? p[c] : k === 1 ? p[3 + c] : (p[c] + p[3 + c]) / 2; e += (px[i * 4 + c] - v) ** 2; }
          if (e < bestErr) { bestErr = e; best = k; }
        }
        word |= best << (i * 2);
        error += bestErr;
      }
      return { e0, e1, word: word >>> 0, error };
    };
    let chosen = match(pack(px[a * 4], px[a * 4 + 1], px[a * 4 + 2]), pack(px[b * 4], px[b * 4 + 1], px[b * 4 + 2]));
    for (let round = 0; round < 3 && chosen.error > 0; round++) {
      let aa = 0, bb = 0, ab = 0;
      const ax = [0, 0, 0], bx = [0, 0, 0];
      for (let i = 0; i < 16; i++) {
        const k = (chosen.word >>> (i * 2)) & 3;
        if (k === 3) continue;
        const wa = k === 0 ? 1 : k === 1 ? 0 : 0.5, wb = 1 - wa;
        aa += wa * wa; bb += wb * wb; ab += wa * wb;
        for (let c = 0; c < 3; c++) { ax[c] += wa * px[i * 4 + c]; bx[c] += wb * px[i * 4 + c]; }
      }
      const det = aa * bb - ab * ab;
      if (Math.abs(det) < 1e-6) break;
      const s = [0, 1, 2].map((c) => (ax[c] * bb - bx[c] * ab) / det), t = [0, 1, 2].map((c) => (bx[c] * aa - ax[c] * ab) / det);
      const next = match(pack(s[0], s[1], s[2]), pack(t[0], t[1], t[2]));
      if (next.error >= chosen.error) break;
      chosen = next;
    }
    c0 = chosen.e0; c1 = chosen.e1; bits = chosen.word;
    if (c0 > c1) {
      // The three-colour mode needs the smaller endpoint first: swap them, and with them indices 0 and 1.
      [c0, c1] = [c1, c0];
      let swapped = 0;
      for (let i = 0; i < 16; i++) { const k = (bits >>> (i * 2)) & 3; swapped |= (k < 2 ? 1 - k : k) << (i * 2); }
      bits = swapped >>> 0;
    }
  }
  out[at] = c0 & 255; out[at + 1] = c0 >> 8; out[at + 2] = c1 & 255; out[at + 3] = c1 >> 8;
  out[at + 4] = bits & 255; out[at + 5] = (bits >>> 8) & 255; out[at + 6] = (bits >>> 16) & 255; out[at + 7] = (bits >>> 24) & 255;
}

/** Every 4x4 block of an image handed to `block` as 16 RGBA pixels; pixels past an edge repeat the last row or column. */
export function encodeBlocks(image: { width: number; height: number; rgba: Uint8ClampedArray }, blockBytes: number, block: (px: Int32Array, out: Uint8Array, at: number) => void, onRow?: (rows: number, of: number) => void): Uint8Array {
  const { width: w, height: h, rgba } = image;
  const bw = Math.max(1, Math.ceil(w / 4)), bh = Math.max(1, Math.ceil(h / 4));
  const out = new Uint8Array(bw * bh * blockBytes);
  const px = new Int32Array(64);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      for (let i = 0; i < 16; i++) {
        const x = Math.min(w - 1, bx * 4 + (i & 3)), y = Math.min(h - 1, by * 4 + (i >> 2));
        const s = (y * w + x) * 4;
        px[i * 4] = rgba[s]; px[i * 4 + 1] = rgba[s + 1]; px[i * 4 + 2] = rgba[s + 2]; px[i * 4 + 3] = rgba[s + 3];
      }
      block(px, out, (by * bw + bx) * blockBytes);
    }
    onRow?.(by + 1, bh);
  }
  return out;
}
