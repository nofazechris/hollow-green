export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface GitHub {
  readonly signedIn: boolean;
  json<T>(path: string): Promise<T>;
  text(path: string): Promise<string>;
}

const MAX_LOG_BYTES = 5_000_000;
const TRIES = 3;
/** After this many requests in a row fail for good, assume the connection is gone instead of waiting on each one. */
const GIVE_UP_AFTER = 4;
const UNREACHABLE = 'could not reach GitHub';

/** A GitHub client that can only read: there is no way to send anything but GET through it. */
export function createGitHub(token: string | null, fetchFn: typeof fetch = fetch, pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): GitHub {
  let lost = 0;
  /** Reading is always safe to repeat, so a dropped connection or a hiccup on GitHub's side gets another go. */
  const retry = async <T>(attempt: () => Promise<T>): Promise<T> => {
    for (let n = 1; ; n++) {
      if (lost >= GIVE_UP_AFTER) throw new GitHubError(0, UNREACHABLE);
      try {
        const value = await attempt();
        lost = 0;
        return value;
      } catch (e) {
        const error = e instanceof GitHubError ? e : new GitHubError(0, UNREACHABLE);
        if (error.status !== 0 && error.status < 500) {
          lost = 0;
          throw error;
        }
        if (n >= TRIES) {
          lost++;
          throw error;
        }
        await pause(n * 700);
      }
    }
  };
  const get = async (path: string, accept: string): Promise<Response> => {
    const res = await fetchFn(`https://api.github.com${path}`, {
      method: 'GET',
      headers: { accept, 'user-agent': 'hollow-green', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return res;
    await res.body?.cancel();
    if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) throw new GitHubError(429, 'GitHub’s request limit was reached, try again later');
    const why: Record<number, string> = { 401: 'GitHub refused the token', 403: 'no permission', 404: 'not found', 410: 'no longer available' };
    throw new GitHubError(res.status, why[res.status] ?? `GitHub answered ${res.status}`);
  };
  return {
    signedIn: token !== null,
    json: <T>(path: string) => retry(async () => (await (await get(path, 'application/vnd.github+json')).json()) as T),
    text: (path) => retry(async () => {
      const res = await get(path, 'application/vnd.github.raw+json');
      const decoder = new TextDecoder();
      let out = '';
      let size = 0;
      for await (const chunk of res.body ?? []) {
        size += chunk.byteLength;
        out += decoder.decode(chunk, { stream: true });
        if (size > MAX_LOG_BYTES) break;
      }
      return out + decoder.decode();
    }),
  };
}
