import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const beside = (file: string, tag: string) =>
  path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomUUID() + '.' + tag);
const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    () => false,
  );
/** What Windows answers while another program, such as antivirus or a sync client, holds a file. */
const HELD = new Set(['EPERM', 'EBUSY', 'EACCES']);
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Rename a file or folder, trying again for a few seconds while another program holds it. Antivirus
 * and sync clients open a file the moment it is written, and Windows then refuses to rename its
 * folder with EPERM, EBUSY or EACCES. The hold lasts a moment, so the rename is tried again with a
 * growing wait. Any other error, and a hold that outlasts `forMs`, is thrown as it came. `rename`
 * and `wait` are replaceable for tests.
 */
export async function renameRetrying(
  from: string,
  to: string,
  options: {
    forMs?: number;
    rename?: (from: string, to: string) => Promise<void>;
    wait?: (ms: number) => Promise<void>;
  } = {},
): Promise<void> {
  const { forMs = 5000, rename = fs.rename, wait = pause } = options;
  let waited = 0,
    delay = 50;
  for (;;) {
    try {
      return await rename(from, to);
    } catch (e) {
      if (!HELD.has((e as NodeJS.ErrnoException).code ?? '') || waited >= forMs) throw e;
      await wait(delay);
      waited += delay;
      delay = Math.min(delay * 2, 500);
    }
  }
}

/**
 * Remove a file or a folder with everything in it, trying again for a few seconds while another
 * program holds part of it. Resolves to whether it is gone. Never throws: what is left is for the
 * caller to report, never a reason to stop what it was doing. `rm` is replaceable for tests.
 */
export async function removeBestEffort(target: string, rm: typeof fs.rm = fs.rm): Promise<boolean> {
  try {
    await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Write files that belong together, such as a PDF and its .pull.json, over what is there. Either
 * every one is replaced, or every one is left as it was: a new PDF never sits beside the record of
 * the earlier one. The user agreed to replace them. `rename` is replaceable for tests.
 */
export async function replaceTogether(
  files: [file: string, data: string | Buffer][],
  rename: (from: string, to: string) => Promise<void> = fs.rename,
) {
  const staged: { file: string; temp: string }[] = [];
  try {
    for (const [file, data] of files) {
      const temp = beside(file, 'tmp');
      await fs.writeFile(temp, data, { flag: 'wx' });
      staged.push({ file, temp });
    }
    // The earlier files are moved aside, not deleted, until every new one is in place.
    const done: { file: string; earlier?: string; placed: boolean }[] = [];
    try {
      for (const { file, temp } of staged) {
        const step: (typeof done)[number] = { file, placed: false };
        if (await exists(file)) {
          const earlier = beside(file, 'old');
          await rename(file, earlier);
          step.earlier = earlier;
        }
        done.push(step);
        await rename(temp, file);
        step.placed = true;
      }
    } catch (e) {
      for (const step of done.reverse()) {
        if (step.placed) await fs.rm(step.file, { force: true });
        if (step.earlier) await rename(step.earlier, step.file).catch(() => {});
      }
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')
        throw Error(
          files.map(([file]) => path.basename(file)).join(' and ') +
            ' could not be replaced, so both were left as they were. Close them if another program has them open.',
        );
      throw e;
    }
    for (const step of done) if (step.earlier) await fs.rm(step.earlier, { force: true });
  } finally {
    for (const { temp } of staged) await fs.rm(temp, { force: true });
  }
}

/**
 * Remove what CodePull keeps in its data folder: the database with its backups and its
 * write-ahead files first, then the documents. Each removal is best effort, so a document another
 * program has open never keeps the database on disk. `afterDatabase` runs between the two, for
 * what else must go before the slower removal of the documents; it cannot stop the rest. Resolves
 * to the names that could not be removed. The database must be closed first. `rm` is replaceable
 * for tests.
 */
export async function wipeDataFolder(
  dataDir: string,
  options: { afterDatabase?: () => void; rm?: typeof fs.rm } = {},
): Promise<string[]> {
  const left: string[] = [];
  const remove = async (name: string) => {
    if (!(await removeBestEffort(path.join(dataDir, name), options.rm))) left.push(name);
  };
  const names = await fs.readdir(dataDir).catch(() => [] as string[]);
  for (const name of names.filter((n) => /^app\.db/.test(n))) await remove(name);
  try {
    options.afterDatabase?.();
  } catch {
    // Reported by whoever passed it, if at all. The documents still go.
  }
  await remove('artifacts');
  return left;
}
