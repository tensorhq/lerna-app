import { gzipSync } from 'node:zlib';

export type TarEntry = { name: string; data?: Buffer | string; type?: string; prefix?: string };

function field(s: string, len: number): Buffer {
  const b = Buffer.alloc(len);
  b.write(s, 0, 'utf8');
  return b;
}

export function header(e: TarEntry, size: number): Buffer {
  const h = Buffer.alloc(512);
  field(e.name, 100).copy(h, 0);
  field('0000644\0', 8).copy(h, 100);
  field('0000000\0', 8).copy(h, 108);
  field('0000000\0', 8).copy(h, 116);
  field(size.toString(8).padStart(11, '0') + '\0', 12).copy(h, 124);
  field('00000000000\0', 12).copy(h, 136);
  h.fill(0x20, 148, 156);
  h.write(e.type ?? '0', 156, 'utf8');
  h.write('ustar\0', 257, 'latin1');
  h.write('00', 263, 'latin1');
  if (e.prefix) field(e.prefix, 155).copy(h, 345);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
  return h;
}

export function makeTar(entries: TarEntry[], opts: { terminate?: boolean } = {}): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.from(e.data ?? '');
    parts.push(header(e, data.length), data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  if (opts.terminate !== false) parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

export const gz = (b: Buffer | string) => gzipSync(Buffer.from(b));
