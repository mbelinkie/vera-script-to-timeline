import { matchedYouTubeCommentsSession, validCard, validReservationId, preference } from "./youtube-comments-model.js";

const endpoint = "/api/session/youtube-comments";
// supported is the ephemeral capability from readProjectSession, never a local
// enrollment or the Authoring CSRF token. current belongs to the page generation.
export function createYouTubeCommentsClient({ actorId, supported, current, request = fetch, lifetime }) {
  function check(signal = lifetime) {
    signal.throwIfAborted();
    if (!current()) throw new DOMException("Account changed", "AbortError");
    if (supported !== true || typeof actorId !== "string" ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(actorId)) throw new Error("Comments account unavailable");
  }
  async function ask(suffix, method, body, decode) {
    check();
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(12_000)]);
    const common = { credentials: "same-origin", cache: "no-store", redirect: "error", signal };
    const response = await request("/api/session", { ...common, method: "GET" });
    check(signal);
    const identity = response.ok && !response.redirected ? await response.json() : null;
    check(signal);
    if (!matchedYouTubeCommentsSession(identity, actorId)) throw new Error("Comments account unavailable");
    const result = await request(endpoint + suffix, {
      ...common, method, headers: { "X-VERA-CSRF": identity.csrfToken,
        ...(body !== undefined && { "Content-Type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    check(signal);
    if (!result.ok || result.redirected) throw new Error("Comments request refused");
    const data = await result.json();
    check(signal);
    return decode(data);
  }
  function cardResult(value) {
    if (value?.card === null) return null;
    if (!validCard(value?.card)) throw new Error("Invalid comment receipt");
    return value.card;
  }
  return {
    read: () => ask("", "GET", undefined, preference),
    async set(enabled) {
      if (typeof enabled !== "boolean") throw new Error("Invalid preference");
      return ask("", "PATCH", { enabled }, value => {
        const saved = preference(value);
        if (saved !== enabled) throw new Error("Unconfirmed preference");
        return saved;
      });
    },
    claim: () => ask("/claim", "POST", {}, cardResult),
    async present(reservationId) {
      if (!validReservationId(reservationId)) throw new Error("Invalid reservation");
      // A claim is not presentation authority; never retry an uncertain POST.
      return ask("/present", "POST", { reservationId }, value => {
        const card = cardResult(value);
        if (card && card.reservationId !== reservationId) throw new Error("Reservation changed");
        return card;
      });
    },
    guidance: () => ask("/guidance", "POST", {}, value => {
      if (typeof value?.show !== "boolean") throw new Error("Invalid guidance receipt");
      return value.show;
    }),
  };
}
