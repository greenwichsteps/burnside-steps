export const ORIGIN = "https://relay.example.com";
// `...init` is spread first so a caller-supplied `headers` (e.g. `{ Cookie }`) merges with the
// default Origin instead of clobbering it. An explicit Origin in init.headers still overrides.
export const req = (path: string, init: RequestInit = {}) =>
  new Request(`${ORIGIN}${path}`, { ...init, headers: { Origin: ORIGIN, ...(init.headers || {}) } });
