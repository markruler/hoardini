/* Streaming store-only ZIP writer (no ZIP64) used by the image gallery. */
var HoardiniZip = globalThis.HoardiniZip || (() => {
  const MAX_ENTRIES = 0xffff;
  const MAX_OFFSET = 0xffffffff;
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  /** Computes the CRC-32 (IEEE) checksum of a byte array. */
  function crc32(bytes, initial = 0) {
    let crc = (initial ^ 0xffffffff) >>> 0;
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function dosDateTime(date) {
    const year = Math.min(2107, Math.max(1980, date.getFullYear()));
    return {
      time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
      date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
    };
  }

  function uniqueNameFactory() {
    const used = new Set();
    return name => {
      const clean = String(name || "file").replace(/[\\/]+/g, "_").replace(/^\.+/, "_") || "file";
      if (!used.has(clean.toLowerCase())) {
        used.add(clean.toLowerCase());
        return clean;
      }
      const dot = clean.lastIndexOf(".");
      const stem = dot > 0 ? clean.slice(0, dot) : clean;
      const extension = dot > 0 ? clean.slice(dot) : "";
      for (let index = 2; ; index++) {
        const candidate = `${stem} (${index})${extension}`;
        if (!used.has(candidate.toLowerCase())) {
          used.add(candidate.toLowerCase());
          return candidate;
        }
      }
    };
  }

  /** Creates a writer that streams entries through `write(chunk)` and returns final names from `addFile`. */
  function createZipWriter(write) {
    const encoder = new TextEncoder();
    const entries = [];
    const uniqueName = uniqueNameFactory();
    let offset = 0;
    let finished = false;

    async function addFile(name, bytes, modifiedAt = new Date()) {
      if (finished) throw new Error("이미 완료된 ZIP 파일에는 항목을 추가할 수 없습니다.");
      if (entries.length >= MAX_ENTRIES) throw new Error("ZIP 파일 하나에 넣을 수 있는 항목 수(65,535개)를 넘었습니다. 나눠서 저장하세요.");
      const finalName = uniqueName(name);
      const nameBytes = encoder.encode(finalName);
      const headerSize = 30 + nameBytes.length;
      const centralSize = entries.reduce((sum, entry) => sum + 46 + entry.nameBytes.length, 0) + 46 + nameBytes.length + 22;
      if (offset + headerSize + bytes.length + centralSize > MAX_OFFSET) {
        throw new Error("ZIP 파일이 4GB 제한을 넘습니다. 선택 항목을 나눠서 저장하세요.");
      }
      const crc = crc32(bytes);
      const stamp = dosDateTime(modifiedAt);
      const header = new DataView(new ArrayBuffer(headerSize));
      header.setUint32(0, 0x04034b50, true);
      header.setUint16(4, 20, true);
      header.setUint16(6, 0x0800, true);
      header.setUint16(8, 0, true);
      header.setUint16(10, stamp.time, true);
      header.setUint16(12, stamp.date, true);
      header.setUint32(14, crc, true);
      header.setUint32(18, bytes.length, true);
      header.setUint32(22, bytes.length, true);
      header.setUint16(26, nameBytes.length, true);
      header.setUint16(28, 0, true);
      new Uint8Array(header.buffer).set(nameBytes, 30);
      await write(new Uint8Array(header.buffer));
      await write(bytes);
      entries.push({ nameBytes, crc, size: bytes.length, stamp, offset });
      offset += headerSize + bytes.length;
      return finalName;
    }

    async function finish() {
      if (finished) throw new Error("ZIP 파일을 이미 완료했습니다.");
      finished = true;
      const centralStart = offset;
      for (const entry of entries) {
        const record = new DataView(new ArrayBuffer(46 + entry.nameBytes.length));
        record.setUint32(0, 0x02014b50, true);
        record.setUint16(4, 20, true);
        record.setUint16(6, 20, true);
        record.setUint16(8, 0x0800, true);
        record.setUint16(10, 0, true);
        record.setUint16(12, entry.stamp.time, true);
        record.setUint16(14, entry.stamp.date, true);
        record.setUint32(16, entry.crc, true);
        record.setUint32(20, entry.size, true);
        record.setUint32(24, entry.size, true);
        record.setUint16(28, entry.nameBytes.length, true);
        record.setUint32(42, entry.offset, true);
        new Uint8Array(record.buffer).set(entry.nameBytes, 46);
        await write(new Uint8Array(record.buffer));
        offset += record.byteLength;
      }
      const end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true);
      end.setUint16(8, entries.length, true);
      end.setUint16(10, entries.length, true);
      end.setUint32(12, offset - centralStart, true);
      end.setUint32(16, centralStart, true);
      await write(new Uint8Array(end.buffer));
      offset += 22;
      return { entries: entries.length, size: offset };
    }

    return {
      addFile,
      finish,
      get size() { return offset; },
      get count() { return entries.length; }
    };
  }

  return { crc32, createZipWriter };
})();
globalThis.HoardiniZip = HoardiniZip;

if (typeof module !== "undefined") module.exports = HoardiniZip;
