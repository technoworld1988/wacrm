'use client';

// Facebook JS SDK loader shared by "Connect WhatsApp" (Embedded Signup)
// and "Connect Facebook & Instagram" (Facebook Login for Business).

export type FbLoginResponse = { authResponse?: { code?: string; accessToken?: string } | null; status?: string };
export type FbSdk = {
  init: (o: Record<string, unknown>) => void;
  login: (cb: (r: FbLoginResponse) => void, o: Record<string, unknown>) => void;
};

declare global {
  interface Window {
    FB?: FbSdk;
    fbAsyncInit?: () => void;
  }
}

const SDK_SRC = 'https://connect.facebook.net/en_US/sdk.js';

const SDK_TIMEOUT_MS = 15_000;

export function loadFacebookSdk(appId: string, version: string): Promise<FbSdk> {
  return new Promise((rawResolve, rawReject) => {
    // An ad blocker or a half-loaded script can leave fbAsyncInit uncalled,
    // which used to leave the button spinning forever.
    const timer = setTimeout(() => rawReject(new Error('Facebook SDK timed out')), SDK_TIMEOUT_MS);
    const resolve = (fb: FbSdk) => {
      clearTimeout(timer);
      rawResolve(fb);
    };
    const reject = (e: Error) => {
      clearTimeout(timer);
      rawReject(e);
    };
    if (window.FB) {
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB);
      return;
    }
    window.fbAsyncInit = () => {
      if (!window.FB) return reject(new Error('Facebook SDK failed to load'));
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB);
    };
    if (!document.querySelector(`script[src="${SDK_SRC}"]`)) {
      const s = document.createElement('script');
      s.src = SDK_SRC;
      s.async = true;
      s.defer = true;
      s.crossOrigin = 'anonymous';
      s.onerror = () => reject(new Error('Facebook SDK failed to load'));
      document.body.appendChild(s);
    }
  });
}


export type GuardedLoginOutcome = 'blocked' | 'abandoned';

/**
 * FB.login, plus a watchdog for the two cases where Facebook never calls back:
 *  - the browser blocked the pop-up (the page never loses focus), and
 *  - the person closed the pop-up window without finishing.
 * Exactly one of `onResponse` / `onGiveUp` runs. Returns a cancel function.
 */
export function guardedFbLogin(
  FB: FbSdk,
  options: Record<string, unknown>,
  onResponse: (r: FbLoginResponse) => void,
  onGiveUp: (why: GuardedLoginOutcome) => void,
  timing: { blockedAfterMs?: number; abandonedAfterMs?: number } = {},
): () => void {
  const blockedAfterMs = timing.blockedAfterMs ?? 2500;
  const abandonedAfterMs = timing.abandonedAfterMs ?? 2000;
  let settled = false;
  let leftPage = false;
  let abandonTimer: ReturnType<typeof setTimeout> | undefined;

  const cleanup = () => {
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
    clearTimeout(blockedTimer);
    if (abandonTimer) clearTimeout(abandonTimer);
  };
  const giveUp = (why: GuardedLoginOutcome) => {
    if (settled) return;
    settled = true;
    cleanup();
    onGiveUp(why);
  };
  const onBlur = () => {
    leftPage = true;
    if (abandonTimer) clearTimeout(abandonTimer);
  };
  const onFocus = () => {
    if (!leftPage || settled) return;
    // Back on the page with no answer yet: give Facebook a moment to call back.
    abandonTimer = setTimeout(() => giveUp('abandoned'), abandonedAfterMs);
  };
  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);
  const blockedTimer = setTimeout(() => {
    if (!leftPage && document.hasFocus()) giveUp('blocked');
  }, blockedAfterMs);

  FB.login((r) => {
    if (settled) return;
    settled = true;
    cleanup();
    onResponse(r);
  }, options);

  return () => {
    settled = true;
    cleanup();
  };
}
