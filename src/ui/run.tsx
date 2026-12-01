import {
  ArrowRight,
  CircleStop,
  Eye,
  LoaderCircle,
  MessageCircleQuestion,
  RotateCcw,
  Send,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AgentRun, Job } from '../shared/bridge';
import { Badge, Busy, Notice } from './components';
import { useWorkspace } from './context';
import {
  blockReason,
  clockTime,
  compact,
  dateTime,
  isRunning,
  isUserRun,
  jobStatus,
  money,
  plural,
  readable,
  runStatus,
  sectionLabel,
} from './format';

/** One request from start to outcome: what was done, any question, and where the result is. */
export function RunPanel({
  run,
  reuse,
  planLink = true,
  close,
}: {
  run: AgentRun;
  /** Put a stopped or refused request back in the form. */
  reuse?: (run: AgentRun) => void;
  /** False where the panel already sits on the plan it produced. */
  planLink?: boolean;
  /** Put a finished request's panel away. A request still working stays in view. */
  close?: () => void;
}) {
  const { state, openPull, openPlan, navigate } = useWorkspace();
  const [answer, setAnswer] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState('');
  const log = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const list = log.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [run.id, run.log.length]);
  useEffect(() => {
    setAnswer('');
    setProblem('');
  }, [run.id, run.question?.text]);
  const act = (work: () => Promise<void>) => {
    setSending(true);
    setProblem('');
    work()
      .catch((e: unknown) => setProblem(readable(e)))
      .finally(() => setSending(false));
  };
  const status = runStatus[run.status];
  const live = run.status === 'running' || run.status === 'awaiting_user';
  // An exact request is resolved by code alone and carries no model.
  const direct = !run.model && run.usage.iterations === 0;
  const question = run.status === 'awaiting_user' ? run.question : undefined;

  const jobs = new Map<string, Job>();
  for (const id of run.jobIds) {
    const job = state.jobs.find((j) => j.id === id);
    if (job) jobs.set(id, job);
  }
  const pulledByJobs = new Set([...jobs.values()].map((j) => j.pullId));
  const pullIds = run.pullIds.filter((id) => !pulledByJobs.has(id));
  const found = planLink && run.planId ? state.plans.find((p) => p.id === run.planId) : undefined;
  const plan = found?.mode === 'project' ? found : undefined;
  const tokens = run.usage.input + run.usage.output + run.usage.cacheRead + run.usage.cacheWrite;
  return (
    <section className="panel run-panel" aria-label="Request progress">
      <div className="panel-heading">
        <div className="grow">
          <h2>{run.kind === 'project_plan' ? 'Project plan' : 'Your request'}</h2>
          <p className="hint wrap">
            {run.request.length > 180 ? run.request.slice(0, 180) + '…' : run.request}
          </p>
        </div>
        <span role="status">
          <Badge value={status.label} tone={status.tone} />
        </span>
        {/* A limit question offers Stop as one of its answers. A run the queue started for one of
            its pulls is stopped with that pull, in the queue, never from here. */}
        {live && isUserRun(run) && question?.kind !== 'budget' && (
          <button
            className="button"
            disabled={sending}
            onClick={() => act(() => window.codepull.stopRun(run.id))}
          >
            <CircleStop size={14} />
            Stop
          </button>
        )}
        {!live && close && (
          <button className="icon-button" aria-label="Close this request" title="Close" onClick={close}>
            <X size={16} />
          </button>
        )}
      </div>
      <div className="panel-body stack">
        <ol
          className="run-log"
          role="log"
          aria-live="polite"
          aria-label="What has happened so far"
          tabIndex={0}
          ref={log}
        >
          {run.log.map((line, index) => (
            <li key={index}>
              <time dateTime={line.at}>{clockTime(line.at)}</time>
              <span>{line.text}</span>
            </li>
          ))}
        </ol>
        {run.status === 'running' && (
          <Busy label="Working. Pages load at a human pace, so this can take a minute." />
        )}
        {question && (
          <form
            className="question"
            aria-label={question.kind === 'budget' ? 'A limit was reached' : 'Question'}
            onSubmit={(e) => {
              e.preventDefault();
              const text = answer.trim();
              if (text) act(() => window.codepull.answerRun(run.id, text));
            }}
          >
            <p className="question-text">
              <MessageCircleQuestion size={17} />
              <span>{question.text}</span>
            </p>
            {!!question.options.length && (
              <div className="actions" role="group" aria-label="Choose an answer">
                {question.options.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={
                      'button' + (question.kind === 'budget' && option === 'Continue' ? ' primary' : '')
                    }
                    disabled={sending}
                    onClick={() => act(() => window.codepull.answerRun(run.id, option))}
                  >
                    {option}
                  </button>
                ))}
              </div>
            )}
            {question.allowFreeText && (
              <div className="answer-row">
                <label className="field grow">
                  {question.options.length ? 'Or answer in your own words' : 'Your answer'}
                  <input value={answer} maxLength={2000} onChange={(e) => setAnswer(e.target.value)} />
                </label>
                <button type="submit" className="button primary" disabled={sending || !answer.trim()}>
                  <Send size={14} />
                  Send answer
                </button>
              </div>
            )}
            {question.kind === 'budget' && (
              <p className="hint">
                You can change these limits in Settings: the monthly spending limit, and the step limits
                under the advanced settings.
              </p>
            )}
          </form>
        )}
        {problem && <Notice tone="error">{problem}</Notice>}
        {!live && run.summary && (
          <div
            className={'run-summary' + (run.status === 'failed' ? ' run-summary-failed' : '')}
            role="status"
          >
            {run.summary}
          </div>
        )}
        {(jobs.size > 0 || pullIds.length > 0 || plan) && (
          <ul className="outcome" aria-label="Results">
            {plan && (
              <li className="outcome-row">
                <div className="grow">
                  <strong>{plan.title}</strong>
                  <div className="muted">
                    {plan.status === 'draft'
                      ? 'Draft plan with ' +
                        plural(plan.items.length, 'section') +
                        '. Nothing is pulled until you approve it.'
                      : 'Approved plan with ' +
                        plural(plan.items.filter((i) => i.included).length, 'section') +
                        '.'}
                  </div>
                </div>
                <button
                  className={'button' + (plan.status === 'draft' ? ' primary' : '')}
                  onClick={() => openPlan(plan)}
                >
                  {plan.status === 'draft' ? 'Review plan' : 'Open plan'}
                  <ArrowRight size={14} />
                </button>
              </li>
            )}
            {[...jobs.values()].map((job) => {
              const label = jobStatus[job.status];
              return (
                <li className="outcome-row" key={job.id}>
                  <div className="grow">
                    <div className="inline">
                      <span className="section-number">{sectionLabel(job.target)}</span>
                      <strong className="wrap">{job.target.codeId}</strong>
                    </div>
                    <div className="muted">
                      {job.status === 'blocked' && job.blockedReason
                        ? blockReason[job.blockedReason] + '. '
                        : ''}
                      {job.detail}
                    </div>
                  </div>
                  <span role="status" className="inline">
                    {isRunning(job.status) && (
                      <LoaderCircle size={14} className="spin" aria-hidden="true" />
                    )}
                    <Badge value={label.label} tone={label.tone} />
                  </span>
                  {job.status === 'complete' && job.pull ? (
                    <button className="button" onClick={() => void openPull(job.pull!.id)}>
                      <Eye size={14} />
                      Open pull
                    </button>
                  ) : (
                    job.status !== 'cancelled' && (
                      <button className="plain-link" onClick={() => navigate('Pull queue')}>
                        Open queue <ArrowRight size={12} />
                      </button>
                    )
                  )}
                </li>
              );
            })}
            {pullIds.map((id) => {
              const pull = state.pulls.find((p) => p.id === id);
              const earlier = pull && Date.parse(pull.pulledAt) < Date.parse(run.createdAt);
              return (
                <li className="outcome-row" key={id}>
                  <div className="grow">
                    {pull ? (
                      <>
                        <div className="inline">
                          <span className="section-number">{sectionLabel(pull.target)}</span>
                          <strong className="wrap">{pull.title || pull.target.codeId}</strong>
                        </div>
                        <div className="muted">
                          {earlier
                            ? 'Already in your library · pulled '
                            : 'Saved to your library · pulled '}
                          {dateTime(pull.pulledAt)}
                        </div>
                      </>
                    ) : (
                      <div className="muted">A saved pull that has since been replaced.</div>
                    )}
                  </div>
                  {pull && (
                    <Badge
                      value={earlier ? 'Already in library' : 'Pulled'}
                      tone={earlier ? 'info' : 'good'}
                    />
                  )}
                  <button className="button" onClick={() => void openPull(id)}>
                    <Eye size={14} />
                    Open pull
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="row-between">
          <span className="hint">
            {direct
              ? 'Resolved without Claude. No tokens were used.'
              : `Claude · ${state.models.find((m) => m.id === run.model)?.name ?? run.model} · ` +
                `${plural(run.usage.iterations, 'step')} · ${compact(tokens)} tokens · ` +
                `est. ${money(run.usage.estCostUsd)}`}
          </span>
          {reuse && (run.status === 'failed' || run.status === 'cancelled') && (
            <button className="plain-link" onClick={() => reuse(run)}>
              <RotateCcw size={13} />
              Edit and start again
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
