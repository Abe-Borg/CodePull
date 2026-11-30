import type { BlockReason, Job, PullReview, Target } from './bridge';
import { unitName } from './units';

export function reviewLabel(pull: PullReview) {
  const label = pull.needsReview ? 'Needs review' : pull.reviewedAt ? 'Reviewed' : 'Verified';
  return pull.gapCount ? `${label} · ${pull.gapCount} ${pull.gapCount === 1 ? 'gap' : 'gaps'}` : label;
}

export function captureDateTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function completedPullDetail(pull: PullReview, reused: boolean) {
  const source = reused ? 'Reused library pull from' : 'Captured';
  return `${source} ${captureDateTime(pull.pulledAt)} · ${reviewLabel(pull)}`;
}

export function localDateStamp(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}${month}${day}`;
}

/** Why a job stopped, in a few words. The job's own detail says the rest. */
const stopWords: Record<BlockReason, string> = {
  paywall: 'the account cannot view the page',
  challenge: 'the site asked for a human check',
  rate_limited: 'the site asked CodePull to slow down',
  session_expired: 'the account was signed out',
  not_found: 'the section was not found',
  layout_changed: 'the page could not be read',
  network: 'the page did not load',
  verification_failed: 'the documents did not match the source',
  user_action_required: 'it needs you',
};
/** Stops that are on the account, not on the one pull. */
const accountStops: BlockReason[] = ['paywall', 'challenge', 'rate_limited', 'session_expired'];

/**
 * What an exact request reports when the pull it asked for is already in the queue as a job that
 * stopped. The queue holds one open job for a pull, so the request joined that job, and a stopped
 * job runs again only when the user retries it: the request was not queued, and must not say so.
 */
export function stoppedRequestNote(
  target: Pick<Target, 'section' | 'scope'>,
  job: Pick<Job, 'blockedReason' | 'detail'>,
): { lines: string[]; summary: string } {
  const unit = unitName(target);
  const why = job.blockedReason ? stopWords[job.blockedReason] : 'it needs you';
  const remedy =
    job.blockedReason && accountStops.includes(job.blockedReason)
      ? 'Deal with the account in Accounts, then retry it in the queue.'
      : 'Retry it in the queue.';
  const detail = job.detail.trim();
  return {
    lines: [
      `Not queued again: an earlier pull of ${unit} is in the queue and stopped (${why}). ` +
        'This request joined it, and nothing runs until it is retried.',
      ...(detail ? [detail.slice(0, 500)] : []),
    ],
    summary: `${unit} is not running: its pull stopped earlier (${why}). ${remedy}`,
  };
}
