# source-vtf-codec-ts

Zero-dependency, isomorphic pure TypeScript reader and writer for **Valve Texture Format (`.vtf`)** used across every Source Engine game (Garry's Mod, Half-Life 2, Team Fortress 2, Counter-Strike: Source, Left 4 Dead, Portal, and Source Filmmaker).

Runs in any browser, Node.js, Bun, or Deno runtime with **no native C++ VTFLib bindings and no HTML Canvas dependency**.

## Features

- **Read `.vtf` versions 7.0 through 7.5** (including 7.3+ resource directories, animated frames, 6/7-face cubemaps, volume slices, and every mip level)
- **Write `.vtf` 7.2** (universally supported by all Source branches) in `DXT1`, `DXT5`, `BGRA8888`, or `BGR888` with gamma-correct linear-light mipmaps, normal-map vector renormalization, reflectivity calculation, and embedded DXT1 thumbnail
- **Exact straight-alpha preservation**: avoids HTML Canvas premultiplied alpha loss so Source specular, phong, and self-illumination masks hidden under `alpha = 0` stay intact
- **Included pure-TS S3TC (`dxt.ts`)**: DXT1/BC1, DXT3/BC2, and DXT5/BC3 block decoder and least-squares principal-axis encoder

## Try it live in your browser (free, zero upload)

This exact codec powers Almighty's free zero-upload Source Engine web tools:

- **PNG to VTF converter**: https://almighty.you/png-to-vtf (also in [Spanish](https://almighty.you/es/png-to-vtf))
- **VTF to PNG viewer & extractor**: https://almighty.you/vtf-to-png (also in [Russian](https://almighty.you/ru/vtf-to-png))
- **Source MDL Viewer**: https://almighty.you/mdl-viewer
- **MDL to FBX Converter**: https://almighty.you/mdl-to-fbx
- **Garry's Mod Player Model Maker**: https://almighty.you/image-to-gmod-playermodel

## License

MIT
