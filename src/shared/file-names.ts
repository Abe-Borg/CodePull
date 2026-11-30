/**
 * Names for the files and folders CodePull writes where the user chooses. Pure; shared by the main
 * process and tests.
 */

/**
 * Names Windows keeps for devices. A file or folder with one of them as its name, in any letter
 * case and with or without an extension, cannot be opened, renamed or removed in Explorer.
 */
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;

/** Whether Windows would take `name` for a device: `NUL`, `aux.pdf`, `Com1.2026`. */
export const isDeviceName = (name: string) => DEVICE.test((name.split('.')[0] ?? '').trim());

/** `name` itself, or `_name` when Windows would take it for a device. */
export const notDevice = (name: string) => (isDeviceName(name) ? '_' + name : name);

/**
 * A name every file system takes: letters, digits, dots, hyphens, underscores and round brackets,
 * at most 100 of them, not ending in a dot, and never a Windows device name.
 */
export const safeName = (s: string) =>
  notDevice(
    s
      .replace(/[^a-zA-Z0-9._()-]+/g, '-')
      .slice(0, 100)
      .replace(/[.-]+$/g, '') || 'pull',
  );

/**
 * The name of a folder made from words the user typed: a safe name that does not start with a dot
 * or a hyphen, `fallback` when nothing is left of it, and never a Windows device name.
 */
export const folderName = (typed: string, fallback: string) =>
  notDevice(safeName(typed).replace(/^[.-]+/, '') || fallback);
