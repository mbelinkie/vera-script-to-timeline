/* global fetch, FormData, Blob */
// DF-03 (#1111): enter the design's Library into Research through Research's own API,
// as the local UAT seed (seed-research.mjs) does: footage clips, quotes and stills.
//
// Research runs in development auth here; each person's bearer is the development form
// `<user UUID>|<subject>`, so every clip, quote and still is logged by its design author.
// Clips use fixed 11-character fixture YouTube ids (a logged clip needs an online video;
// see the answer on #692). The ids only name fixtures: nothing is fetched from YouTube.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { seedId } from "./seed-design-script.mjs";

/** The design's people, the signed-in editor and the two quote loggers (plan 8.1). */
export const PEOPLE = {
  alex: { name: "Alex Rivera", handle: "alexrivera" },
  mira: { name: "Mira Okafor", handle: "miraokafor" },
  jonah: { name: "Jonah Reyes", handle: "jonahreyes" },
  wren: { name: "Wren Alvarez", handle: "wrenalvarez" },
  dana: { name: "Dana Pell", handle: "danapell" },
  maya: { name: "Maya Chen", handle: "mayachen" },
  jun: { name: "Jun Park", handle: "junpark" },
};
const QUOTE_LOGGERS = { "Maya Chen": "maya", "Jun Park": "jun" };

export const researchBearer = (key) => `${seedId("person", key)}|vera-df03-seed-${key}`;

/** A fixed, valid-looking YouTube id for one design source file (11 characters). */
export function fixtureVideoId(sourceFile) {
  return createHash("sha256").update(`vera-df03-video:${sourceFile}`).digest("base64url").slice(0, 11);
}

const capitalized = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const ms = (seconds) => Math.round(seconds * 1000);

export class ResearchApi {
  constructor(url) {
    this.url = url.replace(/\/$/u, "");
  }

  async call(person, pathname, { method = "POST", body, form } = {}) {
    const headers = { Authorization: `Bearer ${researchBearer(person)}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${this.url}${pathname}`, {
      method, headers, body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`Research ${method} ${pathname} as ${person} → ${response.status}: ${text.slice(0, 600)}`);
    return text ? JSON.parse(text) : null;
  }
}

/** The design's logged-clip entries, in creation order, with the source file each was logged from. */
export function footageEntries(seed) {
  // DF-41 (#1152): posting order decides the app's newest-first list and its
  // first-logged label colours. This order (Mac measured) keeps the locked card
  // parts on the design's sub-pixel rows and "Tide change" first-logged. The
  // design logs an uncaptured clip last in its list; the app cannot, so the
  // oldest card's whole-card recipe in z41.json sorts oldest first instead.
  // Research still assigns real dates; locked pixels need a fresh Mac check.
  const keys = ["horizon", "harbor", "sensor", "blink", "fog", "ferry", "gulls", "k1", "ctk", "k2"];
  const byKey = new Map(seed.library.footage.map(clip => [clip.key, clip]));
  if (seed.library.footage.length !== keys.length || keys.some(key => !byKey.has(key))) {
    throw new Error("Library footage fixture keys changed; revisit DF-41 seed chronology");
  }
  const creationOrder = keys.map(key => byKey.get(key));
  return creationOrder.map((clip) => {
    const source = clip.library?.source ?? clip.source;
    const total = clip.library?.total ?? clip.total;
    const start = clip.library?.in ?? 0;
    const end = clip.library?.out ?? total;
    return { ...clip, sourceFile: source, total, start, end, videoId: fixtureVideoId(source) };
  });
}

function clipRequest(seed, entry) {
  const trackId = seedId("research-track", entry.sourceFile);
  const text = entry.tr;
  const topics = (seed.library.clipLabels[entry.key] ?? [])
    .map((key) => seed.library.labels.find((label) => label.key === key)?.name).filter(Boolean);
  return {
    idempotencyKey: `df03:${entry.key}`,
    video: {
      youtubeVideoId: entry.videoId,
      canonicalUrl: `https://www.youtube.com/watch?v=${entry.videoId}`,
      // r36 draws the wordless rows' clips under their own titles, with no renamed card (#2226). Each is its file's only clip.
      title: ["k1", "k2"].includes(entry.key) ? entry.title : entry.sourceFile,
      channel: "VERA design fixtures",
    },
    selection: {
      trackId, transcriptVersion: 1,
      firstSegmentId: seedId("research-segment", entry.key, "first"), lastSegmentId: seedId("research-segment", entry.key, "last"),
      // The design's clips have exact times, so none carries the approximate-times mark (#1984).
      firstTokenId: seedId("research-token", entry.key, "first"), lastTokenId: seedId("research-token", entry.key, "last"),
      transcriptStartMs: ms(entry.start), transcriptEndMs: ms(entry.end),
      exportStartMs: ms(entry.start), exportEndMs: ms(entry.end), text, timingPrecision: "word",
    },
    languageEvidence: {
      schemaVersion: 2,
      native: { role: "native", language: "en", text, trackId, trackVersion: 1, timingPrecision: "word" },
      english: { role: "english", language: "en", text, trackId, trackVersion: 1, sourceTrackId: trackId, timingPrecision: "word" },
    },
    notes: entry.title,
    tags: topics,
  };
}

/** Create the Research project, its members, and the Library: 10 clips, 4 quotes, 26 stills. */
export const QUOTE_VARIANTS = Object.freeze(["default", "quote-gazette", "library-unavailable"]);
export function quotePictureFixtures(seed) {
  const sources = new Map();
  for (const quote of seed.library.quotes) {
    if (!quote.img) continue;
    const file = quote.img === "q30art" ? "quotes/q30art.png" : "footage/" + quote.img + ".png";
    if (sources.has(quote.art) && sources.get(quote.art) !== file) throw Error("Conflicting quote picture fixtures");
    sources.set(quote.art, file);
  }
  return sources;
}

export async function seedResearch(api, seed, mediaDirectory, { standin, variant = "default" } = {}) {
  if (!QUOTE_VARIANTS.includes(variant) || (variant !== "default" && !standin)) throw Error("Invalid isolated quote seed variant");
  for (const [key, person] of Object.entries(PEOPLE)) {
    await api.call(key, "/api/session/register", { body: { displayName: person.name, handle: person.handle } });
  }
  const project = await api.call("alex", "/api/projects", { body: { name: `${seed.script.title} research`, description: "DF-03 design seed (#1111)" } });
  const base = `/api/projects/${project.id}`;
  for (const key of Object.keys(PEOPLE).filter((person) => person !== "alex")) {
    await api.call("alex", `${base}/members`, { body: { userId: seedId("person", key), role: "editor" } });
  }

  const clips = {};
  for (const entry of footageEntries(seed)) {
    const created = await api.call(entry.logger, `${base}/clips`, { body: clipRequest(seed, entry) });
    clips[entry.key] = { id: created.id, version: created.version ?? 1, videoId: entry.videoId, sourceFile: entry.sourceFile };
  }

  const sources = {};
  const quotes = {};
  for (const quote of seed.library.quotes) {
    const person = QUOTE_LOGGERS[quote.by] ?? "alex";
    if (!sources[quote.art]) {
      const source = quote.cite === "article"
        ? { kind: "web_page", bibliography: {
          title: { value: quote.title, state: "confirmed" }, publication: { value: quote.src, state: "confirmed" },
          date: { value: quote.date, state: "confirmed" } }, details: {} }
        : { kind: "offline", bibliography: {
          title: { value: quote.title || quote.src, state: "confirmed" },
          ...(quote.author ? { authors: { value: [quote.author], state: "confirmed" } } : {}),
          ...(quote.publisher ? { publisher: { value: quote.publisher, state: "confirmed" } } : {}),
          ...(quote.year || quote.date ? { date: { value: quote.year || quote.date, state: "confirmed" } } : {}) },
        details: { subtype: quote.cite === "book" ? "book" : "interview" } };
      sources[quote.art] = await api.call(person, `${base}/sources`, { body: { ...source, idempotencyKey: `df03:${quote.art}` } });
    }
    const content = { text: quote.text, ...(quote.who ? { speaker: quote.who } : {}),
      ...(quote.role ? { speakerTitle: quote.role } : {}), ...(quote.loc ? { location: quote.loc } : {}),
      // r36 q30CiteParts puts the interview type and date after the empty italic span.
      ...(quote.cite === "interview" && quote.author && quote.date
        ? { citationOverride: quote.author + ". Personal interview. " + quote.date + "." } : {}) };
    const item = await api.call(person, `${base}/items`, { body: {
      kind: "quote", sourceId: sources[quote.art].id, idempotencyKey: `df03:${quote.id}`, content } });
    quotes[quote.id] = { id: item.id, version: item.version, sourceId: sources[quote.art].id };
  }

  // Extracted images are fixtures only; never attach them to external Research.
  // Keep the same catalog items and source identities.
  if (standin) for (const [key, file] of quotePictureFixtures(seed)) {
    standin.keepQuotePicture(project.id, sources[key].id,
      await readFile(path.join(mediaDirectory, file)), variant === "library-unavailable");
  }

  const stills = {};
  for (const still of seed.stills) {
    const file = path.join(mediaDirectory, "stills", `tile-${String(still.tile).padStart(2, "0")}.png`);
    const form = new FormData();
    form.set("metadata", JSON.stringify({ title: capitalized(still.name), idempotencyKey: `df03:still:${still.tile}:${still.name}` }));
    form.set("image", new Blob([await readFile(file)], { type: "image/png" }), path.basename(file));
    const item = await api.call("alex", `${base}/stills/from-file`, { form });
    stills[capitalized(still.name)] = { id: item.id, version: item.version, tile: still.tile };
  }
  // The Stash clips are not in the 10-clip Library: the media list keeps them in "the sample
  // Stash library". They are logged in a project of their own, so the Library still shows 10.
  const stash = await api.call("alex", "/api/projects", { body: { name: `${seed.script.title} stash footage`, description: "DF-03 design seed (#1111)" } });
  const stashClips = {};
  for (const clip of seed.stash.clips) {
    const entry = { key: `stash-${clip.key}`, title: clip.title, tr: clip.ex, sourceFile: clip.src,
      total: clip.total, start: clip.a, end: clip.b, videoId: fixtureVideoId(clip.src) };
    const created = await api.call("alex", `/api/projects/${stash.id}/clips`, { body: clipRequest(seed, entry) });
    stashClips[clip.key] = { id: created.id, version: created.version ?? 1, videoId: entry.videoId, sourceFile: clip.src };
  }
  return { projectId: project.id, clips, quotes, stills, stashProjectId: stash.id, stashClips };
}
