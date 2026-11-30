import { createContext, useContext } from 'react';
import type { Plan, RunRequest, State } from '../shared/bridge';
import type { Page } from './components';

export interface WorkspaceActions {
  state: State;
  /** The label of the action in flight, or '' when idle. One action runs at a time. */
  busy: string;
  error: string;
  run: (label: string, work: () => Promise<void>) => Promise<void>;
  /** True while a pause or a resume is being carried out. */
  pausing: boolean;
  /**
   * Pause or resume pulling. Unlike `run`, it does not wait for the action in flight and is never
   * held back by one: stopping the queue must work whatever else the app is doing.
   */
  setPaused: (paused: boolean) => void;
  notify: (message: string) => void;
  navigate: (page: Page) => void;
  openPlan: (plan: Plan) => void;
  openPull: (id: string) => Promise<void>;
  openSample: () => Promise<void>;
  /** The request whose progress the New request page shows. */
  shownRun: string;
  showRun: (id: string) => void;
  /** Start a request. Resolves to its run ID, or '' when it could not start (the reason is in `error`). */
  startRun: (input: RunRequest) => Promise<string>;
}
export const AppContext = createContext<WorkspaceActions | null>(null);
export function useWorkspace() {
  const context = useContext(AppContext);
  if (!context) throw new Error('The workspace is unavailable.');
  return context;
}
