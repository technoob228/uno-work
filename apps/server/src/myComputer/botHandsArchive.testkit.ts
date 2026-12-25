/**
 * Minimal ZIP and USTAR TAR builders for archive inspection tests.
 *
 * @module myComputer/botHandsArchive.testkit
 */

/** Build a valid stored ZIP buffer (local headers + central directory + EOCD). */
export function buildZip(
  entries: ReadonlyArray<{
    readonly name: string;
    readonly data?: Buffer;
    readonly flags?: number;
    readonly method?: number;
  }>,
): Buffer {
  const localParts: Array<Buffer> = [];
  const cdParts: Array<Buffer> = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const data = entry.data ?? Buffer.alloc(0);
    const flags = (entry.flags ?? 0) | 0x0800; // UTF-8 filename flag
    const method = entry.method ?? 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

/** Build a valid USTAR tar buffer with proper checksums. */
export function buildTar(
  entries: ReadonlyArray<{
    readonly name: string;
    readonly data?: Buffer;
    readonly typeflag?: string;
    readonly linkname?: string;
  }>,
): Buffer {
  const blocks: Array<Buffer> = [];
  for (const entry of entries) {
    const data = entry.data ?? Buffer.alloc(0);
    const header = Buffer.alloc(512, 0);
    Buffer.from(entry.name, "utf8").copy(header, 0, 0, 100);
    Buffer.from("0000644\0", "ascii").copy(header, 100);
    Buffer.from("0000000\0", "ascii").copy(header, 108);
    Buffer.from("0000000\0", "ascii").copy(header, 116);
    Buffer.from(`${data.length.toString(8).padStart(11, "0")}\0`, "ascii").copy(header, 124);
    Buffer.from("00000000000\0", "ascii").copy(header, 136);
    header.fill(0x20, 148, 156);
    header[156] = (entry.typeflag ?? "0").charCodeAt(0);
    if (entry.linkname) {
      Buffer.from(entry.linkname, "utf8").copy(header, 157, 0, 100);
    }
    Buffer.from("ustar\0", "ascii").copy(header, 257);
    Buffer.from("00", "ascii").copy(header, 263);

    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i]!;
    Buffer.from(`${sum.toString(8).padStart(6, "0")}\0 `, "ascii").copy(header, 148);

    blocks.push(header);
    if (data.length > 0) {
      const pad = (512 - (data.length % 512)) % 512;
      blocks.push(data, Buffer.alloc(pad, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}
