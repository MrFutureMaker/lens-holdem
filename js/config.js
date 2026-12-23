// Where online tables live. ?api=/api points the page at a test server on this computer.
const LIVE = 'https://fyhvfejlnznczwstxpgq.supabase.co/functions/v1/poker';

function pick() {
  const wanted = new URLSearchParams(location.search).get('api');
  if (!wanted) return LIVE;
  try {
    const url = new URL(wanted, location.href);
    // Only this site or this computer may stand in, so a shared link cannot send play somewhere else.
    const local = url.origin === location.origin || url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    return local ? url.href : LIVE;
  } catch (e) {
    return LIVE;
  }
}

export const API = pick();
