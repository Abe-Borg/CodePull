import type { SiteAdapter } from './adapter';
import { upcodes } from './upcodes/adapter';

const adapters: ReadonlyMap<string, SiteAdapter> = new Map([[upcodes.id, upcodes]]);

/** A site module by its stable ID. A disabled module is treated as absent. */
export function getSiteAdapter(siteId: string): SiteAdapter {
  const adapter = adapters.get(siteId);
  if (!adapter?.enabled) throw new Error('This source does not have an enabled CodePull adapter.');
  return adapter;
}
export function listSiteAdapters(): readonly SiteAdapter[] {
  return [...adapters.values()].filter((adapter) => adapter.enabled);
}
