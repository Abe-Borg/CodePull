import { BlockedError } from '../sites/adapter';

export { BlockedError } from '../sites/adapter';

/** Each account owns one persistent, isolated Chromium profile. Never shared between accounts or sites. */
export function partitionFor(accountId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(accountId)) throw new Error('Invalid account identifier.');
  return 'persist:acct-' + accountId;
}

/** Main-frame HTTP results that mean stop. None of them is retried. */
export function blockedByStatus(status: number, site = 'The site'): BlockedError | undefined {
  if (status === 429)
    return new BlockedError(
      'rate_limited',
      site + ' asked this account to slow down. Resume only after checking the site.',
    );
  if (status === 401) return new BlockedError('session_expired', 'Sign back in to this account.');
  if (status === 403 || status === 402)
    return new BlockedError(
      'paywall',
      site + ' denied access to this page. Check access in the account window.',
    );
  if (status === 404 || status === 410)
    return new BlockedError('not_found', site + ' could not find this page.');
  return undefined;
}
