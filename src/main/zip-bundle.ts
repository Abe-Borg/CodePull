import { createHash, randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import JSZip from 'jszip';
import { z } from 'zod';

const rootFiles = new Set([
  'INDEX.md',
  'INDEX.csv',
  'GAPS.md',
  'FACTS.md',
  'manifest.json',
  'COMBINED-with-contents.pdf',
]);
const fileName = z
  .string()
  .refine(
    (name) =>
      rootFiles.has(name) ||
      /^pdf\/[a-zA-Z0-9_().-]+\.(?:pdf|pull\.json)$/.test(name) ||
      /^docx\/[a-zA-Z0-9_().-]+\.docx$/.test(name),
  );
const indexSchema = z.object({
  directories: z
    .array(z.enum(['pdf', 'docx']))
    .min(1)
    .max(2),
  files: z.array(
    z.object({
      name: fileName,
      bytes: z.number().int().nonnegative(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  ),
});
export type BundleIndex = z.infer<typeof indexSchema>;

async function readOriginal(root: string, entry: BundleIndex['files'][number]) {
  const file = path.join(root, ...entry.name.split('/'));
  const before = await fs.lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || (await fs.realpath(file)) !== file) {
    throw Error('The bundle contains a linked or unsupported file. Export the bundle again.');
  }
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.size !== entry.bytes
    ) {
      throw Error('A bundle file changed after export. Export the bundle again.');
    }
    const data = await handle.readFile();
    if (createHash('sha256').update(data).digest('hex') !== entry.sha256) {
      throw Error('A bundle file changed after export. Export the bundle again.');
    }
    return data;
  } finally {
    await handle.close();
  }
}

export async function zipBundle(folder: string, recorded: unknown, destination: string) {
  const parsed = indexSchema.safeParse(recorded);
  if (!parsed.success)
    throw Error(
      'Export a fresh bundle before creating its ZIP. This bundle has no valid original file inventory.',
    );
  const { files, directories } = parsed.data;
  if (!(await fs.lstat(folder)).isDirectory())
    throw Error('The bundle folder must be a regular directory.');
  const root = await fs.realpath(folder);
  const destFolder = await fs.realpath(path.dirname(destination));
  const relative = path.relative(root, destFolder);
  if (
    (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) ||
    path.extname(destination).toLowerCase() !== '.zip'
  ) {
    throw Error('Choose a .zip file outside the exported bundle folder.');
  }
  const expected = new Set([...directories, ...files.map((f) => f.name)]);
  const observed = new Set<string>();
  for (const dir of ['', ...directories]) {
    const source = path.join(root, dir);
    if (!(await fs.lstat(source)).isDirectory() || (await fs.realpath(source)) !== source) {
      throw Error('Linked bundle folders cannot be archived.');
    }
    for (const item of await fs.readdir(source, { withFileTypes: true })) {
      const name = dir ? dir + '/' + item.name : item.name;
      if (
        !expected.has(name) ||
        item.isSymbolicLink() ||
        (directories.some((d) => d === name) ? !item.isDirectory() : !item.isFile())
      ) {
        throw Error(
          'The bundle contains an unexpected or linked entry. Export a fresh bundle before creating its ZIP.',
        );
      }
      observed.add(name);
    }
  }
  if (expected.size !== files.length + directories.length || observed.size !== expected.size)
    throw Error('The exported bundle inventory is incomplete.');
  const zip = new JSZip();
  for (const dir of directories) zip.folder(dir);
  for (const file of files) zip.file(file.name, await readOriginal(root, file));
  const tmp = path.join(destFolder, '.codepull-zip-' + randomUUID() + '.tmp');
  try {
    await pipeline(
      zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true, compression: 'DEFLATE' }),
      createWriteStream(tmp, { flags: 'wx', mode: 0o600 }),
    );
    await fs.rename(tmp, path.join(destFolder, path.basename(destination)));
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
