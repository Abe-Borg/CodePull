import { useEffect, useState } from 'react';
import type { PullReview } from '../shared/bridge';
import { reviewLabel } from '../shared/pull-status';

/** Let a reviewer inspect omissions without leaving the queue or losing draft edits. */
export function PullReviewDetails({ pull }: { pull: PullReview }) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLines([]);
    void window.codepull.pull(pull.id).then(
      (detail) => {
        if (!active) return;
        const messages = detail.gaps.length
          ? detail.gaps
          : detail.checks
              .filter((check) => check.status === 'warning')
              .flatMap((check) => [check.label + ' — ' + check.detail, ...(check.locations ?? [])]);
        setLines(messages.length ? messages : ['Review the source and its verification details.']);
      },
      () => {
        if (active) setLines(['Could not load verification details. Close and reopen to retry.']);
      },
    );
    return () => {
      active = false;
    };
  }, [open, pull.id]);
  if (!pull.needsReview && !pull.gapCount) return null;
  return (
    <details className="pull-review" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{reviewLabel(pull)}</summary>
      {open &&
        (lines.length ? (
          <ul>
            {lines.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        ) : (
          <span className="hint" role="status">
            Loading verification details…
          </span>
        ))}
    </details>
  );
}
