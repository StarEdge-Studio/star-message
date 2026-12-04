import {
  bytesToUtf8,
  concatBytes,
  FILE_CHUNK_MAX_PAYLOAD,
  hashSha256,
  toHex,
  utf8ToBytes,
  zeroize,
} from './primitives';

export interface FileChunkMeta {
  fid: string;
  idx: number;
  tot: number;
}

export interface PreparedMedia {
  bytes: Uint8Array;
  name: string;
  mimeType: string;
  isImage: boolean;
  width?: number;
  height?: number;
  exifStripped: boolean;
  sha256Hex: string;
}

// Reserve up to 256 bytes for compact JSON chunk header inside the 256 KiB uniform chunk block.
export const MAX_RAW_DATA_PER_CHUNK = FILE_CHUNK_MAX_PAYLOAD - 256;

const RASTER_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/bmp',
  'image/avif',
]);

export function isPreviewableImageMime(mime: string): boolean {
  return RASTER_IMAGE_MIMES.has(mime.toLowerCase()) || mime.toLowerCase() === 'image/gif';
}

/**
 * Strips EXIF / GPS / camera metadata from raster images client-side by decoding pixels
 * onto an ephemeral offscreen canvas before encryption.
 * Animated GIFs and non-raster files (including SVG, treated as downloadable files for safety)
 * are preserved as raw bytes without HTML execution.
 */
export async function prepareFileForEncryption(
  file: File,
  stripExif: boolean,
): Promise<PreparedMedia> {
  const mimeLower = (file.type || 'application/octet-stream').toLowerCase();
  const isRaster = RASTER_IMAGE_MIMES.has(mimeLower);
  const isImage = isPreviewableImageMime(mimeLower);

  if (isRaster && stripExif && typeof document !== 'undefined') {
    try {
      const cleaned = await reencodeCanvasWithoutExif(file, mimeLower);
      const bytes = new Uint8Array(await cleaned.blob.arrayBuffer());
      const sha256Hex = toHex(hashSha256(bytes));
      return {
        bytes,
        name: file.name,
        mimeType: cleaned.mimeType,
        isImage: true,
        width: cleaned.width,
        height: cleaned.height,
        exifStripped: true,
        sha256Hex,
      };
    } catch {
      // Fall back to original bytes if browser cannot decode exotic image format.
    }
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256Hex = toHex(hashSha256(bytes));

  let width: number | undefined;
  let height: number | undefined;
  if (isImage && typeof Image !== 'undefined') {
    try {
      const dims = await measureImageDimensions(file);
      width = dims.width;
      height = dims.height;
    } catch {
      // Ignore dimension probe failures.
    }
  }

  return {
    bytes,
    name: file.name,
    mimeType: mimeLower,
    isImage,
    width,
    height,
    exifStripped: false,
    sha256Hex,
  };
}

async function reencodeCanvasWithoutExif(
  file: File,
  mimeLower: string,
): Promise<{ blob: Blob; width: number; height: number; mimeType: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas unavailable');
    }
    ctx.drawImage(img, 0, 0, width, height);

    const outMime = mimeLower === 'image/png' ? 'image/png' : mimeLower === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const quality = outMime === 'image/png' ? undefined : 0.92;
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('canvas.toBlob failed'))),
        outMime,
        quality,
      );
    });
    // Wipe canvas pixels before discarding.
    ctx.clearRect(0, 0, width, height);
    canvas.width = 0;
    canvas.height = 0;
    return { blob, width, height, mimeType: outMime };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function measureImageDimensions(file: File): Promise<{ width: number; height: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    return { width: img.naturalWidth || img.width, height: img.naturalHeight || img.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image decode failed'));
    img.src = url;
  });
}

/**
 * Encodes a binary chunk payload as [2-byte BE headerLen][utf8(meta)][rawChunkBytes].
 */
export function encodeBinaryChunkPayload(meta: FileChunkMeta, chunkBytes: Uint8Array): Uint8Array {
  const metaBytes = utf8ToBytes(JSON.stringify(meta));
  if (metaBytes.length > 250) {
    throw new Error('Chunk metadata too large');
  }
  const lenBuf = new Uint8Array(2);
  lenBuf[0] = (metaBytes.length >> 8) & 0xff;
  lenBuf[1] = metaBytes.length & 0xff;
  return concatBytes(lenBuf, metaBytes, chunkBytes);
}

export function decodeBinaryChunkPayload(payload: Uint8Array): { meta: FileChunkMeta; data: Uint8Array } {
  if (payload.length < 2) {
    throw new Error('Binary chunk payload too short');
  }
  const metaLen = (payload[0] << 8) | payload[1];
  if (metaLen + 2 > payload.length) {
    throw new Error('Invalid binary chunk metadata length');
  }
  const meta = JSON.parse(bytesToUtf8(payload.subarray(2, 2 + metaLen))) as FileChunkMeta;
  const data = payload.slice(2 + metaLen);
  return { meta, data };
}

/**
 * Reassembles encrypted file chunks in RAM, verifies plaintext SHA-256 against the
 * encrypted manifest, and zeroizes intermediate buffers once complete or destroyed.
 */
export class FileReassembler {
  public readonly fileId: string;
  public readonly totalChunks: number;
  public readonly expectedSha256: string;
  public readonly mimeType: string;
  private chunks: Array<Uint8Array | null>;
  private receivedCount = 0;

  constructor(fileId: string, totalChunks: number, expectedSha256: string, mimeType: string) {
    this.fileId = fileId;
    this.totalChunks = totalChunks;
    this.expectedSha256 = expectedSha256;
    this.mimeType = mimeType;
    this.chunks = new Array<Uint8Array | null>(totalChunks).fill(null);
  }

  public addChunk(index: number, data: Uint8Array): { received: number; total: number; done: boolean } {
    if (index < 0 || index >= this.totalChunks) {
      throw new Error(`Chunk index ${index} out of bounds [0, ${this.totalChunks})`);
    }
    if (this.chunks[index] === null) {
      this.chunks[index] = data;
      this.receivedCount++;
    } else {
      zeroize(data);
    }
    return {
      received: this.receivedCount,
      total: this.totalChunks,
      done: this.receivedCount === this.totalChunks,
    };
  }

  public finalizeToBlob(): { blob: Blob; sha256Verified: boolean } {
    if (this.receivedCount !== this.totalChunks) {
      throw new Error('Cannot finalize incomplete file');
    }
    const parts = this.chunks as Uint8Array[];
    const merged = concatBytes(...parts);
    const actualSha = toHex(hashSha256(merged));
    const verified = actualSha === this.expectedSha256;
    const blob = new Blob([new Uint8Array(merged)], { type: this.mimeType || 'application/octet-stream' });

    // Zeroize raw RAM buffers after handing over to Blob.
    zeroize(merged);
    this.dispose();
    return { blob, sha256Verified: verified };
  }

  public dispose(): void {
    for (let i = 0; i < this.chunks.length; i++) {
      zeroize(this.chunks[i]);
      this.chunks[i] = null;
    }
    this.receivedCount = 0;
  }
}
