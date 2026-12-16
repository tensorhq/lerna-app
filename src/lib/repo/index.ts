import fs from 'node:fs';
import path from 'node:path';
import { lernaHome } from '@/lib/paths';

// The file list of a clone lives on this computer (even for a clone on an SSH server), so path checks never need SSH.

const slug = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');
const indexPath = (id: string, machine: string) => path.join(lernaHome(), 'repo-index', `${slug(id)}@${slug(machine)}.json`);

export function writeIndex(id: string, machine: string, files: string[]): void {
  const p = indexPath(id, machine);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(files));
  fs.renameSync(tmp, p);
}

export function readIndex(id: string, machine: string): string[] | null {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(indexPath(id, machine), 'utf8'));
    return Array.isArray(v) && v.every((f) => typeof f === 'string') ? (v as string[]) : null;
  } catch {
    return null;
  }
}
