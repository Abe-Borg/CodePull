/**
 * Whether Settings shows its advanced part. CodePull chooses every value there for the user, so it
 * is hidden until asked for, and the choice is remembered on this computer.
 */
const key = 'codepull.settings.advanced';

export function advancedShown(): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    // Storage can be unavailable. The advanced part is then hidden at every start.
    return false;
  }
}
export function setAdvancedShown(shown: boolean) {
  try {
    localStorage.setItem(key, shown ? '1' : '0');
  } catch {
    // Not remembered. It still shows for as long as the page is open.
  }
}
