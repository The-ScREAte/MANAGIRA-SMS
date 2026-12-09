"use strict";
// A small streaming ZIP writer (no dependency): entries are written one after another as their data
// arrives, so an archive of any size passes through a few hundred kilobytes of memory and never touches
// the server's disk. Each entry has a data descriptor (sizes and CRC come after the data), names are
// UTF-8, and an entry may be marked `zip64` (table data, whose size is not known in advance, may pass
// 4 GB); the end of the archive switches to ZIP64 records when the archive is large. Read back by
// unzip, Python's zipfile, macOS Archive Utility and Windows Explorer; tests/schoolExport.test.js checks it.
const zlib = require("zlib");
const { Transform, Writable } = require("stream");
const { pipeline } = require("stream/promises");

const U32 = 0xffffffff;
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buffer, previous = 0) {
  if (typeof zlib.crc32 === "function") return zlib.crc32(buffer, previous);
  let c = (previous ^ U32) >>> 0;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ U32) >>> 0;
}

function dosTime(date) {
  const d = date instanceof Date ? date : new Date();
  const year = Math.max(1980, d.getUTCFullYear());
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

// A name is made only from the code's own parts; this is the last check: no folder escapes, no absolute path.
function safeEntryName(name) {
  const text = String(name || "").replace(/\\/g, "/");
  if (!text || text.startsWith("/") || /(^|\/)\.\.?(\/|$)/.test(text) || /[\u0000-\u001f]/.test(text) || Buffer.byteLength(text) > 1000) {
    throw new Error(`The archive refuses the name ${JSON.stringify(text.slice(0, 80))}.`);
  }
  return text;
}

class ZipWriter {
  // `output` is any Writable that is not ended by this class; call finish() then end it yourself.
  constructor(output, { level = 4, now = () => new Date() } = {}) {
    this.output = output;
    this.level = level;
    this.now = now;
    this.offset = 0;
    this.entries = [];
    this.names = new Set();
    this.failed = null;
    output.once("error", (error) => { this.failed = error; });
  }

  async write(buffer) {
    if (this.failed) throw this.failed;
    this.offset += buffer.length;
    if (!this.output.write(buffer)) {
      await new Promise((resolve, reject) => {
        const done = () => { this.output.off("error", fail); resolve(); };
        const fail = (error) => { this.output.off("drain", done); reject(error); };
        this.output.once("drain", done);
        this.output.once("error", fail);
      });
    }
    if (this.failed) throw this.failed;
  }

  // source: a Buffer, a string, a Readable, or a list of streams to pipe through first. Returns { crc, size, compressed }.
  async addEntry(name, source, { deflate = true, zip64 = false, modified = this.now() } = {}) {
    const entryName = safeEntryName(name);
    if (this.names.has(entryName)) throw new Error(`The archive already has ${entryName}.`);
    this.names.add(entryName);
    const nameBytes = Buffer.from(entryName, "utf8");
    const stamp = dosTime(modified);
    const method = deflate ? 8 : 0;
    const extra = zip64 ? Buffer.concat([Buffer.from([0x01, 0x00, 0x10, 0x00]), Buffer.alloc(16)]) : Buffer.alloc(0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(zip64 ? 45 : 20, 4);
    local.writeUInt16LE(0x0808, 6); // data descriptor follows; names are UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(zip64 ? U32 : 0, 18);
    local.writeUInt32LE(zip64 ? U32 : 0, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(extra.length, 28);
    const offset = this.offset;
    await this.write(Buffer.concat([local, nameBytes, extra]));

    let crc = 0;
    let size = 0;
    let compressed = 0;
    const measure = new Transform({
      transform(chunk, _encoding, done) { crc = crc32(chunk, crc); size += chunk.length; done(null, chunk); },
    });
    const sink = new Writable({
      write: (chunk, _encoding, done) => {
        compressed += chunk.length;
        this.write(chunk).then(() => done(), done);
      },
    });
    const stages = [measure];
    if (deflate) stages.push(zlib.createDeflateRaw({ level: this.level }));
    if (Buffer.isBuffer(source) || typeof source === "string") {
      measure.end(Buffer.isBuffer(source) ? source : Buffer.from(source, "utf8"));
      await pipeline(...stages, sink);
    } else {
      await pipeline(...(Array.isArray(source) ? source : [source]), ...stages, sink);
    }
    if (!zip64 && (compressed >= U32 || size >= U32)) throw new Error(`${entryName} is too large for a normal entry.`);

    const descriptor = Buffer.alloc(zip64 ? 24 : 16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc >>> 0, 4);
    if (zip64) { descriptor.writeBigUInt64LE(BigInt(compressed), 8); descriptor.writeBigUInt64LE(BigInt(size), 16); }
    else { descriptor.writeUInt32LE(compressed, 8); descriptor.writeUInt32LE(size, 12); }
    await this.write(descriptor);
    this.entries.push({ nameBytes, method, stamp, crc: crc >>> 0, compressed, size, offset, zip64 });
    return { crc: crc >>> 0, size, compressed };
  }

  // Writes the directory at the end. After this, end the output.
  async finish() {
    const start = this.offset;
    for (const e of this.entries) {
      const big = e.zip64 || e.compressed >= U32 || e.size >= U32;
      const bigOffset = e.offset >= U32;
      const fields = [];
      if (big) fields.push(["size", e.size], ["compressed", e.compressed]);
      if (bigOffset) fields.push(["offset", e.offset]);
      const extra = fields.length ? Buffer.alloc(4 + fields.length * 8) : Buffer.alloc(0);
      if (fields.length) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(fields.length * 8, 2);
        fields.forEach(([, value], index) => extra.writeBigUInt64LE(BigInt(value), 4 + index * 8));
      }
      const head = Buffer.alloc(46);
      head.writeUInt32LE(0x02014b50, 0);
      head.writeUInt16LE((3 << 8) | 45, 4); // made by Unix, 4.5
      head.writeUInt16LE(big || bigOffset ? 45 : 20, 6);
      head.writeUInt16LE(0x0808, 8);
      head.writeUInt16LE(e.method, 10);
      head.writeUInt16LE(e.stamp.time, 12);
      head.writeUInt16LE(e.stamp.date, 14);
      head.writeUInt32LE(e.crc, 16);
      head.writeUInt32LE(big ? U32 : e.compressed, 20);
      head.writeUInt32LE(big ? U32 : e.size, 24);
      head.writeUInt16LE(e.nameBytes.length, 28);
      head.writeUInt16LE(extra.length, 30);
      head.writeUInt16LE(0, 32);
      head.writeUInt16LE(0, 34);
      head.writeUInt16LE(0, 36);
      head.writeUInt32LE(((0o100644 << 16) >>> 0), 38);
      head.writeUInt32LE(bigOffset ? U32 : e.offset, 42);
      await this.write(Buffer.concat([head, e.nameBytes, extra]));
    }
    const size = this.offset - start;
    const count = this.entries.length;
    const needs64 = count >= 0xffff || start >= U32 || size >= U32;
    if (needs64) {
      const record = Buffer.alloc(56);
      record.writeUInt32LE(0x06064b50, 0);
      record.writeBigUInt64LE(44n, 4);
      record.writeUInt16LE(45, 12);
      record.writeUInt16LE(45, 14);
      record.writeUInt32LE(0, 16);
      record.writeUInt32LE(0, 20);
      record.writeBigUInt64LE(BigInt(count), 24);
      record.writeBigUInt64LE(BigInt(count), 32);
      record.writeBigUInt64LE(BigInt(size), 40);
      record.writeBigUInt64LE(BigInt(start), 48);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50, 0);
      locator.writeUInt32LE(0, 4);
      locator.writeBigUInt64LE(BigInt(this.offset), 8);
      locator.writeUInt32LE(1, 16);
      await this.write(Buffer.concat([record, locator]));
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(needs64 ? 0xffff : count, 8);
    end.writeUInt16LE(needs64 ? 0xffff : count, 10);
    end.writeUInt32LE(needs64 ? U32 : size, 12);
    end.writeUInt32LE(needs64 ? U32 : start, 16);
    end.writeUInt16LE(0, 20);
    await this.write(end);
    return { entries: count, bytes: this.offset };
  }
}

module.exports = { ZipWriter, crc32, safeEntryName };
