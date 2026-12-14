// Minimal tar reader. Names are relative labels, never disk paths.

function str(buf: Buffer, start: number, len: number): string {
  const slice = buf.subarray(start, start + len);
  const z = slice.indexOf(0);
  return slice.subarray(0, z === -1 ? slice.length : z).toString('utf8');
}

export function readTar(buf: Buffer): { name: string; data: Buffer }[] {
  const out: { name: string; data: Buffer }[] = [];
  let off = 0;
  try {
    while (off + 512 <= buf.length) {
      const h = buf.subarray(off, off + 512);
      if (h.every((b) => b === 0)) break;
      const size = parseInt(str(h, 124, 12).trim() || '0', 8);
      if (!Number.isFinite(size) || size < 0) break;
      const type = String.fromCharCode(h[156] || 0x30);
      const start = off + 512;
      if (start + size > buf.length) break;
      if (type === '0') {
        const name = str(h, 0, 100);
        const prefix = str(h, 345, 155);
        out.push({ name: prefix ? `${prefix}/${name}` : name, data: buf.subarray(start, start + size) });
      }
      off = start + Math.ceil(size / 512) * 512;
    }
  } catch {
    // return what was read
  }
  return out;
}
