import { inflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_CAPTURE_BYTES = 1_024;

export function inspectPng(
  bytes: Buffer,
  expectedWidth: number,
  expectedHeight: number,
): { ok: true } | { ok: false; detail: string } {
  if (bytes.length < MIN_CAPTURE_BYTES) {
    return { ok: false, detail: `PNG is only ${bytes.length} bytes.` };
  }
  if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return { ok: false, detail: "PNG signature is missing." };
  }
  let offset = PNG_SIGNATURE.length;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = -1;
  let sawHeader = false;
  let sawEnd = false;
  const imageData: Buffer[] = [];
  try {
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset);
      const typeStart = offset + 4;
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      const crcOffset = dataEnd;
      if (crcOffset + 4 > bytes.length) throw new Error("PNG chunk is truncated.");
      const type = bytes.subarray(typeStart, dataStart).toString("ascii");
      const expectedCrc = bytes.readUInt32BE(crcOffset);
      const actualCrc = crc32(bytes.subarray(typeStart, dataEnd));
      if (expectedCrc !== actualCrc) throw new Error(`PNG ${type} checksum is invalid.`);
      const data = bytes.subarray(dataStart, dataEnd);
      if (type === "IHDR") {
        if (sawHeader || length !== 13) throw new Error("PNG header is invalid.");
        sawHeader = true;
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        bitDepth = data[8] ?? 0;
        colorType = data[9] ?? -1;
        interlace = data[12] ?? -1;
      } else if (type === "IDAT") {
        imageData.push(data);
      } else if (type === "IEND") {
        sawEnd = true;
        break;
      }
      offset = crcOffset + 4;
    }
    if (!sawHeader || !sawEnd || imageData.length === 0) {
      throw new Error("PNG is missing required image chunks.");
    }
    if (width !== expectedWidth || height !== expectedHeight) {
      throw new Error(`PNG is ${width}×${height}; expected ${expectedWidth}×${expectedHeight}.`);
    }
    if (interlace !== 0) throw new Error("Interlaced PNG captures are unsupported.");
    const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType];
    if (!channels || ![1, 2, 4, 8, 16].includes(bitDepth)) {
      throw new Error("PNG color format is unsupported.");
    }
    const scanlineBytes = Math.ceil((width * channels * bitDepth) / 8);
    const inflated = inflateSync(Buffer.concat(imageData), {
      maxOutputLength: (scanlineBytes + 1) * height + 1,
    });
    if (inflated.length !== (scanlineBytes + 1) * height) {
      throw new Error("PNG pixel payload does not match its dimensions.");
    }
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error && error.message ? error.message : "PNG is invalid.",
    };
  }
  return { ok: true };
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
