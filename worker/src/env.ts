/** Types for the Worker environment (kept in a plain `.ts` file so `tsc --noEmit` sees them). */
export interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface Env {
  /** Workers Static Assets binding for `./dist` (see wrangler.toml). */
  ASSETS: Fetcher;
}
