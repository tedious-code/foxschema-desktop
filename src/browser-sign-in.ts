/**
 * Google, Microsoft and GitHub sign-in, in the person's own browser.
 *
 * Google and Microsoft refuse to sign people in inside an app window. So the
 * browser signs in, and Fox hands the session to this window. Fox does that
 * only for the program that started it, which the key proves: see
 * packages/server/src/platform/identity/app-sign-in.ts in foxSchema.
 */

export interface SignInSteps {
  /** Ask Fox's own server, with this window's cookies. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  openBrowser: (url: string) => Promise<void>;
  /** Tell the person to go to the browser. Resolves with what they chose; `signal` closes it. */
  askToWait: (signal: AbortSignal) => Promise<'cancel' | 'open-again'>;
}

/** The provider in the address of Fox's own "Continue with…" buttons. */
export function providerOf(target: string): string {
  return /^\/api\/auth\/sso\/([a-z]+)\/start\/?$/.exec(new URL(target).pathname)?.[1] ?? '';
}

export const errorPage = (reason: string) => `/?sso_error=${encodeURIComponent(reason)}`;

/** Runs one sign-in. Returns the page of Fox to show next. */
export async function signInThroughBrowser(
  origin: string,
  key: string,
  provider: string,
  steps: SignInSteps,
  pollMs = 1000
): Promise<string> {
  const post = async (path: string, body: unknown) => {
    const answer = await steps.fetch(`${origin}/api/auth/sso/app${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fox-app-key': key },
      body: JSON.stringify(body),
      credentials: 'include',
    });
    const json = (await answer.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: answer.ok, status: answer.status, json };
  };

  const asked = await post('', { provider });
  const { id, url } = asked.json;
  if (!asked.ok || typeof id !== 'string' || typeof url !== 'string' || new URL(url).origin !== origin) {
    return errorPage(typeof asked.json.error === 'string' ? asked.json.error : 'Sign-in could not start.');
  }
  await steps.openBrowser(url);

  const closeBox = new AbortController();
  let cancelled = false;
  const box = (async () => {
    while (!closeBox.signal.aborted) {
      const choice = await steps.askToWait(closeBox.signal);
      if (closeBox.signal.aborted) return;
      if (choice === 'cancel') {
        cancelled = true;
        return;
      }
      await steps.openBrowser(url);
    }
  })();

  try {
    while (!cancelled) {
      // A server that is restarting does not answer; it then no longer knows this sign-in.
      const answer = await post('/collect', { id }).catch(() => undefined);
      if (answer?.ok && answer.json.done === true) {
        const next = answer.json.next;
        // Only ever a page of Fox itself.
        return typeof next === 'string' && /^\/(?![/\\])/.test(next) ? next : '/';
      }
      if (answer && !answer.ok && answer.status !== 429) {
        return errorPage(typeof answer.json.error === 'string' ? answer.json.error : 'Sign-in did not finish.');
      }
      await Promise.race([new Promise((done) => setTimeout(done, pollMs)), box]);
    }
    await post('/cancel', { id }).catch(() => undefined);
    return errorPage('Sign-in was cancelled.');
  } finally {
    closeBox.abort();
  }
}
