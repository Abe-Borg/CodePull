import { ArrowRight, LoaderCircle } from 'lucide-react';
import type { ClaudeSpend, Job, Plan } from '../shared/bridge';
import {
  claudeWorking,
  HISTORY_MIN,
  leftUnderLimit,
  likelyFor,
  priceOf,
  queueOutlook,
  spendStopMessage,
  spentOn,
  stillToRun,
  uniqueJobs,
} from '../shared/claude-cost';
import { Notice } from './components';
import { useWorkspace } from './context';
import { compact, money, plural, sectionLabel } from './format';

/**
 * What was spent, as an amount. Runs on a model with no listed price make it "over" the priced part,
 * or unknown when nothing was priced: never a smaller figure than was really spent.
 */
export const spentValue = (spend: ClaudeSpend) =>
  !spend.unpricedTokens
    ? money(spend.estCostUsd)
    : spend.estCostUsd > 0
      ? 'over ' + money(spend.estCostUsd)
      : 'unknown';
/** "est. $0.12", "est. over $0.12" or "cost unknown". */
const costText = (spend: ClaudeSpend) => {
  const value = spentValue(spend);
  return value === 'unknown' ? 'cost unknown' : 'est. ' + value;
};

/** Why the queue cannot call Claude now, or nothing when it can. */
function unavailable(state: ReturnType<typeof useWorkspace>['state']) {
  if (state.claude.available) return '';
  if (!state.hasKey) return 'there is no Anthropic API key';
  if (state.claude.spend.reached) return 'this month’s spending limit is reached';
  return 'your key offers no Claude model';
}

function Figure({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="cost-figure" data-figure={label}>
      <span className="cost-label">{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </div>
  );
}

/**
 * What Claude has cost on a set of pulls and what it may still cost, updated as each of its replies
 * is recorded. Shown on the queue while pulls are still to run or Claude was asked about them.
 */
export function ClaudeCostPanel({ jobs, scope }: { jobs: Job[]; scope: string }) {
  const { state, navigate } = useWorkspace();
  const outlook = state.claude;
  const settings = state.settings;
  const priced = !!priceOf(outlook);
  const q = queueOutlook(jobs, outlook);
  const left = leftUnderLimit(outlook);
  if (!q.remaining && !q.spent.tokens && !q.working.length) return null;
  const history = outlook.history;
  const off = unavailable(state);
  return (
    <section aria-label="Claude cost">
      <div className="section-heading">
        <h2>Claude cost</h2>
        <button className="plain-link" onClick={() => navigate('Settings')}>
          Claude settings <ArrowRight size={12} />
        </button>
      </div>
      <div className="panel">
        <div className="panel-body stack-small">
          <p className="hint">{scope}</p>
          <div className="cost-figures">
            <Figure
              label="Spent so far"
              value={spentValue(q.spent)}
              note={
                compact(q.spent.tokens) +
                ' tokens' +
                (q.spent.unpricedTokens
                  ? ', ' + compact(q.spent.unpricedTokens) + ' with no listed price'
                  : '')
              }
            />
            <Figure
              label="Likely for the rest"
              value={
                q.likelyUsd !== undefined
                  ? (q.likelyUsd > 0 ? 'about ' : '') + money(q.likelyUsd)
                  : priced && !q.remaining
                    ? money(0)
                    : '—'
              }
              note={
                q.likelyUsd !== undefined
                  ? 'at the rate of your last ' + plural(history.pulls, 'pull')
                  : !priced
                    ? 'no price for ' + outlook.model
                    : 'shown after ' + HISTORY_MIN + ' finished pulls'
              }
            />
            <Figure
              label="Left under your limit"
              value={left === undefined ? 'no limit' : money(left)}
              note={
                left === undefined
                  ? 'no monthly limit is set in Settings'
                  : 'of ' + money(outlook.spend.limitUsd) + ' this month, for all of Claude’s work'
              }
            />
          </div>
          {q.working.map((job) => (
            <p className="cost-live" key={job.id} data-job={job.id}>
              <LoaderCircle size={13} className="spin" aria-hidden="true" />
              Claude is working on {sectionLabel(job.target)} of {job.target.codeId}:{' '}
              {costText(job.claude!)} so far · {compact(job.claude!.tokens)} tokens
            </p>
          ))}
          {outlook.spend.reached ? (
            <Notice tone="warn" live={false}>
              {spendStopMessage(outlook.spend)} Until then the queue makes no Claude calls: a pull
              CodePull cannot find by itself stops and waits for you.
            </Notice>
          ) : off ? (
            <Notice live={false}>
              The queue cannot call Claude now because {off}, so it makes no Claude calls. A pull
              CodePull cannot find by itself stops and waits for you.
            </Notice>
          ) : !priced ? (
            <Notice tone="warn" live={false}>
              The price list in the app has no price for {outlook.model}, so what Claude costs cannot be
              estimated. Tokens are still counted.
            </Notice>
          ) : null}
          <p className="hint">
            Most pulls cost nothing in Claude: CodePull finds and reads the page by itself. Claude is
            asked only for a section it cannot place: a search of the code&rsquo;s contents
            {settings.visualFallback && <>, then a look at the page</>}. Neither has a token limit; your
            monthly limit in Settings is what stops Claude.{' '}
            {history.pulls > 0 &&
              `Claude was asked about ${history.helped} of your last ${plural(history.pulls, 'finished pull')}, est. ${money(history.estCostUsd)} in all. `}
            These are estimates from the price list in the app, not a bill.
          </p>
        </div>
      </div>
    </section>
  );
}

/** One pull's Claude cost, live while Claude is working on it. */
export function JobClaude({ job }: { job: Job }) {
  if (!job.claude) return null;
  const working = claudeWorking(job);
  return (
    <p className={working ? 'cost-live' : 'hint'}>
      {working && <LoaderCircle size={13} className="spin" aria-hidden="true" />}
      {working ? 'Claude is working on this pull' : 'Claude was asked to help with this pull'}:{' '}
      {costText(job.claude)}
      {working ? ' so far' : ''} · {compact(job.claude.tokens)} tokens
    </p>
  );
}

/** " · Claude est. $0.12" for a plan's progress line, or nothing when Claude was not asked. */
export function planClaudeNote(jobs: Job[]) {
  const spent = spentOn(jobs);
  return spent.tokens ? ' · Claude ' + costText(spent) : '';
}

/**
 * What Claude may cost on a plan. Before approval: what the pulls the plan will make (`pulls`) would
 * likely cost, and what is left under the month's limit. After: what it has cost so far and what
 * the rest will likely cost.
 */
export function PlanClaude({
  plan,
  jobs,
  pulls,
  unit,
}: {
  plan: Plan;
  jobs: Job[];
  pulls: number;
  unit: string;
}) {
  const { state } = useWorkspace();
  const outlook = state.claude;
  const left = leftUnderLimit(outlook);
  const drafting = plan.claude?.tokens ? plan.claude : undefined;
  const drafted = drafting
    ? drafting.unpricedTokens && !drafting.estCostUsd
      ? ' What drafting this plan cost is unknown.'
      : ` Drafting this plan cost est. ${spentValue(drafting)}.`
    : '';
  if (plan.status === 'draft') {
    if (!pulls) return <>Claude: nothing, because nothing needs a page load.{drafted}</>;
    if (outlook.spend.reached)
      return (
        <>
          Claude is stopped at this month&rsquo;s spending limit, so these pulls make no Claude calls.
          {drafted}
        </>
      );
    if (unavailable(state))
      return <>Claude is not set up, so these pulls make no Claude calls.{drafted}</>;
    if (!priceOf(outlook))
      return (
        <>
          Claude: no price is listed for {outlook.model}, so its cost cannot be estimated.{drafted}
        </>
      );
    const likely = likelyFor(pulls, outlook);
    return (
      <>
        Claude: nothing for a {unit} CodePull finds by itself
        {likely !== undefined &&
          `; about ${money(likely)} for these at the rate of your last ${plural(outlook.history.pulls, 'pull')}`}
        .{left !== undefined && ` ${money(left)} is left under this month’s limit.`}
        {drafted}
      </>
    );
  }
  const spent = spentOn(jobs);
  const remaining = uniqueJobs(jobs).filter(stillToRun).length;
  const rest = likelyFor(remaining, outlook);
  return (
    <>
      Claude: {costText(spent)} on these pulls so far
      {drafting && ` and ${costText(drafting)} drafting the plan`}
      {remaining > 0 &&
        rest !== undefined &&
        `. About ${money(rest)} likely for the ${plural(remaining, unit)} still to run`}
      .
    </>
  );
}
