// What the review's panel and footer say (#138, #128). No page and no script rows here, so the
// wording can be tested on its own.
export const CHOICES = ["Accept Resolve", "Keep current script", "Defer"];
export const VERSION = 3;
// What happened to one update once an attempt has run (O09).
const VERIFIED = /^Verified in v(\d+)$/u;
const RESULTS = {
  "Skipped": ["–", "quiet", "Resolve keeps current. Difference stays outstanding."],
  "Attempted — not verified": ["△", "defer", "VERA applied this update to v# but could not verify the result. Retry resumes here."],
  "Not attempted": ["○", "quiet", "Not reached in this attempt. Retry applies it to the same v#."],
  "Blocked · not submitted": ["⊘", "blocked", "Resolve stays unchanged — blocked. Difference stays outstanding."],
};

// What a finished update adds when the script had changed again since the review opened (O03).
const LEFT_OUT = { built: "Built from the version you reviewed. 1 newer script change was not included.",
  rendered: "Rendered from the version you reviewed. 1 newer script change was not included." };

// What one change's panel says.
export function reviewStatus(direction, answer, text) {
  if (text.result) {
    const [glyph, tone, after] = VERIFIED.test(text.result) ? ["✓", "good"] : RESULTS[text.result] ?? [];
    if (!glyph) throw new Error("Unknown update result: " + text.result);
    if (text.leftOut && !Object.hasOwn(LEFT_OUT, text.leftOut)) throw new Error("Unknown update result: " + text.leftOut);
    return { glyph, tone, status: text.result, reason: text.result.startsWith("Blocked") ? text.blocked?.reason ?? "" : "", kind: "result",
      after: [...(after ? [after.replace("v#", "v" + ((text.version ?? VERSION) + 1))] : []), ...(text.leftOut ? [LEFT_OUT[text.leftOut]] : [])] };
  }
  if (text.blocked) return { glyph: "⊘", tone: "blocked", status: "Blocked", reason: text.blocked.reason, after: text.blocked.after ? [text.blocked.after] : [], kind: "blocked" };
  if (direction === "inbound") {
    const decided = (text.choices ?? CHOICES).includes(answer), kind = !decided ? "open" : answer === "Defer" ? "deferred" : "decided";
    return {
      glyph: { open: "○", deferred: "◐", decided: "✓" }[kind], tone: { open: "open", deferred: "defer", decided: "good" }[kind], reason: "", kind,
      status: { open: "Undecided", deferred: "No change this review. This difference remains unresolved.",
        decided: text.outcomes?.[answer] ?? (answer === "Accept Resolve" && text.accept ? text.accept : answer) }[kind],
      after: text.always ? [text.always] : [],
    };
  }
  return { glyph: answer ? "✓" : "–", tone: answer ? "good" : "quiet", status: answer ? "Selected" : "Skipped", reason: "", kind: answer ? "selected" : "skipped",
    after: answer ? [text.plan ?? `Planned for v${(text.version ?? VERSION) + 1} · verification required.`]
      : [...(text.skipped ? [text.skipped] : []), "Resolve keeps current. Difference stays outstanding."] };
}

// What the footer says for all the changes together.
export function reviewTotals(direction, states, { version = VERSION } = {}) {
  const count = kind => states.filter(state => state.kind === kind).length;
  const some = (number, words) => number ? number + " " + words : "";
  const list = parts => parts.filter(Boolean).join(" · ");
  if (direction === "inbound") {
    return { count: count("open") + " to decide", sub: list([some(count("deferred"), "deferred"), some(count("blocked"), "blocked")]),
      primary: "Reconcile script", ready: !count("open") && count("blocked") < states.length };
  }
  const results = states.filter(state => state.kind === "result").map(state => state.status);
  if (results.length) {
    const had = status => results.filter(result => result === status).length;
    const next = "v" + (version + 1);
    const verified = results.filter(result => VERIFIED.test(result)).length, missed = had("Attempted — not verified"), left = had("Not attempted");
    return missed || left
      ? { count: `${next} incomplete · ${missed} not verified · ${left} not attempted`, sub: `v${version} is still current · baseline not advanced`, primary: "Retry failed update", ready: true }
      : { count: `${next} verified · ${verified} ${verified === 1 ? "update" : "updates"}`, sub: `${next} is now current · baseline advanced to ${next}`, primary: `Timeline ${next} verified`, ready: false };
  }
  const selected = count("selected"), skipped = count("skipped"), blocked = count("blocked");
  return { count: selected && !skipped ? list([selected + " selected", some(blocked, "blocked")]) : `${selected} selected · ${skipped} skipped · ${blocked} blocked`,
    sub: `Creates v${version + 1} · v${version} is not changed`, primary: "Update timeline", ready: selected > 0 };
}
