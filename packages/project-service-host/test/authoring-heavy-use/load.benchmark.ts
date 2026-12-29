import { randomInt } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright";
import { it } from "vitest";
import { caret, prose } from "../next-live-studio.js";
import { moveRow, prepareTyping, readStatus, ready, rowMenu, useStash, visibleScript, watch } from "./actors.js";
import { heavyUseFixture, scriptOf } from "./fixture.js";
import { observe, sampleResources, within } from "./measure.js";
import { differences, people, ScriptModel, seeded, type Intent, type Person, type Script } from "./model.js";
import { HeavyUseReport, type Action } from "./report.js";

const mode = process.env.VERA_HEAVY_USE_MODE ?? "postgres";
const minutes = Number(process.env.VERA_HEAVY_USE_MINUTES ?? 60);
const seed = Number(process.env.VERA_HEAVY_USE_SEED || randomInt(2 ** 32));
if ((mode !== "memory" && mode !== "postgres") || !Number.isInteger(minutes) || minutes < 1 || minutes > 75 ||
    !Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) {
  throw new Error("Heavy use needs mode postgres or memory, 1–75 whole minutes, and a 32-bit unsigned seed");
}

const output = resolve(process.env.VERA_HEAVY_USE_OUTPUT ?? "../../out/authoring-heavy-use");
type Fixture = Awaited<ReturnType<typeof heavyUseFixture>>;
type Trial = { action: Action; intent?: Intent; began: number; reconnected?: true; opened?: boolean };
const initialWait = 4000;
const matches = (want: Script, got: Script) => {
  const equal = (a: Script["draft"], b: Script["draft"], order: boolean) => {
    const diff = differences(a, b, order);
    return !diff.order && !diff.extraRows.length && !diff.mismatches.length;
  };
  return equal(want.draft, got.draft, true) && equal(want.stash, got.stash, false);
};

class Run {
  readonly model: ScriptModel;
  readonly current: Partial<Record<Person, Action>> = {};
  readonly typed = new Map<string, Action>();
  readonly persisted = new Set<Person>();
  readonly sent = new Map<Person, number>();
  readonly disconnected = new Set<Person>();
  latestRevision = 0;
  readonly lastStatus: Partial<Record<Person, string>> = {};
  private readonly pick = seeded(seed);

  constructor(readonly host: Fixture, readonly pages: Record<Person, Page>, readonly report: HeavyUseReport) {
    this.model = new ScriptModel(host.initial);
  }

  private action(kind: string, actor: Person, row?: string) {
    const action = this.report.action(kind, actor, row);
    this.current[actor] = action;
    return action;
  }

  private async attempt(kind: string, actor: Person, row: string | undefined,
    run: (action: Action, dispatch: (intent: Intent) => void) => Promise<void>): Promise<Trial> {
    const action = this.action(kind, actor, row);
    let intent: Intent | undefined, modelRejected = false, began = action.ms;
    try {
      await run(action, input => {
        began = this.report.now();
        try { this.model.apply({ actor, action: action.id, ms: this.report.now(), intent: input }); }
        catch (error) { modelRejected = true; throw error; }
        intent = input;
        if (input.kind === "type") this.typed.set(input.text.trim(), action);
      });
    } catch (error) {
      if (modelRejected) throw new Error("The input model rejected a planned action", { cause: error });
      this.report.error("browser action", error, action);
      await this.pages[actor].keyboard.press("Escape").catch((problem: unknown) => this.report.error("Escape", problem, action));
    }
    return { action, began, ...(intent && { intent }) };
  }

  private audit(surface: string, actual: Script, recent: readonly Action[]) {
    const audits = [
      this.report.audit(surface + " Draft", this.model.draft, actual.draft, recent, true, this.typed),
      this.report.audit(surface + " Stash", this.model.stash, actual.stash, recent, false, this.typed),
    ];
    return audits.every(Boolean);
  }

  async check(trials: Trial[], timeout = initialWait) {
    const actions = trials.map(trial => trial.action);
    const affected = new Set(trials.flatMap(trial => trial.intent ? [trial.intent.row] : []));
    const order = trials.some(trial => trial.intent?.kind === "move");
    const scoped = (script: Script) => ({
      draft: script.draft.filter(row => order || affected.has(row.id)),
      stash: script.stash.filter(row => affected.has(row.id)),
    });
    const expected = scoped(this.model);
    const reads = [
      ...people.map(who => ({ surface: who, read: () => visibleScript(this.pages[who]) })),
      { surface: "database", read: async () => {
        const { document, revision } = await this.host.saved();
        this.latestRevision = revision;
        return scriptOf(document);
      } },
    ];
    const complete = await Promise.all(reads.map(async ({ surface, read }) => {
      try {
        const observed = await observe(read, value => matches(expected, scoped(value)), timeout);
        const { value, matched } = observed;
        this.audit(surface, value, actions);
        for (const { action, began, intent, reconnected } of trials) {
          if (!intent) continue;
          if (surface === "database") {
            this.report.timing("save", action, began, matched);
            if (intent.kind === "type" && value.draft.some(row => row.id === intent.row &&
                row.text.split(/\s+/u).includes(intent.text.trim()))) this.persisted.add(action.actor);
          } else if (surface !== action.actor) {
            this.report.timing(reconnected ? "reconnect" : action.kind, action, began, matched);
          }
        }
        return value;
      } catch (error) {
        this.report.error(surface + " observation", error, actions[0]);
        return undefined;
      }
    }));

    for (const who of people) {
      try {
        const message = await readStatus(this.pages[who]);
        if (message && this.lastStatus[who] !== message) this.report.error(who + " status", message, this.current[who]);
        this.lastStatus[who] = message;
      } catch (error) {
        this.report.error(who + " status", error, this.current[who]);
      }
    }
    return complete;
  }

  private async type(actor: Person, row: string, edge: "start" | "end", suffix = "", keyDelay = 0) {
    const trial = await this.attempt("typing", actor, row, async (action, dispatch) => {
      const page = this.pages[actor];
      await prepareTyping(page, row, edge);
      const word = "draftword" + action.id.toString(36) + suffix;
      const text = edge === "start" ? word + " " : " " + word;
      dispatch({ kind: "type", row, edge, text });
      if (keyDelay) await page.keyboard.type(text, { delay: keyDelay });
      else await page.keyboard.insertText(text);
      this.sent.set(actor, this.report.now());
    });
    return { ...trial, began: this.report.now() };
  }

  private async typeTogether(rows: string[], same: boolean) {
    await this.check(await Promise.all([
      this.type("owner", rows[0]!, "end", "", same ? 20 : 0),
      this.type("editor", rows[same ? 0 : 1]!, "start", "", same ? 22 : 0),
    ]));
  }

  private async offline(actor: Person, peer: Person, rows: string[]) {
    const page = this.pages[actor], row = rows[0]!;
    const before = await this.type(actor, row, "end", "");
    await this.check([before]);
    const disconnect = this.action("disconnect", actor, row);
    // Same test socket shim as the existing collaboration spec. Also make the
    // browser context genuinely offline so HTTP and the socket can't reconnect.
    try {
      this.disconnected.add(actor);
      await page.context().setOffline(true);
      await page.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
      const [offline, online] = await Promise.all([
        this.type(actor, row, "end", "offline", 25),
        this.type(peer, rows[1]!, "end"),
      ]);
      const local = await within(visibleScript(page), initialWait);
      const text = this.model.draft.filter(item => item.id === row);
      this.report.audit(actor + " offline local", text, local.draft.filter(item => item.id === row), [offline.action], false, this.typed);
      const reconnect = this.action("reconnect", actor, row);
      await page.context().setOffline(false);
      this.disconnected.delete(actor);
      await this.check([{ ...offline, began: reconnect.ms, reconnected: true }, online], 15_000);
    } catch (error) {
      this.report.error("offline exercise", error, disconnect);
    } finally {
      this.disconnected.delete(actor);
      await page.context().setOffline(false).catch((error: unknown) => this.report.error("restoring connectivity", error, disconnect));
    }
  }

  private async move(actor: Person, row: string, before: string) {
    await this.check([await this.attempt("moving", actor, row, async (_action, dispatch) => {
      await moveRow(this.pages[actor], row, before, () => dispatch({ kind: "move", row, before }));
    })]);
  }

  private async remove(actor: Person, row: string, stash: boolean) {
    const page = this.pages[actor];
    const before = this.model.draft[this.model.draft.findIndex(item => item.id === row) + 1]?.id ?? null;
    const kind = stash ? "stash" : "delete";
    const removed = await this.attempt(kind, actor, row, async (_action, dispatch) => {
      await rowMenu(page, row, kind, () => dispatch({ kind, row }));
    });
    await this.check([removed]);
    if (!removed.intent) return;
    if (stash) {
      await this.check([await this.attempt("restore", actor, row, async (_action, dispatch) => {
        await useStash(page, true);
        const button = page.locator(`[data-xrestore="${row}"]`);
        await button.waitFor();
        dispatch({ kind: "restore", row, before });
        await button.click();
      })]);
    } else {
      await this.check([await this.attempt("undo", actor, row, async (_action, dispatch) => {
        const undo = page.locator("[data-undo]");
        await undo.waitFor();
        dispatch({ kind: "undo", row });
        await undo.click();
      })]);
    }
  }

  private async placeClip(actor: Person) {
    const page = this.pages[actor], row = this.host.clipRow.id;
    const read = async () => (await this.host.saved()).document.activeDraft.blocks.some(block =>
      block.id === row && block.type === "visual_only" && block.payload.payloadId === this.host.clipRow.payload.payloadId);
    let placed = false;
    const place = await this.attempt("place clip", actor, row, async action => {
      await useStash(page, false);
      await page.locator(`[data-more="${row}"]`).click();
      await page.locator('[data-sact="place"]').click();
      await page.locator("[data-place] [data-gap]").filter({ hasText: /^At the start/u }).click();
      await page.locator("[data-placego]").click();
      placed = (await observe(read, Boolean, initialWait)).matched;
      this.report.timing("save", action, action.ms, placed);
      if (!placed) throw new Error("The synthetic clip did not appear in the saved Draft");
    });
    const trials = [place];
    if (placed) trials.push(await this.attempt("undo clip placement", actor, row, async action => {
      await page.locator("[data-undo]").click();
      const undone = (await observe(read, value => !value, initialWait)).matched;
      this.report.timing("undo", action, action.ms, undone);
      if (!undone) throw new Error("Undo did not remove the synthetic clip from the saved Draft");
    }));
    await this.check(trials);
  }

  private async comment(actor: Person, row: string) {
    const page = this.pages[actor];
    await this.check([await this.attempt("comment", actor, row, async action => {
      await caret(page, row, 0, 5);
      await prose(page, row).dispatchEvent("mouseup");
      await page.locator('[data-cmt-selbtn="comment"]').click();
      const body = "Check the harbor log for this scene. Note " + action.id;
      await page.locator("[data-cmt-composer]").fill(body);
      await page.locator("[data-cmt-post]").click();
      const posted = await observe(async () => (await this.host.readComments()).threads.some(thread =>
        thread.messages.some(message => message.body === body)), Boolean, initialWait);
      if (!posted.matched) throw new Error("The comment did not appear in the saved thread list");
      await page.locator("[data-cmt-close]").click();
    })]);
  }

  async reload(actor: Person) {
    let opened = false;
    const trial = await this.attempt("open", actor, undefined, async action => {
      try {
        await this.pages[actor].reload({ waitUntil: "commit" });
        await this.pages[actor].locator(ready).waitFor();
        opened = true;
      } finally {
        this.report.timing("open", action, action.ms, opened);
      }
    });
    return { ...trial, opened };
  }

  async cycle(deadline: number, first: boolean) {
    // Visit every action each cycle. The seed chooses the actor, rows and
    // order of the six secondary actions. Random choices never poll the app.
    const actor = people[this.pick(2)]!, peer = people.find(person => actor !== person)!;
    const rows = this.model.draft;
    const index = 2 + this.pick(rows.length - 6);
    const ids = rows.slice(index - 2, index + 4).map(row => row.id);
    await this.typeTogether(ids, false);
    if (this.report.now() < deadline) await this.typeTogether(ids.slice(2), true);
    const activities = [
      () => this.move(actor, ids[3]!, ids[2]!),
      () => this.remove(peer, ids[4]!, false),
      () => this.remove(actor, ids[5]!, true),
      () => this.placeClip(peer),
      () => this.comment(actor, ids[1]!),
      async () => { await this.check([await this.reload(peer)]); },
    ];
    if (first && this.report.now() < deadline) await this.offline(actor, peer, ids);
    while (activities.length && this.report.now() < deadline) {
      await activities.splice(this.pick(activities.length), 1)[0]!();
      if (!first && this.report.now() < deadline) await this.typeTogether(ids, false);
    }
    if (!first && this.report.now() < deadline) await this.offline(actor, peer, ids);
  }
}

it("measures two signed-in authors working on the same long script", async () => {
  const report = new HeavyUseReport(seed, minutes, mode);
  const load = { first: 0, last: 0 };
  console.info(`Authoring heavy use: seed=${seed}, mode=${mode}, minutes=${minutes}`);
  let host: Fixture | undefined, run: Run | undefined, timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> | undefined;
  let final: unknown;
  try {
    host = await heavyUseFixture(mode);
    const current: Partial<Record<Person, Action>> = {};
    const open = async (who: Person) => {
      const action = current[who] = report.action("open", who);
      const page = await host!.open(who, browser => {
        browser.setDefaultTimeout(15_000);
        watch(browser, who, report, () => run?.current[who] ?? current[who], () => run?.disconnected.has(who) ?? false);
      });
      report.timing("open", action, action.ms, true);
      return page;
    };
    const [owner, editor] = await Promise.all([open("owner"), open("editor")]);
    run = new Run(host, { owner, editor }, report);
    const resources = () => {
      inFlight ??= within(sampleResources(report.now(), host?.pgStats), initialWait).then(sample => { report.resources.push(sample); })
        .catch((error: unknown) => report.error("resource sampler", error)).finally(() => { inFlight = undefined; });
    };
    if ((await run.check([])).some(snapshot => !snapshot)) throw new Error("Could not observe the starting script on all three surfaces");
    const initialRevision = run.latestRevision;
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
    const before = await run.check([]);
    const reopened = await Promise.all(people.map(who => run!.reload(who)));
    const after = await run.check(reopened);
    const reloaded = people.map((_person, index) => reopened[index]?.opened ? after[index] : undefined);
    const agree = (a?: Script, b?: Script) => a && b ? matches(a, b) : null;
    const convergence = {
      peersAgree: agree(before[0], before[1]),
      reloadedPeersAgree: agree(reloaded[0], reloaded[1]),
      reloadedOwnerMatchesDatabase: agree(reloaded[0], after[2]),
      reloadedEditorMatchesDatabase: agree(reloaded[1], after[2]),
      databaseStableThroughReload: agree(before[2], after[2]),
    };
    report.convergence = convergence;
    final = { before, after, expected: { draft: run.model.draft, stash: run.model.stash } };
    if (people.some(who => (run!.sent.get(who) ?? -1) < Math.max(load.first, load.last - 600_000)) || run.latestRevision <= initialRevision) {
      throw new Error("No real two-person load: both actors must send text near the end of load and the database must record edits");
    }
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
          actorsWithSavedWords: [...run?.persisted ?? []], slow: report.slow() }, null, 2) + "\n"),
      ]);
    }
  }
}, (minutes + 4) * 60_000);
