import { crc32, deflateRawSync } from 'node:zlib';

/** A small ZIP file in memory, for downloads that hold a few files. Names are plain ASCII, and nothing is streamed. */
export function zipFiles(files: { name: string; body: Buffer | string }[], when = new Date()): Buffer {
  // ZIP keeps local date parts, with two-second steps and no years before 1980.
  const time = (when.getUTCHours() << 11) | (when.getUTCMinutes() << 5) | (when.getUTCSeconds() >> 1);
  const date = ((Math.max(1980, when.getUTCFullYear()) - 1980) << 9) | ((when.getUTCMonth() + 1) << 5) | when.getUTCDate();
  const parts: Buffer[] = [];
  const index: Buffer[] = [];
  let at = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'ascii');
    const body = Buffer.isBuffer(f.body) ? f.body : Buffer.from(f.body, 'utf8');
    const packed = deflateRawSync(body);
    // Shared by both headers: version, flags, method (8 = deflate), time, date, checksum, sizes, name length, no extra field.
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0);
    about.writeUInt16LE(8, 4);
    about.writeUInt16LE(time, 6);
    about.writeUInt16LE(date, 8);
    about.writeUInt32LE(crc32(body), 10);
    about.writeUInt32LE(packed.length, 14);
    about.writeUInt32LE(body.length, 18);
    about.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), about, name, packed]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    index.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), about, tail, name]));
    parts.push(local);
    at += local.length;
  }
  const list = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}
