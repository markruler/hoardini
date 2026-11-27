const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const HoardiniZip = require("./zip-writer.js");

async function buildZip(files) {
  const chunks = [];
  const writer = HoardiniZip.createZipWriter(chunk => { chunks.push(Buffer.from(chunk)); });
  const names = [];
  for (const [name, data] of files) names.push(await writer.addFile(name, new Uint8Array(data), new Date(2026, 10, 27, 12, 30, 10)));
  const summary = await writer.finish();
  return { zip: Buffer.concat(chunks), names, summary };
}

function readZip(zip) {
  const endOffset = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(endOffset + 10);
  let pointer = zip.readUInt32LE(endOffset + 16);
  const files = [];
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(pointer), 0x02014b50);
    const flags = zip.readUInt16LE(pointer + 8);
    const crc = zip.readUInt32LE(pointer + 16);
    const size = zip.readUInt32LE(pointer + 24);
    const nameLength = zip.readUInt16LE(pointer + 28);
    const localOffset = zip.readUInt32LE(pointer + 42);
    const name = zip.subarray(pointer + 46, pointer + 46 + nameLength).toString("utf8");
    assert.equal(zip.readUInt32LE(localOffset), 0x04034b50);
    const localNameLength = zip.readUInt16LE(localOffset + 26);
    const data = zip.subarray(localOffset + 30 + localNameLength, localOffset + 30 + localNameLength + size);
    files.push({ name, flags, crc, data });
    pointer += 46 + nameLength;
  }
  return files;
}

test("store-only ZIP round-trips names, bytes, and CRC-32 values", async () => {
  const files = [["photo.jpg", [1, 2, 3, 4, 5]], ["고양이 사진.png", Buffer.from("png-bytes")], ["empty.gif", []]];
  const { zip, names, summary } = await buildZip(files);
  assert.deepEqual(names, files.map(([name]) => name));
  assert.equal(summary.entries, 3);
  assert.equal(summary.size, zip.length);
  const parsed = readZip(zip);
  for (const [index, [name, data]] of files.entries()) {
    assert.equal(parsed[index].name, name);
    assert.equal(parsed[index].flags & 0x0800, 0x0800, "UTF-8 name flag");
    assert.deepEqual([...parsed[index].data], [...Buffer.from(data)]);
    assert.equal(parsed[index].crc, zlib.crc32(Buffer.from(data)));
  }
});

test("duplicate names get numbered and path separators are neutralised", async () => {
  const { names } = await buildZip([["a.jpg", [1]], ["A.jpg", [2]], ["a.jpg", [3]], ["../evil/x.png", [4]], ["noext", [5]], ["noext", [6]]]);
  assert.deepEqual(names, ["a.jpg", "A (2).jpg", "a (3).jpg", "__evil_x.png", "noext", "noext (2)"]);
});

test("crc32 matches zlib for larger data", () => {
  const data = Buffer.alloc(100000).map((_, index) => (index * 31) % 256);
  assert.equal(HoardiniZip.crc32(data), zlib.crc32(data));
});

test("writer refuses entries after finish", async () => {
  const writer = HoardiniZip.createZipWriter(() => {});
  await writer.finish();
  await assert.rejects(() => writer.addFile("late.jpg", new Uint8Array([1])), /이미 완료된/);
});
