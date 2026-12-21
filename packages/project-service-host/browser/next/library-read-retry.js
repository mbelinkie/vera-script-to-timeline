// Catalog reads get one fresh attempt, not a retry of an individual page.
// Only classified GET and response-body transport failures may request a retry.
const transient = Symbol("transient Library read");
const retryableStatus = new Set([408, 429, 500, 502, 503, 504]);

function rethrowTransport(error, current) {
  // Fetch's redirect:error rejection is indistinguishable from a network
  // TypeError. Retrying never follows a redirect or reuses old authorization.
  if (current() && (error instanceof TypeError || error?.name === "TimeoutError")) throw transient;
  throw error;
}

export async function catalogResponse(get, path, current) {
  if (!current()) throw new Error("Stale Library read");
  let response;
  try {
    response = await get(path);
  } catch (error) {
    rethrowTransport(error, current);
  }
  if (!current() || response.redirected) throw new Error("Stale or redirected Library read");
  if (!response.ok && retryableStatus.has(response.status)) throw transient;
  return response;
}

// Call only for accepted status responses. SyntaxError (invalid JSON),
// caller aborts and stale ownership are terminal, not transport recovery.
export async function catalogJson(response, current) {
  if (!current()) throw new Error("Stale Library read");
  try {
    return await response.json();
  } catch (error) {
    rethrowTransport(error, current);
  }
}

function backoff(signal) {
  return new Promise(resolve => {
    if (signal?.aborted) { resolve(); return; }
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, 250);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export async function retryLibraryRead(attempt, unavailable, current, signal) {
  for (let index = 0; index < 2 && current(); index++) {
    try {
      const result = await attempt();
      return current() ? result : unavailable();
    } catch (error) {
      if (error !== transient || index !== 0 || !current()) break;
      await backoff(signal);
    }
  }
  return unavailable();
}
