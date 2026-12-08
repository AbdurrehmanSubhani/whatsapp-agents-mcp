import fs from 'node:fs/promises';
import path from 'node:path';

export class FileAccessError extends Error {
  override name = 'FileAccessError';
}

export interface ResolveOptions {
  /**
   * Directories that stay off limits even inside an allowed root (the state folder, which holds the
   * pairing list and possibly the API key). Ignored for a root that itself lies inside one of them.
   */
  protect?: readonly string[];
}

/** `child` is `parent` or below it. Both must be absolute, resolved paths. */
function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

const realOrResolved = (p: string) => fs.realpath(p).catch(() => path.resolve(p));

/**
 * Resolve `p` (absolute, or relative to the first root) and require that its real path lies inside one
 * of `roots`. Symlinks are resolved so they cannot escape a root. Hidden files and folders (`.env`,
 * `.ssh/`, `.git/`) below the root are refused: they are where secrets live, and a prompt-injected
 * agent should not be able to send them out.
 */
export async function resolveInsideRoots(p: string, roots: readonly string[], opts: ResolveOptions = {}): Promise<string> {
  const candidate = path.resolve(roots[0]!, p);
  let real: string;
  try {
    real = await fs.realpath(candidate);
  } catch {
    throw new FileAccessError(`File not found: ${candidate}`);
  }
  const protectedDirs = await Promise.all((opts.protect ?? []).map(realOrResolved));
  for (const root of roots) {
    const realRoot = await realOrResolved(root);
    if (!isInside(realRoot, real)) continue;
    if (path.relative(realRoot, real).split(path.sep).some((seg) => seg.startsWith('.'))) {
      throw new FileAccessError(`${candidate} is a hidden file or inside a hidden folder; those are never sent. Copy or rename it if you mean to send it.`);
    }
    if (protectedDirs.some((dir) => isInside(dir, real) && !isInside(dir, realRoot))) {
      throw new FileAccessError(`${candidate} is inside the server's state folder, which holds its credentials and pairing list; it is never sent.`);
    }
    return real;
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
