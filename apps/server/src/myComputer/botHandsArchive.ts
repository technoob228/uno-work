/**
 * Content-based archive inspection for bot file downloads (`botHandsFiles.ts`).
 *
 * Inspects files by magic bytes and structure (never by file extension):
 * - opaque compressed / archive formats (gzip, bzip2, xz, zstd, 7z, rar) are
 *   refused with a plain hint to copy files individually or as a zip;
 * - zip files (including docx/xlsx/pptx) have their central directory parsed
 *   and every entry path checked against `closedBotFilePath`; encrypted or
 *   unreadable central directories are refused;
 * - tar files have every header checked (including ustar prefix, GNU LongName,
 *   and PAX path/linkpath) against `closedBotFilePath`;
 * - ordinary non-archive files (pdf, png, plain binaries, text) pass untouched.
 *
 * Zero external dependencies; reads headers directly from disk.
 *
 * @module myComputer/botHandsArchive
 */
import { promises as fsp } from "node:fs";

import { normalizePosix } from "./trust/pathPolicy.ts";

export interface ArchiveRefusal {
  readonly reason: string;
  readonly message: string;
}

export type ClosedPathCheck = (absPath: string, home: string) => string | null;

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_CD_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_SPAN_SIG = 0x08074b50;
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP_EOCD_MIN_BYTES = 22;
const ZIP_EOCD_MAX_SCAN_BYTES = 22 + 65_535;
const ZIP_MAX_CD_BYTES = 32 * 1024 * 1024;
const TAR_BLOCK_BYTES = 512;
const TAR_MAX_META_BYTES = 256 * 1024;

const OPAQUE_ARCHIVES: ReadonlyArray<{
  readonly kind: string;
  readonly match: (head: Buffer) => boolean;
}> = [
  { kind: "gzip", match: (b) => b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b },
  {
    kind: "bzip2",
    match: (b) =>
      b.length >= 4 &&
      b[0] === 0x42 &&
      b[1] === 0x5a &&
      b[2] === 0x68 &&
      b[3]! >= 0x31 &&
      b[3]! <= 0x39,
  },
  {
    kind: "xz",
    match: (b) =>
      b.length >= 6 &&
      b[0] === 0xfd &&
      b[1] === 0x37 &&
      b[2] === 0x7a &&
      b[3] === 0x58 &&
      b[4] === 0x5a &&
      b[5] === 0x00,
  },
  {
    kind: "zstd",
    match: (b) => b.length >= 4 && b[0] === 0x28 && b[1] === 0xb5 && b[2] === 0x2f && b[3] === 0xfd,
  },
  {
    kind: "7z",
    match: (b) =>
      b.length >= 6 &&
      b[0] === 0x37 &&
      b[1] === 0x7a &&
      b[2] === 0xbc &&
      b[3] === 0xaf &&
      b[4] === 0x27 &&
      b[5] === 0x1c,
  },
  {
    kind: "rar",
    match: (b) =>
      b.length >= 7 &&
      b[0] === 0x52 &&
      b[1] === 0x61 &&
      b[2] === 0x72 &&
      b[3] === 0x21 &&
      b[4] === 0x1a &&
      b[5] === 0x07 &&
      (b[6] === 0x00 || (b.length >= 8 && b[6] === 0x01 && b[7] === 0x00)),
  },
];

async function readExact(fh: fsp.FileHandle, offset: number, length: number): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await fh.read(buf, done, length - done, offset + done);
    if (bytesRead === 0) break;
    done += bytesRead;
  }
  return done === length ? buf : buf.subarray(0, done);
}

/**
 * Checks a single archive entry name against `closedCheck` as a path under `home`
 * (and as an absolute path when the entry starts with `/`).
 */
function checkArchiveEntryName(
  rawName: string,
  home: string,
  closedCheck: ClosedPathCheck,
): ArchiveRefusal | null {
  if (rawName.includes("\0")) {
    return {
      reason: "archive contains invalid entry name",
      message: "Archive contains an unreadable entry name and cannot be copied.",
    };
  }
  const normalizedSlash = rawName.replaceAll("\\", "/").replace(/\/+$/, "");
  if (normalizedSlash === "" || normalizedSlash === ".") return null;

  const normHome = normalizePosix(home).replace(/\/+$/, "");
  const candidates = new Set<string>();
  const strippedLeading = normalizedSlash.replace(/^\/+/, "");
  if (strippedLeading.length > 0) {
    candidates.add(normalizePosix(`${normHome}/${strippedLeading}`));
    const safeParts = strippedLeading
      .split("/")
      .filter((part) => part !== "" && part !== "." && part !== "..");
    if (safeParts.length > 0) {
      candidates.add(normalizePosix(`${normHome}/${safeParts.join("/")}`));
    }
  }
  if (normalizedSlash.startsWith("/")) {
    candidates.add(normalizePosix(normalizedSlash));
  }

  for (const candidate of candidates) {
    const hit = closedCheck(candidate, normHome);
    if (hit !== null) {
      return {
        reason: `archive contains closed entry (${normalizedSlash}: ${hit})`,
        message: `Archive contains a file closed to bots: ${normalizedSlash} (${hit}).`,
      };
    }
  }
  return null;
}

/** Extract Info-ZIP Unicode Path Extra Field (header ID 0x7075) if present. */
function unicodeExtraPath(extra: Buffer): string | null {
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const id = extra.readUInt16LE(pos);
    const len = extra.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + len > extra.length) break;
    if (id === 0x7075 && len >= 5 && extra[pos] === 1) {
      return extra.subarray(pos + 5, pos + len).toString("utf8");
    }
    pos += len;
  }
  return null;
}

interface ZipDirectoryInfo {
  readonly cdOffset: number;
  readonly cdSize: number;
  readonly totalEntries: number;
  readonly eocdFileOffset: number;
}

async function locateZipCentralDirectory(
  fh: fsp.FileHandle,
  fileSize: number,
): Promise<{ readonly ok: true; readonly info: ZipDirectoryInfo } | { readonly ok: false }> {
  if (fileSize < ZIP_EOCD_MIN_BYTES) return { ok: false };
  const scanLen = Math.min(fileSize, ZIP_EOCD_MAX_SCAN_BYTES);
  const scanStart = fileSize - scanLen;
  const tail = await readExact(fh, scanStart, scanLen);
  if (tail.length !== scanLen) return { ok: false };

  let eocdPos = -1;
  for (let i = tail.length - ZIP_EOCD_MIN_BYTES; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) !== ZIP_EOCD_SIG) continue;
    const commentLen = tail.readUInt16LE(i + 20);
    if (i + ZIP_EOCD_MIN_BYTES + commentLen === tail.length) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) return { ok: false };

  const eocdFileOffset = scanStart + eocdPos;
  const diskNum = tail.readUInt16LE(eocdPos + 4);
  const cdStartDisk = tail.readUInt16LE(eocdPos + 6);
  let totalEntries = tail.readUInt16LE(eocdPos + 10);
  let cdSize = tail.readUInt32LE(eocdPos + 12);
  let cdOffset = tail.readUInt32LE(eocdPos + 16);

  const needsZip64 =
    diskNum === 0xffff ||
    cdStartDisk === 0xffff ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff;

  let cdUpperBound = eocdFileOffset;
  if (needsZip64) {
    if (eocdFileOffset < 20) return { ok: false };
    const loc = await readExact(fh, eocdFileOffset - 20, 20);
    if (loc.length !== 20 || loc.readUInt32LE(0) !== ZIP64_EOCD_LOCATOR_SIG) {
      return { ok: false };
    }
    const locDisk = loc.readUInt32LE(4);
    const totalDisks = loc.readUInt32LE(16);
    if (locDisk !== 0 || totalDisks > 1) return { ok: false };
    const zip64Offset = Number(loc.readBigUInt64LE(8));
    if (!Number.isSafeInteger(zip64Offset) || zip64Offset < 0 || zip64Offset + 56 > fileSize) {
      return { ok: false };
    }
    const z64 = await readExact(fh, zip64Offset, 56);
    if (z64.length !== 56 || z64.readUInt32LE(0) !== ZIP64_EOCD_SIG) return { ok: false };
    const z64Disk = z64.readUInt32LE(16);
    const z64CdDisk = z64.readUInt32LE(20);
    if (z64Disk !== 0 || z64CdDisk !== 0) return { ok: false };
    totalEntries = Number(z64.readBigUInt64LE(32));
    cdSize = Number(z64.readBigUInt64LE(40));
    cdOffset = Number(z64.readBigUInt64LE(48));
    cdUpperBound = zip64Offset;
  } else if (diskNum !== 0 || cdStartDisk !== 0) {
    return { ok: false };
  }

  if (
    !Number.isSafeInteger(totalEntries) ||
    !Number.isSafeInteger(cdSize) ||
    !Number.isSafeInteger(cdOffset) ||
    totalEntries < 0 ||
    cdSize < 0 ||
    cdOffset < 0 ||
    cdSize > ZIP_MAX_CD_BYTES ||
    cdOffset + cdSize > cdUpperBound
  ) {
    return { ok: false };
  }

  return { ok: true, info: { cdOffset, cdSize, totalEntries, eocdFileOffset: cdUpperBound } };
}

async function inspectZip(
  fh: fsp.FileHandle,
  fileSize: number,
  home: string,
  closedCheck: ClosedPathCheck,
  strict: boolean,
): Promise<ArchiveRefusal | null> {
  const located = await locateZipCentralDirectory(fh, fileSize);
  if (!located.ok) {
    return strict
      ? {
          reason: "unreadable zip central directory",
          message: "Zip archive central directory could not be read or is encrypted.",
        }
      : null;
  }
  const { cdOffset, cdSize, totalEntries, eocdFileOffset } = located.info;
  if (totalEntries === 0 && cdSize === 0) return null;

  // Support self-extracting zips where offsets are relative to the start of the zip payload.
  let actualCdOffset = cdOffset;
  let cdBuf = await readExact(fh, actualCdOffset, cdSize);
  if (cdBuf.length !== cdSize || cdBuf.length < 4 || cdBuf.readUInt32LE(0) !== ZIP_CD_SIG) {
    const shiftedOffset = eocdFileOffset - cdSize;
    if (shiftedOffset >= 0 && shiftedOffset !== actualCdOffset) {
      const shiftedBuf = await readExact(fh, shiftedOffset, cdSize);
      if (
        shiftedBuf.length === cdSize &&
        shiftedBuf.length >= 4 &&
        shiftedBuf.readUInt32LE(0) === ZIP_CD_SIG
      ) {
        actualCdOffset = shiftedOffset;
        cdBuf = shiftedBuf;
      } else {
        return strict
          ? {
              reason: "unreadable zip central directory",
              message: "Zip archive central directory could not be read or is encrypted.",
            }
          : null;
      }
    } else {
      return strict
        ? {
            reason: "unreadable zip central directory",
            message: "Zip archive central directory could not be read or is encrypted.",
          }
        : null;
    }
  }

  let cursor = 0;
  let parsedEntries = 0;
  while (cursor < cdBuf.length) {
    if (cursor + 46 > cdBuf.length || cdBuf.readUInt32LE(cursor) !== ZIP_CD_SIG) {
      return {
        reason: "corrupt zip central directory",
        message: "Zip archive central directory could not be read.",
      };
    }
    const flags = cdBuf.readUInt16LE(cursor + 8);
    const method = cdBuf.readUInt16LE(cursor + 10);
    if (
      (flags & 0x0001) !== 0 ||
      (flags & 0x0040) !== 0 ||
      (flags & 0x2000) !== 0 ||
      method === 99
    ) {
      return {
        reason: "encrypted zip archive",
        message: "Encrypted zip archives cannot be copied.",
      };
    }
    const nameLen = cdBuf.readUInt16LE(cursor + 28);
    const extraLen = cdBuf.readUInt16LE(cursor + 30);
    const commentLen = cdBuf.readUInt16LE(cursor + 32);
    const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
    if (nextCursor > cdBuf.length) {
      return {
        reason: "truncated zip central directory",
        message: "Zip archive central directory could not be read.",
      };
    }

    const nameSlice = cdBuf.subarray(cursor + 46, cursor + 46 + nameLen);
    const extraSlice = cdBuf.subarray(cursor + 46 + nameLen, cursor + 46 + nameLen + extraLen);
    const rawName = nameSlice.toString("utf8");
    const refusal = checkArchiveEntryName(rawName, home, closedCheck);
    if (refusal !== null) return refusal;

    const unicodeName = unicodeExtraPath(extraSlice);
    if (unicodeName !== null) {
      const unicodeRefusal = checkArchiveEntryName(unicodeName, home, closedCheck);
      if (unicodeRefusal !== null) return unicodeRefusal;
    }

    parsedEntries += 1;
    cursor = nextCursor;
  }

  if (parsedEntries !== totalEntries) {
    return {
      reason: "incomplete zip central directory",
      message: "Zip archive central directory could not be read.",
    };
  }
  return null;
}

function isZeroBlock(block: Buffer): boolean {
  for (let i = 0; i < block.length; i += 1) {
    if (block[i] !== 0) return false;
  }
  return true;
}

function readTarString(buf: Buffer, start: number, length: number): string {
  const slice = buf.subarray(start, start + length);
  const nul = slice.indexOf(0);
  return (nul >= 0 ? slice.subarray(0, nul) : slice).toString("utf8");
}

function parseTarOctal(buf: Buffer, start: number, length: number): number | null {
  const text = readTarString(buf, start, length).trim();
  if (text.length === 0) return 0;
  if (!/^[0-7]+$/.test(text)) return null;
  const value = Number.parseInt(text, 8);
  return Number.isSafeInteger(value) ? value : null;
}

function parseTarSize(block: Buffer): number | null {
  const first = block[124]!;
  // GNU base-256 size encoding (high bit set)
  if ((first & 0x80) !== 0) {
    if ((first & 0x40) !== 0) return null; // negative
    let value = BigInt(first & 0x3f);
    for (let i = 125; i < 136; i += 1) {
      value = (value << 8n) | BigInt(block[i]!);
    }
    const num = Number(value);
    return Number.isSafeInteger(num) && num >= 0 ? num : null;
  }
  return parseTarOctal(block, 124, 12);
}

function validTarChecksum(block: Buffer): boolean {
  const rawField = readTarString(block, 148, 8).trim();
  if (rawField.length === 0 || !/^[0-7]+$/.test(rawField)) return false;
  const expected = Number.parseInt(rawField, 8);
  let unsignedSum = 0;
  let signedSum = 0;
  for (let i = 0; i < TAR_BLOCK_BYTES; i += 1) {
    const byte = i >= 148 && i < 156 ? 0x20 : block[i]!;
    unsignedSum += byte;
    signedSum += byte > 127 ? byte - 256 : byte;
  }
  return expected === unsignedSum || expected === signedSum;
}

const VALID_TAR_TYPEFLAGS = new Set([
  0,
  "0".charCodeAt(0),
  "1".charCodeAt(0),
  "2".charCodeAt(0),
  "3".charCodeAt(0),
  "4".charCodeAt(0),
  "5".charCodeAt(0),
  "6".charCodeAt(0),
  "7".charCodeAt(0),
  "g".charCodeAt(0),
  "x".charCodeAt(0),
  "L".charCodeAt(0),
  "K".charCodeAt(0),
  "S".charCodeAt(0),
  "D".charCodeAt(0),
  "M".charCodeAt(0),
  "N".charCodeAt(0),
  "V".charCodeAt(0),
  "X".charCodeAt(0),
]);

function looksLikeTarHeader(block: Buffer): boolean {
  if (block.length < TAR_BLOCK_BYTES || isZeroBlock(block)) return false;
  if (!validTarChecksum(block)) return false;
  const magic = block.subarray(257, 263).toString("latin1");
  if (magic === "ustar\0" || magic === "ustar ") return true;
  // V7 tar without ustar magic: require valid mode, size, typeflag, and printable name start.
  const first = block[0]!;
  if (first < 0x20 || first > 0x7e) return false;
  if (!VALID_TAR_TYPEFLAGS.has(block[156]!)) return false;
  return parseTarOctal(block, 100, 8) !== null && parseTarSize(block) !== null;
}

function parsePaxRecords(data: Buffer): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  let pos = 0;
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos);
    if (space <= pos) break;
    const recLen = Number.parseInt(data.subarray(pos, space).toString("ascii"), 10);
    if (!Number.isInteger(recLen) || recLen <= space - pos + 1 || pos + recLen > data.length) {
      break;
    }
    const record = data.subarray(space + 1, pos + recLen).toString("utf8");
    const trimmed = record.endsWith("\n") ? record.slice(0, -1) : record;
    const eq = trimmed.indexOf("=");
    if (eq > 0) {
      out.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
    }
    pos += recLen;
  }
  return out;
}

async function inspectTar(
  fh: fsp.FileHandle,
  fileSize: number,
  home: string,
  closedCheck: ClosedPathCheck,
): Promise<ArchiveRefusal | null> {
  let offset = 0;
  let nextLongName: string | null = null;
  let nextLongLink: string | null = null;
  let nextPaxPath: string | null = null;
  let nextPaxLink: string | null = null;
  let globalPaxPath: string | null = null;

  while (offset + TAR_BLOCK_BYTES <= fileSize) {
    const block = await readExact(fh, offset, TAR_BLOCK_BYTES);
    if (block.length !== TAR_BLOCK_BYTES) {
      return {
        reason: "truncated tar header",
        message: "Tar archive headers could not be read.",
      };
    }
    if (isZeroBlock(block)) return null;
    if (!validTarChecksum(block)) {
      return {
        reason: "corrupt tar header",
        message: "Tar archive headers could not be read.",
      };
    }
    const entrySize = parseTarSize(block);
    if (entrySize === null || offset + TAR_BLOCK_BYTES + entrySize > fileSize) {
      return {
        reason: "invalid tar entry size",
        message: "Tar archive headers could not be read.",
      };
    }

    const typeflag = String.fromCharCode(block[156]!);
    const dataOffset = offset + TAR_BLOCK_BYTES;
    const paddedData = Math.ceil(entrySize / TAR_BLOCK_BYTES) * TAR_BLOCK_BYTES;

    if (typeflag === "L" || typeflag === "K") {
      if (entrySize > TAR_MAX_META_BYTES) {
        return {
          reason: "oversized tar metadata header",
          message: "Tar archive headers could not be read.",
        };
      }
      const meta = await readExact(fh, dataOffset, entrySize);
      const nul = meta.indexOf(0);
      const value = (nul >= 0 ? meta.subarray(0, nul) : meta).toString("utf8");
      if (typeflag === "L") nextLongName = value;
      else nextLongLink = value;
      offset = dataOffset + paddedData;
      continue;
    }

    if (typeflag === "x" || typeflag === "X" || typeflag === "g") {
      if (entrySize > TAR_MAX_META_BYTES) {
        return {
          reason: "oversized tar PAX header",
          message: "Tar archive headers could not be read.",
        };
      }
      const meta = await readExact(fh, dataOffset, entrySize);
      const records = parsePaxRecords(meta);
      if (typeflag === "g") {
        globalPaxPath = records.get("path") ?? globalPaxPath;
      } else {
        nextPaxPath = records.get("path") ?? nextPaxPath;
        nextPaxLink = records.get("linkpath") ?? nextPaxLink;
      }
      offset = dataOffset + paddedData;
      continue;
    }

    const baseName = readTarString(block, 0, 100);
    const prefix = readTarString(block, 345, 155);
    const ustarName = prefix ? `${prefix}/${baseName}` : baseName;
    const linkName = readTarString(block, 157, 100);

    const namesToCheck = [
      ustarName,
      nextLongName,
      nextPaxPath,
      globalPaxPath,
      linkName,
      nextLongLink,
      nextPaxLink,
    ].filter((value): value is string => typeof value === "string" && value.length > 0);

    nextLongName = null;
    nextLongLink = null;
    nextPaxPath = null;
    nextPaxLink = null;

    for (const candidate of namesToCheck) {
      const refusal = checkArchiveEntryName(candidate, home, closedCheck);
      if (refusal !== null) return refusal;
    }

    offset = dataOffset + paddedData;
  }

  return null;
}

/**
 * Inspects a downloaded file on disk before releasing it to a bot.
 * Returns null when the file may be released, or an {@link ArchiveRefusal}.
 */
export async function inspectArchiveForBot(
  filePath: string,
  fileSize: number,
  home: string,
  closedCheck: ClosedPathCheck,
): Promise<ArchiveRefusal | null> {
  if (fileSize === 0) return null;
  const fh = await fsp.open(filePath, "r");
  try {
    const head = await readExact(fh, 0, Math.min(fileSize, TAR_BLOCK_BYTES));
    for (const opaque of OPAQUE_ARCHIVES) {
      if (opaque.match(head)) {
        return {
          reason: `opaque archive (${opaque.kind})`,
          message: `Compressed archives (${opaque.kind}) cannot be copied directly. Copy the files one by one, or pack them as a zip.`,
        };
      }
    }

    if (head.length >= 4) {
      const sig = head.readUInt32LE(0);
      if (sig === ZIP_LOCAL_SIG || sig === ZIP_EOCD_SIG || sig === ZIP_SPAN_SIG) {
        return await inspectZip(fh, fileSize, home, closedCheck, true);
      }
    }

    if (head.length >= TAR_BLOCK_BYTES && looksLikeTarHeader(head)) {
      return await inspectTar(fh, fileSize, home, closedCheck);
    }

    // Also catch zip archives with a prepended header (e.g. self-extracting zips).
    if (fileSize >= ZIP_EOCD_MIN_BYTES) {
      const tailZip = await inspectZip(fh, fileSize, home, closedCheck, false);
      if (tailZip !== null) return tailZip;
    }

    return null;
  } finally {
    await fh.close().catch(() => undefined);
  }
}
