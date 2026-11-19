/**
 * Page programs for signing in with a saved password. Each runs in the page's isolated world and
 * is serialized, so it closes over nothing (see `src/browser/isolated.ts`). The first argument is
 * the shared DOM reader, unused here.
 *
 * None of them receives or returns a credential. They find, focus and submit the site's own form;
 * the main process types the saved values into the focused field.
 */

/** What the page shows for signing in. Field kinds only: never a value. */
export function signInState(_kit: unknown) {
  function usable(el: HTMLElement) {
    const input = el as HTMLInputElement;
    return (
      el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility === 'visible' &&
      !input.disabled &&
      !input.readOnly
    );
  }
  const describe = (el: HTMLInputElement) =>
    [el.name, el.id, el.getAttribute('aria-label'), el.placeholder, el.autocomplete]
      .filter(Boolean)
      .join(' ');
  const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('input')).filter(usable);
  const password = inputs.find((i) => i.type === 'password');
  const code = inputs.find(
    (i) =>
      i.type !== 'password' &&
      i.type !== 'email' &&
      (i.autocomplete === 'one-time-code' ||
        /\b(?:one[-_ ]?time|otp|verification|security|2fa|mfa|auth(?:entication)?)[-_ ]?code\b|\bcode\b/i.test(
          describe(i),
        )),
  );
  const username = inputs.find(
    (i) =>
      i !== code &&
      (i.type === 'email' ||
        /^(?:username|email)$/i.test(i.autocomplete) ||
        ((i.type === 'text' || !i.type) && /user|e-?mail|login/i.test(describe(i)))),
  );
  return {
    username: !!username,
    usernameFilled: !!username && username.value.length > 0,
    password: !!password,
    passwordFilled: !!password && password.value.length > 0,
    code: !!code && !password,
    onSignInPage: /^\/(?:user\/)?(?:log[-_]?in|sign[-_]?in)(?:[/?#]|$)/i.test(location.pathname),
  };
}

/** Focus one field of the sign-in form and clear it. True when it holds the focus. */
export function focusSignInField(_kit: unknown, field: 'username' | 'password') {
  function usable(el: HTMLElement) {
    const input = el as HTMLInputElement;
    return (
      el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility === 'visible' &&
      !input.disabled &&
      !input.readOnly
    );
  }
  const describe = (el: HTMLInputElement) =>
    [el.name, el.id, el.getAttribute('aria-label'), el.placeholder, el.autocomplete]
      .filter(Boolean)
      .join(' ');
  const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('input')).filter(usable);
  const target =
    field === 'password'
      ? inputs.find((i) => i.type === 'password')
      : inputs.find(
          (i) =>
            i.type === 'email' ||
            /^(?:username|email)$/i.test(i.autocomplete) ||
            ((i.type === 'text' || !i.type) && /user|e-?mail|login/i.test(describe(i))),
        );
  if (!target) return false;
  target.focus();
  target.select();
  return document.activeElement === target;
}

/** Which kind of field holds the focus, in the top document. Checked just before typing. */
export function focusedField(_kit: unknown) {
  const el = document.activeElement;
  if (!(el instanceof HTMLInputElement)) return 'none';
  if (el.type === 'password') return 'password';
  if (
    el.type === 'email' ||
    el.type === 'text' ||
    !el.type ||
    /^(?:username|email)$/i.test(el.autocomplete)
  )
    return 'username';
  return 'other';
}

/**
 * Submit the sign-in form: its own sign-in button, else the form itself. A control that names
 * signing up, a trial, a purchase or a password reset is never pressed.
 */
export function submitSignIn(_kit: unknown) {
  function usable(el: HTMLElement) {
    return el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  }
  const field =
    Array.from(document.querySelectorAll<HTMLInputElement>('input[type=password]')).find(usable) ??
    (document.activeElement instanceof HTMLInputElement ? document.activeElement : undefined);
  const scope: ParentNode = field?.form ?? document;
  const label = (el: HTMLElement) =>
    (el.getAttribute('aria-label') || (el as HTMLInputElement).value || el.innerText || '')
      .replace(/\s+/g, ' ')
      .trim();
  const never = /sign[-_ ]?up|register|trial|subscri|purchas|buy|pricing|upgrad|forgot|reset|create/i;
  const buttons = Array.from(
    scope.querySelectorAll<HTMLElement>('button, input[type=submit], [role=button]'),
  ).filter((el) => usable(el) && !(el as HTMLButtonElement).disabled && !never.test(label(el)));
  const named = buttons.find((el) => /^(?:sign in|log ?in|continue|next|submit)$/i.test(label(el)));
  const submit =
    named ??
    buttons.find((el) => (el as HTMLButtonElement).type === 'submit' && !!field?.form) ??
    undefined;
  if (submit) {
    submit.click();
    return true;
  }
  if (field?.form && typeof field.form.requestSubmit === 'function') {
    field.form.requestSubmit();
    return true;
  }
  return false;
}

/** On a page with no form, follow the site's own "Sign in" or "Log in" control. */
export function openSignIn(_kit: unknown) {
  function usable(el: HTMLElement) {
    return el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  }
  const label = (el: HTMLElement) =>
    (el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim();
  const control = Array.from(
    document.querySelectorAll<HTMLElement>('a[href], button, [role=button]'),
  ).find((el) => usable(el) && /^(?:sign in|log ?in)$/i.test(label(el)));
  if (!control) return false;
  control.click();
  return true;
}
