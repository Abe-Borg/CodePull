import { safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

/** A site sign-in the user saved for one account. Lives only in the main process. */
export interface SiteCredentials {
  username: string;
  password: string;
}
const stored = z.object({ username: z.string().min(1).max(320), password: z.string().min(1).max(512) });
const accountId = z.uuid();

/**
 * Site passwords, one file per account, encrypted by the operating system (DPAPI on Windows,
 * Keychain on macOS, the desktop keyring on Linux). With no OS encryption nothing is kept: there is
 * no plaintext fallback. The database records only that a password exists.
 */
export class SitePasswords {
  /** Decrypted values, so the outbound scanner can refuse any request that carries one. */
  private known = new Map<string, SiteCredentials>();
  constructor(
    private dir: string,
    private encryption: () => Promise<boolean>,
  ) {}
  private file(id: string) {
    return path.join(this.dir, accountId.parse(id) + '.bin');
  }
  has(id: string): boolean {
    return existsSync(this.file(id));
  }
  async save(id: string, credentials: SiteCredentials) {
    const value = stored.parse(credentials);
    if (!(await this.encryption()))
      throw Error(
        'This computer offers no encryption for saved passwords, so CodePull will not keep one. Sign in by hand when the site asks.',
      );
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const target = this.file(id);
    const tmp = target + '.' + randomUUID();
    try {
      writeFileSync(tmp, await safeStorage.encryptStringAsync(JSON.stringify(value)), { mode: 0o600 });
      renameSync(tmp, target);
    } finally {
      rmSync(tmp, { force: true });
    }
    this.known.set(id, value);
  }
  /** The saved sign-in, or nothing when there is none or it cannot be decrypted here. */
  async read(id: string): Promise<SiteCredentials | undefined> {
    const cached = this.known.get(id);
    if (cached) return cached;
    const file = this.file(id);
    if (!existsSync(file) || !(await this.encryption())) return undefined;
    try {
      const { result } = await safeStorage.decryptStringAsync(readFileSync(file));
      const value = stored.parse(JSON.parse(result));
      this.known.set(id, value);
      return value;
    } catch {
      return undefined;
    }
  }
  remove(id: string) {
    rmSync(this.file(id), { force: true });
    this.known.delete(id);
  }
  removeAll() {
    rmSync(this.dir, { recursive: true, force: true });
    this.known.clear();
  }
  /** Read every saved sign-in once, so the scanner knows them before any request is sent. */
  async load(ids: string[]) {
    for (const id of ids) if (this.has(id)) await this.read(id);
  }
  /** Values no request to Claude and no log line may contain. */
  values(): string[] {
    return [...this.known.values()].flatMap((c) => [c.password, c.username]);
  }
}
