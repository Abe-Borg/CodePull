/**
 * Executed only in the page's isolated world. Reads visible sign-in, challenge and access
 * notices. No credentials or page text are returned, and nothing on the page is touched.
 */
export function inspectSession() {
  function visible(el: Element) {
    return el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  }
  if (
    /^\/(?:user\/)?(?:log[-_]?in|sign[-_]?in)(?:[/?#]|$)/i.test(location.pathname) ||
    Array.from(document.querySelectorAll('input[type=password]')).some(visible)
  ) {
    return { state: 'signed_out' as const, reason: 'The account window is showing a sign-in form.' };
  }
  const notices = [
    document.title,
    ...Array.from(document.querySelectorAll('[role=dialog],dialog[open], h1'))
      .filter(visible)
      .map((el) => (el as HTMLElement).innerText?.slice(0, 700) || ''),
  ];
  if (
    notices.some((t) =>
      /verify (?:that )?you are (?:a )?human|checking your browser|just a moment(?:\.\.\.|…)|security verification|complete the captcha/i.test(
        t,
      ),
    )
  ) {
    return {
      state: 'unknown' as const,
      reason: 'A security challenge is active.',
      blocked: 'challenge' as const,
    };
  }
  if (
    notices.some((t) =>
      /subscription required|upgrade (?:your plan )?to (?:view|access)|subscribe to (?:continue|view|access)|access denied/i.test(
        t,
      ),
    )
  ) {
    return {
      state: 'unknown' as const,
      reason: 'The site reports that this content requires access.',
      blocked: 'paywall' as const,
    };
  }
  if (notices.some((t) => /too many requests|rate limit(?:ed)? exceeded/i.test(t))) {
    return {
      state: 'unknown' as const,
      reason: 'The site asked this account to slow down.',
      blocked: 'rate_limited' as const,
    };
  }
  const controls = Array.from(
    document.querySelectorAll<HTMLElement>('a,button,[role=button],[role=menuitem]'),
  ).filter(visible);
  const controlLabels = (el: HTMLElement) => [el.getAttribute('aria-label'), el.title, el.innerText];
  if (
    controls.some((el) =>
      controlLabels(el).some((s) => /^(?:sign out|log out|logout)$/i.test(s?.trim() || '')),
    )
  )
    return { state: 'signed_in' as const, reason: 'A visible sign-out control is present.' };
  if (
    /^\/home\/?$/.test(location.pathname) &&
    controls.some((el) => controlLabels(el).some((s) => /\bopen user menu\b/i.test(s || ''))) &&
    Array.from(document.querySelectorAll<HTMLElement>('h1,h2,h3,[role=heading]')).some(
      (el) => visible(el) && /^welcome back,\s*\S/i.test(el.innerText.trim()),
    )
  )
    return {
      state: 'signed_in' as const,
      reason: 'UpCodes shows your account menu and personal welcome.',
    };
  return {
    state: 'unknown' as const,
    reason:
      'Sign-in could not be confirmed. Open the user menu in UpCodes, leave it open, return to CodePull and check again.',
  };
}
