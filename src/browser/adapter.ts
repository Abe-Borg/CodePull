import type { Scope, SectionTree } from '../document/tree';
import type { CrossReference } from '../document/references';

export interface CaptureTarget {
  jurisdiction: string;
  codeId: string;
  edition: string;
  section: string;
  scope?: Scope;
  textBasis?: 'jurisdiction_adopted' | 'model_via_unamended_page';
}
export interface SourceCapture {
  tree: SectionTree;
  rawLines: string[];
  boundaryConfirmed: boolean;
}
export interface ViewerIdentity {
  jurisdiction: string;
  codeId: string;
  chapter?: string;
  anchor: string;
  sourceUrl: string;
}
export interface AccountSession {
  state: 'signed_in' | 'signed_out' | 'unknown';
  reason: string;
}
export type AccessMode = 'assistive' | 'automated';

/** Main-process contract for a trusted source module. Every read stays pinned to the supplied account. */
export interface SiteAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly supportedModes: readonly AccessMode[];
  readonly capabilities: Readonly<{
    persistentAccounts: boolean;
    selectionCapture: boolean;
    pageAdoptionEvidence: boolean;
    autonomousNavigation: boolean;
  }>;
  permittedNavigation(url: string): boolean;
  parseViewerURL(url: string): ViewerIdentity | null;
  open(accountId: string, label: string, userChosenUrl?: string): Promise<void>;
  checkSession(accountId: string): Promise<AccountSession>;
  capture(accountId: string, target: CaptureTarget): Promise<SourceCapture>;
  closeAccount(accountId: string, clearStorage?: boolean): Promise<void>;
  closeAll(): Promise<void>;
  findCrossReferences(tree: SectionTree): CrossReference[];
}
