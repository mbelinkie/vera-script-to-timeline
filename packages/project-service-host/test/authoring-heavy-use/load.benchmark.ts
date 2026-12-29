import { randomInt } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright";
import { isDeepStrictEqual } from "node:util";
import { it } from "vitest";
import { deleteUndo, moveRows, prepareTyping, readStatus, ready, rendered, rowMenu, stashAddress, undoHead, visibleScript, watch, type Acks, type Render } from "./actors.js";
import { heavyUseFixture } from "./fixture.js";
import { authoredScript, matches, sameSnapshot, scriptOf } from "./projection.js";
import { missingAuthors, observe, recordEdit, recordSavedWords, sampleResources, settleReload, within } from "./measure.js";
import { people, ScriptModel, seeded, type Intent, type Person, type Script } from "./model.js";
import { HeavyUseReport, requiredScenarios, type Action } from "./report.js";
import { Openings } from "./opening.js";

const mode = process.env.VERA_HEAVY_USE_MODE ?? "postgres";
const minutes = Number(process.env.VERA_HEAVY_USE_MINUTES ?? 60);
const seed = Number(process.env.VERA_HEAVY_USE_SEED || randomInt(2 ** 32));
if ((mode !== "memory" && mode !== "postgres") || !Number.isInteger(minutes) || minutes < 1 || minutes > 75 ||
    !Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) {
  throw new Error("Heavy use needs mode postgres or memory, 1–75 whole minutes, and a 32-bit unsigned seed");
}

const output = resolve(process.env.VERA_HEAVY_USE_OUTPUT ?? "../../out/authoring-heavy-use");
type Fixture = Awaited<ReturnType<typeof heavyUseFixture>>;
type Trial = { action: Action; measured?: Promise<void>; opened?: boolean };
type Dispatch = (intents?: Intent[], render?: Render) => void;
const initialWait = 4000;
const editWait = 12_000;

class Run {
  readonly model: ScriptModel;
  readonly current: Partial<Record<Person, Action>> = {};
  readonly typed = new Map<string, Action>();
  private readonly seen = new Set<number>();
  readonly disconnected = new Set<Person>();
  readonly lastStatus: Partial<Record<Person, string>> = {};
  private readonly pick = seeded(seed);

  constructor(readonly host: Fixture, readonly pages: Record<Person, Page>, readonly report: HeavyUseReport,
    readonly acks: Record<Person, Acks>, private readonly openings: Openings) {
    this.model = new ScriptModel(host.initial);
  }

  private action(kind: string, actor: Person, row?: string) {
    const action = this.report.action(kind, actor, row);
    this.current[actor] = action;
    return action;
  }

  private apply(action: Action) {
    for (const intent of action.intents ?? []) {
      this.model.apply({ actor: action.actor, action: action.id, ms: action.dispatched!, intent });
      if (intent.kind === "type") this.typed.set(intent.text.trim(), action);
    }
  }

  private async attempt(kind: string, actor: Person, row: string | undefined,
    run: (action: Action, dispatch: Dispatch) => Promise<void>,
    { deferred = false, timeout = initialWait, reverses }: { deferred?: boolean; timeout?: number; reverses?: Action } = {}): Promise<Trial> {
    const action = this.action(kind, actor, row);
    let measured: Promise<void> | undefined, modelRejected = false;
    try {
      await run(action, (intents = [], view) => {
        action.dispatched = this.report.now();
        action.intents = intents;
        if (!deferred) {
          try { this.apply(action); }
          catch (error) { modelRejected = true; throw error; }
        }
        if (view) {
          const render = (who: Person) => rendered(this.pages[who], view, timeout).then(epoch => this.report.fromBrowserTime(epoch))
            .catch((error: unknown) => {
              if (!(error instanceof Error) || error.name !== "TimeoutError") this.report.error(who + " render", error, action);
              return undefined;
            });
          const reversal = (stage: string, who: Person) => {
            if (!reverses || this.report.timings.some(sample =>
              sample.action === reverses && sample.kind === reverses.kind + " / " + stage && sample.outcome === "observed")) return render(who);
            this.report.error(who + " " + stage, `Undo render could not be measured because action #${reverses.id} was unseen`, action);
            return undefined;
          };
          measured = recordEdit(this.report, action, timeout, {
            author: reversal("author render", actor), peer: reversal("peer render", actor === "owner" ? "editor" : "owner"),
          }, () => this.acks[actor].get(action.id)?.at);
        }
      });
    } catch (error) {
      if (modelRejected) throw new Error("The input model rejected a planned action", { cause: error });
      this.report.error("browser action", error, action);
      await this.pages[actor].keyboard.press("Escape").catch((problem: unknown) => this.report.error("Escape", problem, action));
    }
    return { action, ...(measured && { measured }) };
  }

  private audit(surface: string, actual: Script, recent: readonly Action[]) {
    const audits = [
      this.report.audit(surface + " Draft", this.model.draft, actual.draft, recent, true, this.typed),
      this.report.audit(surface + " Stash", this.model.stash, actual.stash, recent, false, this.typed),
    ];
    return audits.every(Boolean);
  }

  async check(trials: Trial[], timeout = initialWait, full = false) {
    const actions = trials.map(trial => trial.action);
    const intents = actions.flatMap(action => action.intents ?? []);
    const affected = new Set(intents.map(intent => intent.row));
    const order = intents.some(intent => intent.kind === "move");
    const scoped = (script: Script) => full || !affected.size ? script : ({
      draft: script.draft.filter(row => order || affected.has(row.id)),
      stash: script.stash.filter(row => affected.has(row.id)),
    });
    const expected = scoped(this.model);

    const database = async () => {
      const { document } = await this.host.saved();
      recordSavedWords(this.report, document, this.typed, this.seen);
      return { script: scriptOf(document), document: full ? authoredScript(document) : undefined };
    };
    const inspect = async (surface: string, read: typeof database,
      baseline?: Awaited<ReturnType<typeof database>>) => {
      try {
        const { value } = await (baseline ? settleReload(read, baseline, timeout) :
          observe(read, value => matches(expected, scoped(value.script)), timeout));
        this.audit(surface, value.script, actions);
        if (baseline && !isDeepStrictEqual(baseline.document, value.document)) {
          this.report.structure(surface, "Authored document differs from the saved script after settling.", actions.find(action => action.actor === surface));
        }
        return value;
      } catch (error) {
        this.report.error(surface + " observation", error, actions[0]);
        return undefined;
      }
    };
    const saved = inspect("database", database);
    const browser = async (who: Person) => {
      const value = await inspect(who, () => visibleScript(this.pages[who], full), full ? await saved : undefined);
      try {
        const message = await readStatus(this.pages[who]);
        if (message && this.lastStatus[who] !== message) this.report.error(who + " status", message, this.current[who]);
        this.lastStatus[who] = message;
      } catch (error) {
        this.report.error(who + " status", error, this.current[who]);
      }
      return value;
    };
    const [owner, editor, stored] = await Promise.all([browser("owner"), browser("editor"), saved,
      ...trials.map(trial => trial.measured)]);
    return [owner, editor, stored] as const;
  }

  private async type(actor: Person, row: string, edge: "start" | "end", offline = false) {
    return await this.attempt(offline ? "offline typing" : "typing", actor, row, async (action, dispatch) => {
      const page = this.pages[actor];
      await prepareTyping(page, row, edge);
      const word = "draftword" + action.id.toString(36);
      const text = edge === "start" ? word + " " : " " + word;
      dispatch([{ kind: "type", row, edge, text }], { word: { row, text: word } });
      await page.keyboard.insertText(text);
    }, { timeout: offline ? 20_000 : editWait });
  }

  private async typeTogether(rows: string[], same: boolean) {
    await this.check(await Promise.all([
      this.type("owner", rows[0]!, "end"),
      this.type("editor", rows[same ? 0 : 1]!, "start"),
    ]));
  }

  private async offline(actor: Person, peer: Person, rows: string[]) {
    const page = this.pages[actor], row = rows[0]!;
    await this.check([await this.type(actor, row, "end")]);
    const disconnect = this.action("disconnect", actor, row);
    // Cut the active socket and block new requests between the two inputs.
    try {
      this.disconnected.add(actor);
      disconnect.dispatched = this.report.now();
      await page.context().setOffline(true);
      await page.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
      const [offline, online] = await Promise.all([
        this.type(actor, row, "end", true),
        this.type(peer, rows[1]!, "end"),
      ]);
      const { script: local } = await within(visibleScript(page), initialWait);
      const text = this.model.draft.filter(item => item.id === row);
      this.report.audit(actor + " offline local", text, local.draft.filter(item => item.id === row), [offline.action], false, this.typed);
      // Keep the typing action active so a replayed update retains its action ID.
      const reconnect = this.report.action("reconnect", actor, row);
      reconnect.dispatched = reconnect.ms;
      await page.context().setOffline(false);
      this.disconnected.delete(actor);
      const snapshots = await this.check([offline, online], 15_000);
      const word = offline.action.intents?.find(intent => intent.kind === "type")?.text.trim();
      const ackedAt = this.acks[actor].get(offline.action.id)?.at;
      const peerSawWord = snapshots[peer === "owner" ? 0 : 1]?.script.draft.some(item =>
        item.id === row && item.text.split(/\s+/u).includes(word ?? ""));
      if (word) this.report.timing("reconnect save", reconnect, reconnect.ms, ackedAt !== undefined, ackedAt);
      if (word && !peerSawWord) this.report.error("reconnect", "The other author did not display the offline word", reconnect);
    } catch (error) {
      this.report.error("offline exercise", error, disconnect);
    } finally {
      this.disconnected.delete(actor);
      await page.context().setOffline(false).catch((error: unknown) => this.report.error("restoring connectivity", error, disconnect));
    }
  }

  private async move(actor: Person, rows: string[]) {
    const moves = [0, 2, 4].map(i => ({ row: rows[i + 1]!, before: rows[i]! }));
    await this.check([await this.attempt("moving", actor, moves[0]!.row, async (_action, dispatch) => {
      await moveRows(this.pages[actor], moves, () => dispatch(
        moves.map(move => ({ kind: "move", ...move })), { positions: moves }), url => this.reopen(actor, url));
    }, { timeout: editWait })], editWait);
  }

  private async remove(actor: Person, row: string, stash: boolean) {
    const page = this.pages[actor];
    const before = this.model.draft[this.model.draft.findIndex(item => item.id === row) + 1]?.id ?? null;
    const kind = stash ? "stash" : "delete";
    let previousUndo: Awaited<ReturnType<typeof undoHead>> | undefined;
    const removed = await this.attempt(kind, actor, row, async (_action, dispatch) => {
      if (!stash) previousUndo = await undoHead(page);
      await rowMenu(page, row, kind, () => dispatch([{ kind, row }], { absent: row }));
    }, { deferred: true, timeout: editWait });
    if (!removed.action.intents?.length) return;
    const saved = await observe(async () => scriptOf((await this.host.saved()).document), snapshot =>
      !snapshot.draft.some(item => item.id === row) && snapshot.stash.some(item => item.id === row) === stash, editWait)
      .catch((error: unknown) => { this.report.error("row observation", error, removed.action); return undefined; });
    await removed.measured;
    if (!saved?.matched) {
      this.report.error("row action", `The ${kind} was refused or did not settle for row ${row}`, removed.action);
      return;
    }
    this.apply(removed.action);
    if (stash) {
      await this.check([removed]);
      await this.check([await this.attempt("restore", actor, row, async (_action, dispatch) => {
        await this.useStash(actor, true);
        const button = page.locator(`[data-xrestore="${row}"]`);
        await button.click({ trial: true });
        dispatch([{ kind: "restore", row, before }]);
        await button.click();
      })]);
    } else {
      const undone = await this.attempt("undo", actor, row, async (_action, dispatch) => {
        const local = await observe(() => visibleScript(page), snapshot => !snapshot.script.draft.some(item => item.id === row), initialWait);
        if (!previousUndo || !await deleteUndo(page, local.matched, previousUndo,
          () => dispatch([{ kind: "undo", row }], { positions: [{ row, before }] }))) {
          this.report.error("Undo", "The verified delete was not the latest Undo entry", removed.action);
        }
      }, { timeout: editWait, reverses: removed.action });
      await this.check([undone], editWait);
    }
  }

  private async placeClip(actor: Person) {
    const page = this.pages[actor], row = this.host.clipRow.id;
    const read = async () => (await this.host.saved()).document.activeDraft.blocks.some(block =>
      block.id === row && block.type === "visual_only" && block.payload.payloadId === this.host.clipRow.payload.payloadId);
    let placed = false, previousUndo: string | null = null;
    const undo = page.locator("[data-undo]");
    const place = await this.attempt("place clip", actor, row, async (_action, dispatch) => {
      await this.useStash(actor, false);
      previousUndo = await undo.getAttribute("title");
      await page.locator(`[data-more="${row}"]`).click();
      await page.locator('[data-sact="place"]').click();
      await page.locator("[data-place] [data-gap]").filter({ hasText: /^At the start/u }).click();
      const confirm = page.locator("[data-placego]");
      await confirm.click({ trial: true });
      const before = this.model.draft[0]?.id ?? null;
      dispatch([{ kind: "restore", row, before }], { present: row });
      await confirm.dispatchEvent("click");
      placed = (await observe(read, Boolean, editWait)).matched;
      if (!placed) throw new Error("The synthetic clip did not appear in the saved Draft");
    }, { deferred: true, timeout: editWait });
    await place.measured;
    const trials = [place];
    if (placed) trials.push(await this.attempt("undo clip placement", actor, row, async (_action, dispatch) => {
      const title = await undo.getAttribute("title");
      if (!title?.startsWith("Undo Place ") || title === previousUndo) throw new Error("Clip placement is not the current Undo");
      const target = page.locator("[data-undo]").and(page.getByRole("button", { name: title, exact: true }));
      await target.click({ trial: true });
      dispatch([{ kind: "undo", row }], { absent: row });
      await target.dispatchEvent("click");
      if (!(await observe(read, value => !value, editWait)).matched) throw new Error("Undo did not remove the synthetic clip from the saved Draft");
    }, { deferred: true, timeout: editWait, reverses: place.action }));
    await this.check(trials);
  }

  private async comment(actor: Person, row: string) {
    const page = this.pages[actor];
    await this.check([await this.attempt("comment", actor, row, async (action, dispatch) => {
      await page.locator(`[data-cmt-addrow="${row}"]`).dispatchEvent("click");
      const body = "Check the harbor log for this scene. Note " + action.id;
      await page.locator("[data-cmt-composer]").fill(body);
      dispatch();
      await page.locator("[data-cmt-post]").dispatchEvent("click");
      const posted = await observe(async () => (await this.host.readComments()).threads.some(thread =>
        thread.messages.some(message => message.body === body)), Boolean, initialWait);
      if (!posted.matched) throw new Error("The comment did not appear in the saved thread list");
      await page.locator("[data-cmt-close]").dispatchEvent("click");
    })]);
  }

  private async reopen(actor: Person, url: string,
    navigate = () => this.pages[actor].goto(url, { waitUntil: "commit" })): Promise<Trial> {
    const parent = this.current[actor];
    const attempt = async () => {
      const action = this.action("open", actor);
      const opened = await this.openings.attempt(action, url, async () => {
        await navigate();
        await this.pages[actor].locator(ready).waitFor();
      });
      return { action, opened };
    };
    try {
      const first = await attempt();
      return first.opened ? first : await attempt();
    } finally {
      if (parent) this.current[actor] = parent;
      else delete this.current[actor];
    }
  }

  private async useStash(actor: Person, script: boolean) {
    const page = this.pages[actor], from = page.url(), target = stashAddress(page, script);
    if (from === target && await within(page.locator(ready).isVisible(), initialWait).catch(() => false)) return;
    if ((await this.reopen(actor, target)).opened) return;
    if (from !== target) await this.reopen(actor, from);
    throw new Error("Could not open the requested Stash view");
  }

  async reload(actor: Person) {
    const page = this.pages[actor];
    return this.reopen(actor, page.url(), () => page.reload({ waitUntil: "commit" }));
  }

  async cycle(deadline: number, first: boolean) {
    const actor = people[this.pick(2)]!, peer = people.find(person => actor !== person)!;
    const rows = this.model.draft;
    const index = 2 + this.pick(rows.length - 14);
    const ids = rows.slice(index, index + 12).map(row => row.id);
    const activities: Record<typeof requiredScenarios[number], () => Promise<void>> = {
      "different rows": () => this.typeTogether(ids, false),
      "same row": () => this.typeTogether(ids.slice(2), true),
      Sorting: () => this.move(actor, ids.slice(4, 10)),
      "delete and Undo": () => this.remove(peer, ids[10]!, false),
      "clip placement": () => this.placeClip("editor"),
      comments: () => this.comment(actor, ids[1]!),
      "Stash and restore": () => this.remove("owner", ids[11]!, true),
      reload: async () => { await this.check([await this.reload(peer)], initialWait, true); },
      "offline and reconnect": () => this.offline(actor, peer, ids),
    };
    const pending = [...requiredScenarios];
    // Finish the first circuit so a short smoke still reaches every scenario.
    while (pending.length && (first || this.report.now() < deadline)) {
      const scenario = pending.splice(first ? 0 : this.pick(pending.length), 1)[0]!;
      if (!this.report.scenarios.includes(scenario)) this.report.scenarios.push(scenario);
      await activities[scenario]();
      if (!first && this.report.now() < deadline) await this.typeTogether(ids, false);
    }
  }
}

it("measures two signed-in authors working on the same long script", async () => {
  const report = new HeavyUseReport(seed, minutes, mode);
  const openings = new Openings(report, output);
  const load = { first: 0, last: 0 };
  console.info(`Authoring heavy use: seed=${seed}, mode=${mode}, minutes=${minutes}`);
  let host: Fixture | undefined, run: Run | undefined, timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> | undefined;
  let final: unknown;
  try {
    host = await heavyUseFixture(mode);
    const current: Partial<Record<Person, Action>> = {};
    const acks: Record<Person, Acks> = { owner: new Map(), editor: new Map() };
    const open = async (who: Person, query: string) => {
      const action = current[who] = report.action("open", who);
      let prepared = false;
      const opened = await openings.attempt(action, query, async () => {
        await host!.open(who, query, async page => {
          page.setDefaultTimeout(15_000);
          const requests = await watch(page, who, report, () => run?.current[who] ?? current[who], () => run?.disconnected.has(who) ?? false, acks[who]);
          await openings.watch(who, page, requests);
          prepared = true;
        });
      });
      if (!prepared) throw new Error("Could not prepare the browser for " + who);
      return opened;
    };
    const scriptView = "&panel=stash&stash-view=script";
    const openingViews = { owner: scriptView, editor: "&panel=stash" };
    const opened = await Promise.all(people.map(who => open(who, openingViews[who])));
    for (const [index, who] of people.entries()) {
      if (opened[index]) continue;
      // Retry after the other author has finished opening. If Notes still
      // blocks opening the script, try the From the script view on its own.
      for (const query of new Set([openingViews[who], scriptView])) {
        await within(openings.pages[who]!.page.context().close(), editWait);
        delete openings.pages[who];
        opened[index] = await open(who, query);
        if (opened[index]) break;
      }
    }
    if (opened.some(value => !value)) throw new Error("The authors could not start work after opening retries");
    run = new Run(host, { owner: openings.pages.owner!.page, editor: openings.pages.editor!.page }, report, acks, openings);
    const resources = () => {
      inFlight ??= within(sampleResources(report.now(), host!.liveStateLength, host?.pgStats), initialWait).then(sample => { report.resources.push(sample); })
        .catch((error: unknown) => report.error("resource sampler", error)).finally(() => { inFlight = undefined; });
    };
    if ((await run.check([])).some(snapshot => !snapshot)) throw new Error("Could not observe the starting script on all three surfaces");
    load.first = report.now();
    timer = setInterval(resources, 5000);
    resources();
    const deadline = load.first + minutes * 60_000;
    await run.cycle(deadline, true);
    while (report.now() < deadline) {
      await delay(200);
      if (report.now() < deadline) await run.cycle(deadline, false);
    }
    load.last = report.now();
    resources();
    const before = await run.check([], initialWait, true);
    const reopened = await Promise.all(people.map(who => run!.reload(who)));
    const after = await run.check(reopened, initialWait, true);
    const reloaded = people.map((_person, index) => reopened[index]?.opened ? after[index] : undefined);
    const agree = (a: typeof before[number], b: typeof before[number]) => a?.document && b?.document ?
      sameSnapshot(a, b) : null;
    const convergence = {
      peersAgree: agree(before[0], before[1]),
      reloadedPeersAgree: agree(reloaded[0], reloaded[1]),
      reloadedOwnerMatchesDatabase: agree(reloaded[0], after[2]),
      reloadedEditorMatchesDatabase: agree(reloaded[1], after[2]),
      databaseStableThroughReload: agree(before[2], after[2]),
    };
    report.convergence = convergence;
    if (convergence.databaseStableThroughReload === false) report.structure("database", "The authored script changed across the final reload.");
    final = { before, after, expected: { draft: run.model.draft, stash: run.model.stash } };
    const missing = missingAuthors(report, Math.max(load.first, load.last - 600_000));
    if (missing.length) throw new Error("No recent database-confirmed word from " + missing.join(" or "));
  } catch (error) {
    report.error("harness", error);
    throw error;
  } finally {
    if (timer) clearInterval(timer);
    await inFlight;
    try {
      await host?.stop();
    } finally {
      if (!load.last) load.last = report.now();
      await mkdir(output, { recursive: true });
      await Promise.all([
        writeFile(resolve(output, "summary.md"), report.summary(load)),
        writeFile(resolve(output, "results.json"), JSON.stringify({ ...report, load, final, changes: run?.model.changes,
          slow: report.slow() }, null, 2) + "\n"),
      ]);
    }
  }
}, (minutes + 4) * 60_000);
