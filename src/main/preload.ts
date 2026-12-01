import { contextBridge, ipcRenderer } from 'electron';
import type { Bridge } from '../shared/bridge';
const invoke = (name: string, ...args: unknown[]) => ipcRenderer.invoke('codepull:' + name, ...args);
const bridge: Bridge = {
  state: () => invoke('state'),
  draft: (data, runId) => invoke('draft', data, runId),
  harvest: (input) => invoke('harvest', input),
  stopDraft: (runId) => invoke('stopDraft', runId),
  startRun: (input) => invoke('startRun', input),
  answerRun: (runId, answer) => invoke('answerRun', runId, answer),
  stopRun: (runId) => invoke('stopRun', runId),
  knownReferences: (items) => invoke('knownReferences', items),
  savePlan: (p) => invoke('savePlan', p),
  approve: (p) => invoke('approve', p),
  account: (action, id, label) => invoke('account', action, id, label),
  job: (action, id, accountId) => invoke('job', action, id, accountId),
  sitePassword: (id, credentials) => invoke('sitePassword', id, credentials),
  pause: (p) => invoke('pause', p),
  derivePartial: (id, retained, reason) => invoke('derivePartial', id, retained, reason),
  importSample: () => invoke('importSample'),
  pull: (id) => invoke('pull', id),
  library: (action, id) => invoke('library', action, id),
  exportPull: (id, format) => invoke('exportPull', id, format),
  exportIndex: () => invoke('exportIndex'),
  combinePreview: (ids) => invoke('combinePreview', ids),
  combine: (request) => invoke('combine', request),
  revealCombined: () => invoke('revealCombined'),
  bundle: (id) => invoke('bundle', id),
  reissue: (id) => invoke('reissue', id),
  revealBundle: (id) => invoke('revealBundle', id),
  zipBundle: (id) => invoke('zipBundle', id),
  settings: (patch) => invoke('settings', patch),
  key: (action, key) => invoke('key', action, key),
  search: (query) => invoke('search', query),
  catalog: (action: string, ...rest: unknown[]) => invoke('catalog', action, ...rest),
  diagnostics: (action, accountId) => invoke('diagnostics', action, accountId),
  reportProblem: (problem) => invoke('reportProblem', problem),
  wipeAll: (confirm) => invoke('wipeAll', confirm),
  clearContent: (confirm) => invoke('clearContent', confirm),
  dismiss: (list, id) => invoke('dismiss', list, id),
  checkForUpdates: () => invoke('checkForUpdates'),
  openDownloadPage: () => invoke('openDownloadPage'),
  subscribe: (listener) => {
    const handler = () => listener();
    ipcRenderer.on('codepull:changed', handler);
    return () => ipcRenderer.removeListener('codepull:changed', handler);
  },
};
contextBridge.exposeInMainWorld('codepull', bridge);
