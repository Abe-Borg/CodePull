import { findCrossReferences } from '../document/references';
import type { SiteAdapter } from './adapter';
import { accountBrowser } from './index';
import { ADAPTER_VERSION, AUTOMATED_ACCESS, parseViewerURL, permittedNavigation } from './policy';

const upcodes: SiteAdapter = Object.freeze({
  id: 'upcodes',
  displayName: 'UpCodes',
  version: ADAPTER_VERSION,
  enabled: true,
  supportedModes: Object.freeze(['assistive'] as const),
  capabilities: Object.freeze({
    persistentAccounts: true,
    selectionCapture: true,
    pageAdoptionEvidence: true,
    autonomousNavigation: AUTOMATED_ACCESS,
  }),
  parseViewerURL,
  permittedNavigation,
  findCrossReferences,
  open: accountBrowser.open.bind(accountBrowser),
  capture: accountBrowser.capture.bind(accountBrowser),
  closeAll: accountBrowser.closeAll.bind(accountBrowser),
  closeAccount: accountBrowser.closeAccount.bind(accountBrowser),
  checkSession: accountBrowser.checkSession.bind(accountBrowser),
});
const adapters: ReadonlyMap<string, SiteAdapter> = new Map([[upcodes.id, upcodes]]);

export function getSiteAdapter(siteId: string): SiteAdapter {
  const adapter = adapters.get(siteId);
  if (!adapter?.enabled) throw new Error('This source does not have an enabled CodePull adapter.');
  return adapter;
}
export function listSiteAdapters(): readonly SiteAdapter[] {
  return [...adapters.values()].filter((adapter) => adapter.enabled);
}
