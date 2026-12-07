import fs from 'node:fs/promises';
import path from 'node:path';

export class FileAccessError extends Error {
  override name = 'FileAccessError';
}

/**
 * Resolve `p` (absolute, or relative to the first root) and require that its real path
 * lies inside one of `roots`. Symlinks are resolved so they cannot escape a root.
 */
export async function resolveInsideRoots(p: string, roots: readonly string[]): Promise<string> {
  const candidate = path.resolve(roots[0]!, p);
  let real: string;
  try {
    real = await fs.realpath(candidate);
  } catch {
    throw new FileAccessError(`File not found: ${candidate}`);
  }
  for (const root of roots) {
    const realRoot = await fs.realpath(root).catch(() => path.resolve(root));
    const rel = path.relative(realRoot, real);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return real;
  }
  throw new FileAccessError(`${candidate} is outside the allowed directories (${roots.join(', ')}). Set WHATSAPP_FILE_ROOTS to allow it.`);
}

/** A file name safe to create inside a directory we control. */
export function safeFileName(name: string, fallback: string): string {
  const base = path.basename(name).replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '').slice(0, 120).trim();
  return base || fallback;
}

/** Write without clobbering: `name.ext`, then `name-1.ext`, `name-2.ext`, … */
export async function writeUnique(dir: string, name: string, data: Uint8Array): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 0; i < 1000; i++) {
    const file = path.join(dir, i === 0 ? name : `${stem}-${i}${ext}`);
    try {
      await fs.writeFile(file, data, { flag: 'wx', mode: 0o600 });
      return file;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error(`Could not find a free file name for ${name} in ${dir}`);
}
