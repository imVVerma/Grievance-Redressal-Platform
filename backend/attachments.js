const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_FILES_PER_SUBMISSION = 3;

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function uploadsDir() {
  return process.env.GAP_UPLOADS_DIR || path.join(__dirname, 'uploads');
}

function ensureUploadsDir() {
  const dir = uploadsDir();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Inspect magic bytes rather than trusting client-supplied MIME types or file extensions.
 */
function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

/**
 * Strip EXIF, XMP, IPTC, GPS, and text comment segments from JPEG buffers.
 * Keeps SOI, APP0 (JFIF), quantization/Huffman/frame tables, and SOS..EOI image data.
 */
function stripJpegMetadata(buf) {
  const out = [buf.subarray(0, 2)]; // SOI (FF D8)
  let offset = 2;

  while (offset + 1 < buf.length) {
    if (buf[offset] !== 0xff) break;

    // Skip fill bytes (FF FF ...)
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) break;

    const marker = buf[offset];
    offset += 1;

    // EOI (D9) or SOS (DA): SOS begins entropy-coded scan until EOI
    if (marker === 0xd9) {
      out.push(Buffer.from([0xff, 0xd9]));
      break;
    }
    if (marker === 0xda) {
      out.push(buf.subarray(offset - 2));
      break;
    }

    // Standalone markers (RSTn, TEM)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(Buffer.from([0xff, marker]));
      continue;
    }

    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;

    // Drop APP1..APP15 (E1..EF: EXIF, XMP, IPTC, ICC) and COM (FE: comments)
    const isMetadataSegment = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!isMetadataSegment) {
      out.push(buf.subarray(offset - 2, offset + segLen));
    }

    offset += segLen;
  }

  return Buffer.concat(out);
}

/**
 * Strip ancillary metadata chunks (eXIf, tEXt, zTXt, iTXt, tIME) from PNG buffers.
 */
function stripPngMetadata(buf) {
  const STRIP_CHUNKS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
  const out = [buf.subarray(0, 8)]; // PNG signature
  let offset = 8;

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const totalChunkLen = 12 + length; // length(4) + type(4) + data(length) + crc(4)
    if (offset + totalChunkLen > buf.length) break;

    if (!STRIP_CHUNKS.has(type)) {
      out.push(buf.subarray(offset, offset + totalChunkLen));
    }
    offset += totalChunkLen;
    if (type === 'IEND') break;
  }

  return Buffer.concat(out);
}

/**
 * Strip EXIF, XMP, and ICCP chunks from WebP RIFF containers.
 */
function stripWebpMetadata(buf) {
  const STRIP_CHUNKS = new Set(['EXIF', 'XMP ', 'ICCP']);
  const chunks = [];
  let offset = 12; // After "RIFF" + size(4) + "WEBP"

  while (offset + 8 <= buf.length) {
    const fourcc = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    const paddedSize = size + (size % 2);
    const totalLen = 8 + paddedSize;
    if (offset + 8 + size > buf.length) break;

    if (!STRIP_CHUNKS.has(fourcc)) {
      const sliceEnd = Math.min(offset + totalLen, buf.length);
      let chunk = buf.subarray(offset, sliceEnd);
      // Clear EXIF/XMP/ICC flags in VP8X extended header if present
      if (fourcc === 'VP8X' && chunk.length >= 12) {
        chunk = Buffer.from(chunk);
        chunk[8] = chunk[8] & ~0x2c; // clear ICC(0x20), EXIF(0x08), XMP(0x04) bits
      }
      chunks.push(chunk);
    }
    offset += totalLen;
  }

  const payload = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + payload.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, payload]);
}

function stripImageMetadata(buf, mimeType) {
  if (mimeType === 'image/jpeg') return stripJpegMetadata(buf);
  if (mimeType === 'image/png') return stripPngMetadata(buf);
  if (mimeType === 'image/webp') return stripWebpMetadata(buf);
  return buf;
}

function saveSanitizedImage(buf) {
  const mimeType = detectImageType(buf);
  if (!mimeType) return null;

  const cleaned = stripImageMetadata(buf, mimeType);
  const ext = MIME_TO_EXT[mimeType];
  const storedName = `${crypto.randomUUID()}.${ext}`;
  const dir = ensureUploadsDir();
  fs.writeFileSync(path.join(dir, storedName), cleaned);

  return {
    storedName,
    mimeType,
    sizeBytes: cleaned.length,
  };
}

module.exports = {
  MAX_FILE_SIZE_BYTES,
  MAX_FILES_PER_SUBMISSION,
  detectImageType,
  stripImageMetadata,
  saveSanitizedImage,
  uploadsDir,
};
