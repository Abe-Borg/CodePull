import { createContext, useContext } from 'react';
import type { DraftRequest, Plan, State } from '../shared/bridge';
import type { Page } from './components';

export interface WorkspaceActions {
  state: State;
  busy: string;
  error: string;
  run: (label: string, work: () => Promise<void>) => Promise<void>;
  draft: (input: DraftRequest) => Promise<Plan>;
  notify: (message: string) => void;
  navigate: (page: Page) => void;
  openPlan: (plan: Plan) => void;
  openPull: (id: string) => Promise<void>;
  openSample: () => Promise<void>;
}
export const AppContext = createContext<WorkspaceActions | null>(null);
export function useWorkspace() {
  const context = useContext(AppContext);
  if (!context) throw new Error('The workspace is unavailable.');
  return context;
}
