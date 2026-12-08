export interface ParsedM4aCover {
  data: Uint8Array;
  mimeType: 'image/jpeg' | 'image/png';
  ext: 'jpg' | 'png';
}

export interface ParsedM4aMetadata {
  title?: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  cover?: ParsedM4aCover;
}

const MAX_COVER_BYTES = 10 * 1024 * 1024;
const KNOWN_META_CHILD_TYPES = new Set(['hdlr', 'ilst', 'keys', 'free', 'pitm', 'iloc', 'iinf']);

function readAscii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

function readBoxHeader(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  end: number
): { size: number; headerSize: number; type: string } | null {
  if (offset + 8 > end) return null;
  const size32 = view.getUint32(offset, false);
  const type = readAscii4(bytes, offset + 4);

  if (size32 === 1) {
    if (offset + 16 > end) return null;
    const size64 = Number(view.getBigUint64(offset + 8, false));
    if (!Number.isFinite(size64) || size64 < 16 || offset + size64 > end) return null;
    return { size: size64, headerSize: 16, type };
  }

  if (size32 === 0) {
    const size = end - offset;
    if (size < 8) return null;
    return { size, headerSize: 8, type };
  }

  if (size32 < 8 || offset + size32 > end) return null;
  return { size: size32, headerSize: 8, type };
}

function decodeUtf16Be(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-16be').decode(bytes).replace(/\0+$/g, '').trim();
  } catch {
    let out = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out.replace(/\0+$/g, '').trim();
  }
}

function decodeTextValue(payload: Uint8Array, dataType: number): string {
  if (dataType === 2) {
    return decodeUtf16Be(payload);
  }
  return new TextDecoder('utf-8').decode(payload).replace(/\0+$/g, '').trim();
}

function detectImageCover(bytes: Uint8Array, dataType: number): ParsedM4aCover | undefined {
  if (bytes.length < 8 || bytes.length > MAX_COVER_BYTES) return undefined;

  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (isJpeg || (dataType === 13 && bytes[0] === 0xff && bytes[1] === 0xd8)) {
    return { data: bytes, mimeType: 'image/jpeg', ext: 'jpg' };
  }

  const isPng =
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47;
  if (isPng) {
    return { data: bytes, mimeType: 'image/png', ext: 'png' };
  }

  return undefined;
}

function parseIlst(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  out: ParsedM4aMetadata,
  fallbackAlbumArtist: { value?: string }
) {
  let offset = start;
  while (offset + 8 <= end) {
    const itemBox = readBoxHeader(bytes, view, offset, end);
    if (!itemBox) break;

    const itemContentStart = offset + itemBox.headerSize;
    const itemEnd = offset + itemBox.size;
    let subOffset = itemContentStart;

    while (subOffset + 8 <= itemEnd) {
      const subBox = readBoxHeader(bytes, view, subOffset, itemEnd);
      if (!subBox) break;

      if (subBox.type === 'data') {
        const dataStart = subOffset + subBox.headerSize;
        const dataEnd = subOffset + subBox.size;
        if (dataStart + 8 <= dataEnd) {
          const dataType = view.getUint32(dataStart, false) & 0x00ffffff;
          const payload = bytes.subarray(dataStart + 8, dataEnd);

          if (itemBox.type === '\u00A9nam' && !out.title) {
            const text = decodeTextValue(payload, dataType);
            if (text) out.title = text;
          } else if (itemBox.type === '\u00A9ART' && !out.artist) {
            const text = decodeTextValue(payload, dataType);
            if (text) out.artist = text;
          } else if (itemBox.type === 'aART' && !fallbackAlbumArtist.value) {
            const text = decodeTextValue(payload, dataType);
            if (text) fallbackAlbumArtist.value = text;
          } else if (itemBox.type === '\u00A9alb' && !out.album) {
            const text = decodeTextValue(payload, dataType);
            if (text) out.album = text;
          } else if (itemBox.type === 'covr' && !out.cover) {
            const cover = detectImageCover(payload, dataType);
            if (cover) out.cover = cover;
          }
        }
      }

      subOffset += subBox.size;
    }

    offset += itemBox.size;
  }
}

function parseMeta(
  bytes: Uint8Array,
  view: DataView,
  contentStart: number,
  end: number,
  out: ParsedM4aMetadata,
  fallbackAlbumArtist: { value?: string }
) {
  // 'meta' is normally a FullBox (4 bytes version + flags before child boxes)
  let childStart = contentStart;
  if (contentStart + 12 <= end) {
    const typeAt4 = readAscii4(bytes, contentStart + 8);
    const typeAt0 = readAscii4(bytes, contentStart + 4);
    if (KNOWN_META_CHILD_TYPES.has(typeAt4)) {
      childStart = contentStart + 4;
    } else if (!KNOWN_META_CHILD_TYPES.has(typeAt0)) {
      childStart = contentStart + 4;
    }
  }

  let offset = childStart;
  while (offset + 8 <= end) {
    const box = readBoxHeader(bytes, view, offset, end);
    if (!box) break;
    if (box.type === 'ilst') {
      parseIlst(bytes, view, offset + box.headerSize, offset + box.size, out, fallbackAlbumArtist);
    }
    offset += box.size;
  }
}

export function parseM4aMetadata(input: Uint8Array | ArrayBuffer): ParsedM4aMetadata {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: ParsedM4aMetadata = {};
  const fallbackAlbumArtist: { value?: string } = {};

  let offset = 0;
  const end = bytes.length;
  while (offset + 8 <= end) {
    const topBox = readBoxHeader(bytes, view, offset, end);
    if (!topBox) break;

    if (topBox.type === 'moov') {
      let moovOffset = offset + topBox.headerSize;
      const moovEnd = offset + topBox.size;
      while (moovOffset + 8 <= moovEnd) {
        const moovChild = readBoxHeader(bytes, view, moovOffset, moovEnd);
        if (!moovChild) break;

        const childContentStart = moovOffset + moovChild.headerSize;
        const childEnd = moovOffset + moovChild.size;

        if (moovChild.type === 'mvhd' && !out.durationSec) {
          if (childContentStart + 20 <= childEnd) {
            const version = bytes[childContentStart];
            if (version === 0 && childContentStart + 20 <= childEnd) {
              const timescale = view.getUint32(childContentStart + 12, false);
              const dur = view.getUint32(childContentStart + 16, false);
              if (timescale > 0 && dur > 0) {
                out.durationSec = Math.round(dur / timescale);
              }
            } else if (version === 1 && childContentStart + 32 <= childEnd) {
              const timescale = view.getUint32(childContentStart + 20, false);
              const dur = Number(view.getBigUint64(childContentStart + 24, false));
              if (timescale > 0 && Number.isFinite(dur) && dur > 0) {
                out.durationSec = Math.round(dur / timescale);
              }
            }
          }
        } else if (moovChild.type === 'udta') {
          let udtaOffset = childContentStart;
          while (udtaOffset + 8 <= childEnd) {
            const udtaChild = readBoxHeader(bytes, view, udtaOffset, childEnd);
            if (!udtaChild) break;
            if (udtaChild.type === 'meta') {
              parseMeta(
                bytes,
                view,
                udtaOffset + udtaChild.headerSize,
                udtaOffset + udtaChild.size,
                out,
                fallbackAlbumArtist
              );
            }
            udtaOffset += udtaChild.size;
          }
        } else if (moovChild.type === 'meta') {
          parseMeta(bytes, view, childContentStart, childEnd, out, fallbackAlbumArtist);
        }

        moovOffset += moovChild.size;
      }
    }

    offset += topBox.size;
  }

  if (!out.artist && fallbackAlbumArtist.value) {
    out.artist = fallbackAlbumArtist.value;
  }

  return out;
}
