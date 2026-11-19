import type { PullReview } from './bridge';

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
