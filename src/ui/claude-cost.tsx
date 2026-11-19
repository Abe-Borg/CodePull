import { ArrowRight, LoaderCircle } from 'lucide-react';
import type { ClaudeSpend, Job, Plan } from '../shared/bridge';
import {
  claudeWorking,
  HISTORY_MIN,
  project,
  pullCeiling,
  queueOutlook,
  spentOn,
  stillToRun,
  uniqueJobs,
} from '../shared/claude-cost';
import { Notice } from './components';
import { useWorkspace } from './context';
import { compact, money, plural, sectionLabel } from './format';

/** An amount, or "unknown" when the price list has no price for the model. */
export const estimate = (usd: number | undefined) => (usd === undefined ? 'unknown' : money(usd));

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
  if (!state.settings.acceptedTerms) return 'the source-access notice is not accepted';
  return 'the selected model is not available to your key';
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
  const ceiling = pullCeiling(outlook, settings.budgets, settings.visualFallback);
  const q = queueOutlook(jobs, outlook, ceiling);
  if (!q.remaining && !q.spent.tokens && !q.working.length) return null;
  const history = outlook.history;
  const off = unavailable(state);
  return (
    <section aria-label="Claude cost">
      <div className="section-heading">
        <h2>Claude cost</h2>
        <button className="plain-link" onClick={() => navigate('Settings')}>
          Change limits <ArrowRight size={12} />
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
                  : ceiling && !q.remaining
                    ? money(0)
                    : '—'
              }
              note={
                q.likelyUsd !== undefined
                  ? 'at the rate of your last ' + plural(history.pulls, 'pull')
                  : !ceiling
                    ? 'no price for ' + outlook.model
                    : 'shown after ' + HISTORY_MIN + ' finished pulls'
              }
            />
            <Figure
              label="At most for the rest"
              value={estimate(q.ceilingUsd)}
              note={plural(q.remaining, 'pull') + ' still to run'}
            />
          </div>
          {q.working.map((job) => (
            <p className="cost-live" key={job.id} data-job={job.id}>
              <LoaderCircle size={13} className="spin" aria-hidden="true" />
              Claude is working on {sectionLabel(job.target)} of {job.target.codeId}:{' '}
              {costText(job.claude!)} so far · {compact(job.claude!.tokens)} tokens
            </p>
          ))}
          {off ? (
            <Notice live={false}>
              The queue cannot call Claude now because {off}, so it makes no Claude calls. A pull
              CodePull cannot find by itself stops and waits for you.
            </Notice>
          ) : !ceiling ? (
            <Notice tone="warn" live={false}>
              The price list in the app has no price for {outlook.model}, so what Claude costs cannot be
              estimated. Tokens are still counted.
            </Notice>
          ) : null}
          <p className="hint">
            Most pulls cost nothing in Claude: CodePull finds and reads the page by itself. Claude is
            asked only for a section it cannot place: a search of the code&rsquo;s contents
            {ceiling && <>, at most {money(ceiling.search)} a pull at your limits</>}
            {settings.visualFallback && (
              <>, then a look at the page{ceiling && <>, at most {money(ceiling.look)}</>}</>
            )}
            .{' '}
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
 * What Claude may cost on a plan. Before approval: the most it can cost on the pulls the plan will
 * make (`pulls`, with up to `more` cross-references), and what it would likely cost. After: what it
 * has cost so far and the most it can still cost.
 */
export function PlanClaude({
  plan,
  jobs,
  pulls,
  more,
  unit,
}: {
  plan: Plan;
  jobs: Job[];
  pulls: number;
  more: number;
  unit: string;
}) {
  const { state } = useWorkspace();
  const outlook = state.claude;
  const ceiling = pullCeiling(outlook, state.settings.budgets, state.settings.visualFallback);
  const drafting = plan.claude?.tokens ? plan.claude : undefined;
  const drafted = drafting
    ? drafting.unpricedTokens && !drafting.estCostUsd
      ? ' What drafting this plan cost is unknown.'
      : ` Drafting this plan cost est. ${spentValue(drafting)}.`
    : '';
  if (plan.status === 'draft') {
    if (!pulls) return <>Claude: nothing, because nothing needs a page load.{drafted}</>;
    if (unavailable(state))
      return <>Claude is not set up, so these pulls make no Claude calls.{drafted}</>;
    if (!ceiling)
      return (
        <>
          Claude: no price is listed for {outlook.model}, so its cost cannot be estimated.{drafted}
        </>
      );
    const all = project(pulls + more, outlook, ceiling);
    const likely = project(pulls, outlook, ceiling).likelyUsd;
    return (
      <>
        Claude: nothing for a {unit} CodePull finds by itself. At most {money(all.ceilingUsd ?? 0)} if
        every one needed its help
        {likely !== undefined &&
          `; about ${money(likely)} at the rate of your last ${plural(outlook.history.pulls, 'pull')}`}
        .{drafted}
      </>
    );
  }
  const spent = spentOn(jobs);
  const remaining = uniqueJobs(jobs).filter(stillToRun).length;
  const rest = project(remaining, outlook, ceiling).ceilingUsd;
  return (
    <>
      Claude: {costText(spent)} on these pulls so far
      {drafting && ` and ${costText(drafting)} drafting the plan`}
      {remaining > 0 && `. At most ${estimate(rest)} for the ${plural(remaining, unit)} still to run`}.
    </>
  );
}
