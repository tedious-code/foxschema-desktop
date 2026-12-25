/**
 * Where the window may go. Fox itself stays in the app; every other web page
 * opens in the person's own browser; anything else is refused.
 */
export type Destination = 'app' | 'browser' | 'browser-sign-in' | 'refuse';

export function destinationOf(target: string, appOrigin: string): Destination {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return 'refuse';
  }
  if (url.origin === appOrigin) {
    // Google and Microsoft refuse sign-in inside an app window, and the cookie
    // that finishes it would be in the wrong browser. See docs/PLAN.md, stage 3.
    return /^\/api\/auth\/sso\/[^/]+\/start\/?$/.test(url.pathname) ? 'browser-sign-in' : 'app';
  }
  return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:' ? 'browser' : 'refuse';
}
