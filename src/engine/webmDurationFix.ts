/**
 * Lightweight zero-dependency WebM EBML Duration patcher.
 * Ensures MediaRecorder-produced .webm blobs contain a valid Info -> Duration element
 * so video players display the true length and support seeking instead of showing a live stream.
 */

function readVintLength(firstByte: number): number {
  if (firstByte === 0) return 0;
  let mask = 0x80;
  let len = 1;
  while ((firstByte & mask) === 0 && len < 8) {
    mask >>= 1;
    len++;
  }
  return len;
}

function readVintSize(bytes: Uint8Array, offset: number): { value: number; length: number; unknown: boolean } {
  if (offset >= bytes.length) return { value: 0, length: 0, unknown: true };
  const length = readVintLength(bytes[offset]);
  if (length === 0 || offset + length > bytes.length) {
    return { value: 0, length: 0, unknown: true };
  }
  const firstMask = (1 << (8 - length)) - 1;
  let value = bytes[offset] & firstMask;
  let allOnes = value === firstMask;
  for (let i = 1; i < length; i++) {
    const b = bytes[offset + i];
    if (b !== 0xff) allOnes = false;
    value = value * 256 + b;
  }
  return { value, length, unknown: allOnes };
}

function writeVintSize(value: number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let v = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  out[0] |= 1 << (8 - length);
  return out;
}

function readElementId(bytes: Uint8Array, offset: number): { id: number; length: number } {
  if (offset >= bytes.length) return { id: 0, length: 0 };
  const length = readVintLength(bytes[offset]);
  if (length === 0 || length > 4 || offset + length > bytes.length) {
    return { id: 0, length: 0 };
  }
  let id = 0;
  for (let i = 0; i < length; i++) {
    id = id * 256 + bytes[offset + i];
  }
  return { id, length };
}

function readUintBE(bytes: Uint8Array, offset: number, length: number): number {
  let val = 0;
  for (let i = 0; i < length; i++) {
    val = val * 256 + bytes[offset + i];
  }
  return val;
}

export async function patchWebmDuration(blob: Blob, durationMs: number): Promise<Blob> {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return blob;

  try {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);

    // 1. Verify EBML header (0x1A45DFA3) and skip past it to Segment (0x18538067)
    let pos = 0;
    const ebmlId = readElementId(bytes, pos);
    if (ebmlId.id !== 0x1a45dfa3) return blob;
    pos += ebmlId.length;
    const ebmlSize = readVintSize(bytes, pos);
    if (ebmlSize.length === 0) return blob;
    pos += ebmlSize.length + ebmlSize.value;

    // 2. Locate Segment (0x18538067)
    const segId = readElementId(bytes, pos);
    if (segId.id !== 0x18538067) return blob;
    const segSizeOffset = pos + segId.length;
    const segSize = readVintSize(bytes, segSizeOffset);
    if (segSize.length === 0) return blob;

    const segDataStart = segSizeOffset + segSize.length;
    const scanLimit = Math.min(bytes.length, segDataStart + 65536);

    // 3. Find Info (0x1549A966) inside Segment
    let cursor = segDataStart;
    while (cursor < scanLimit) {
      const elId = readElementId(bytes, cursor);
      if (elId.length === 0) break;
      const elSizeOffset = cursor + elId.length;
      const elSize = readVintSize(bytes, elSizeOffset);
      if (elSize.length === 0) break;
      const elDataStart = elSizeOffset + elSize.length;

      if (elId.id === 0x1549a966 && !elSize.unknown) {
        const infoEnd = Math.min(bytes.length, elDataStart + elSize.value);

        // Scan Info children for TimestampScale (0x2AD7B1) and existing Duration (0x4489)
        let timestampScale = 1_000_000; // default 1ms in ns
        let durationDataOffset = -1;
        let durationDataLen = 0;

        let c = elDataStart;
        while (c < infoEnd) {
          const cid = readElementId(bytes, c);
          if (cid.length === 0) break;
          const csize = readVintSize(bytes, c + cid.length);
          if (csize.length === 0) break;
          const cdata = c + cid.length + csize.length;

          if (cid.id === 0x2ad7b1 && csize.value > 0 && csize.value <= 8) {
            timestampScale = readUintBE(bytes, cdata, csize.value);
          } else if (cid.id === 0x4489) {
            durationDataOffset = cdata;
            durationDataLen = csize.value;
          }

          c = cdata + csize.value;
        }

        // Convert ms to WebM duration units (ns / timestampScale)
        const durationInUnits = (durationMs * 1_000_000) / Math.max(1, timestampScale);

        // Case A: Duration element already exists -> patch in-place
        if (durationDataOffset >= 0 && (durationDataLen === 4 || durationDataLen === 8)) {
          const patched = bytes.slice();
          const view = new DataView(patched.buffer, patched.byteOffset, patched.byteLength);
          if (durationDataLen === 4) {
            view.setFloat32(durationDataOffset, durationInUnits, false);
          } else {
            view.setFloat64(durationDataOffset, durationInUnits, false);
          }
          return new Blob([patched], { type: blob.type || 'video/webm' });
        }

        // Case B: Insert 11-byte Duration element (ID 0x4489 + VINT size 0x88 + float64 BE) at end of Info
        const durationEl = new Uint8Array(11);
        durationEl[0] = 0x44;
        durationEl[1] = 0x89;
        durationEl[2] = 0x88; // size = 8
        new DataView(durationEl.buffer).setFloat64(3, durationInUnits, false);

        const newInfoSize = elSize.value + durationEl.length;
        const maxInfoForLen = Math.pow(2, 7 * elSize.length) - 2;
        if (newInfoSize > maxInfoForLen) {
          // Info VINT width would overflow; leave original blob untouched
          return blob;
        }

        const out = new Uint8Array(bytes.length + durationEl.length);
        out.set(bytes.subarray(0, infoEnd), 0);
        out.set(durationEl, infoEnd);
        out.set(bytes.subarray(infoEnd), infoEnd + durationEl.length);

        // Update Info size VINT
        out.set(writeVintSize(newInfoSize, elSize.length), elSizeOffset);

        // If Segment size is finite (not unknown 0x01FFFFFFFFFFFFFF), bump it by 11 bytes too
        if (!segSize.unknown) {
          const newSegSize = segSize.value + durationEl.length;
          const maxSegForLen = Math.pow(2, 7 * segSize.length) - 2;
          if (newSegSize <= maxSegForLen) {
            out.set(writeVintSize(newSegSize, segSize.length), segSizeOffset);
          }
        }

        return new Blob([out], { type: blob.type || 'video/webm' });
      }

      if (elSize.unknown) break;
      cursor = elDataStart + elSize.value;
    }

    return blob;
  } catch {
    return blob;
  }
}
