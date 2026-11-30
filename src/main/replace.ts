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
