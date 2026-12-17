// Recording links minted by Replay QA carry a short-lived read token in the URL fragment:
//   /recording/<id>#token=<read token>&reopen=<Replay QA URL that mints a fresh link>
// The fragment is never sent to a server. We read it once, remove it from the address bar,
// and keep the token in memory only.

export interface RecordingLinkToken {
  token: string;
  reopenUrl: string | null;
}

const ALLOWED_REOPEN_HOSTS = new Set([
  "qa.replay.io",
  "staging.qa.replay.io",
  "loop-qa.replay.io",
  "loop-qa-j63k5x.netlify.app",
  "loop-qa-staging.netlify.app",
]);

// Netlify deploy previews and branch deploys, e.g. pr-123--loop-qa-j63k5x.netlify.app
const ALLOWED_REOPEN_PREVIEW_HOST = /^[a-z0-9-]+--loop-qa-(j63k5x|staging)\.netlify\.app$/;

let recordingLinkToken: RecordingLinkToken | null = null;

export function isAllowedReopenUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return false;
  }

  return ALLOWED_REOPEN_HOSTS.has(url.hostname) || ALLOWED_REOPEN_PREVIEW_HOST.test(url.hostname);
}

export function parseRecordingLinkFragment(hash: string): {
  link: RecordingLinkToken | null;
  remainingHash: string;
} {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("token");
  if (!params.has("token") && !params.has("reopen")) {
    return { link: null, remainingHash: hash };
  }

  const reopen = params.get("reopen");
  params.delete("token");
  params.delete("reopen");
  const remaining = params.toString();

  return {
    link: token ? { token, reopenUrl: reopen && isAllowedReopenUrl(reopen) ? reopen : null } : null,
    remainingHash: remaining ? `#${remaining}` : "",
  };
}

// Reads the link token from the current URL fragment (if there is one), removes it from the
// address bar, and remembers it for the rest of the page's lifetime.
export function consumeRecordingLinkToken(): RecordingLinkToken | null {
  if (typeof window === "undefined") {
    return recordingLinkToken;
  }

  const { link, remainingHash } = parseRecordingLinkFragment(window.location.hash);
  if (remainingHash !== window.location.hash) {
    const { pathname, search } = window.location;
    // Keep history.state: the Next.js router stores its own state there.
    window.history.replaceState(window.history.state, "", `${pathname}${search}${remainingHash}`);
  }

  if (link) {
    recordingLinkToken = link;
  }

  return recordingLinkToken;
}

export function getRecordingLinkToken(): string | null {
  return recordingLinkToken?.token ?? null;
}

export function getRecordingLinkReopenUrl(): string | null {
  return recordingLinkToken?.reopenUrl ?? null;
}

export function resetRecordingLinkTokenForTests() {
  recordingLinkToken = null;
}
