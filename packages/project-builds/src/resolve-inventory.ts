import { transitionMenuAvailabilityV2, transitionMenuDescriptorV2 } from "@vera/contracts/transition-menu-v2";
import { ProjectAuthError, type ProjectAuthorizationService, type SqlClient } from "@vera/project-authorization";
import type { RenderPresetInventory } from "@vera/project-documents";

import { isCurrentAgentPairing, type AgentPairingRow, type AgentCredentialInput,
  type ProjectAgentAuthenticationService } from "./agent-auth.js";
import { type BuildClock, tokenDigest, validProjectUuid } from "./pairing.js";

type UserPrincipal = Parameters<ProjectAuthorizationService["authorizeRequest"]>[1];

export const RESOLVE_INVENTORY_REPORT_VERSION = "vera-resolve-inventory/v1";
/** The loopback host refuses larger bodies before this handler sees them. */
export const MAX_RESOLVE_INVENTORY_BYTES = 512 * 1024;
const MAX_ITEMS = 2_000;
const MAX_CLOCK_LEAD_MS = 5 * 60 * 1000;

export const RESOLVE_ITEM_KINDS = [
  "builtin_transition", "fusion_transition", "title_template", "render_preset",
] as const;
export type ResolveItemKind = typeof RESOLVE_ITEM_KINDS[number];
export const RESOLVE_CHECK_OUTCOMES = [
  "checked", "not_running", "not_found", "no_connection", "busy",
] as const;
export type ResolveCheckOutcome = typeof RESOLVE_CHECK_OUTCOMES[number];
/** Only a complete reading can show that something is gone. */
export type ResolveListStatus = "complete" | "partial" | "unavailable";

const ID_SHAPES: Readonly<Record<ResolveItemKind, RegExp>> = {
  // The first two saved ids predate this list; their shape must not change.
  builtin_transition: /^resolve\/native\/simple\/[a-z0-9]+(?:-[a-z0-9]+)*$/u,
  fusion_transition: /^resolve\/fusion\/transition\/[a-z0-9]+(?:-[a-z0-9]+)*$/u,
  title_template: /^resolve\/fusion\/title\/[a-z0-9]+(?:-[a-z0-9]+)*$/u,
  render_preset: /^resolve\/render-preset\/[a-z0-9]+(?:-[a-z0-9]+)*$/u,
};
const CODE = /^[a-z][a-z0-9_]{0,79}$/u;
const DIGEST = /^sha256:[a-f0-9]{64}$/u;
const VERSION = /^\d{1,6}(?:\.\d{1,6}){3}$/u;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;

export class ResolveInventoryError extends Error {
  override readonly name = "ResolveInventoryError";
  constructor(
    readonly code: "invalid_resolve_inventory" | "resolve_check_out_of_order" | "resolve_check_conflict",
    readonly status: 400 | 409,
  ) { super(code); }
}

interface ItemTest {
  readonly outcome: "passed" | "failed";
  readonly reason: string | null;
  readonly testedAt: string;
  readonly resolveVersion: string;
  readonly fingerprint: string | null;
}
interface Unsupported { readonly code: string; readonly missing: readonly string[] }
interface ReportedItem {
  readonly id: string; readonly kind: ResolveItemKind; readonly name: string;
  readonly fingerprint: string | null; readonly unsupported: Unsupported | null; readonly test: ItemTest | null;
}
interface ReportedList { readonly status: ResolveListStatus; readonly reason: string | null }
interface Report {
  readonly checkId: string; readonly checkedAt: string; readonly outcome: ResolveCheckOutcome;
  readonly found: null | {
    readonly edition: "studio" | "free"; readonly version: string;
    readonly lists: Readonly<Record<ResolveItemKind, ReportedList>>; readonly items: readonly ReportedItem[];
  };
}

function invalid(): never { throw new ResolveInventoryError("invalid_resolve_inventory", 400); }
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid();
  const found = value as Record<string, unknown>;
  if (Object.keys(found).length !== keys.length || keys.some((key) => !Object.hasOwn(found, key))) return invalid();
  return found;
}
function matching(value: unknown, shape: RegExp): string {
  return typeof value === "string" && shape.test(value) ? value : invalid();
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  return allowed.find((entry) => entry === value) ?? invalid();
}
function time(value: unknown): string {
  const parsed = new Date(matching(value, TIME));
  // Reject impossible dates that JavaScript would silently roll over.
  if (!Number.isFinite(parsed.getTime()) ||
      parsed.toISOString().slice(0, 19) !== (value as string).slice(0, 19)) return invalid();
  return parsed.toISOString();
}
function name(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 200 ||
      value.trim() !== value || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value)) return invalid();
  return value;
}

function parseTest(value: unknown): ItemTest | null {
  if (value === null) return null;
  const test = fields(value, ["outcome", "reason", "testedAt", "resolveVersion", "fingerprint"]);
  const outcome = oneOf(test.outcome, ["passed", "failed"]);
  if ((outcome === "passed") !== (test.reason === null)) return invalid();
  return { outcome, reason: test.reason === null ? null : matching(test.reason, CODE), testedAt: time(test.testedAt),
    resolveVersion: matching(test.resolveVersion, VERSION),
    fingerprint: test.fingerprint === null ? null : matching(test.fingerprint, DIGEST) };
}

function parseUnsupported(value: unknown): Unsupported | null {
  if (value === null) return null;
  const found = fields(value, ["code", "missing"]);
  if (!Array.isArray(found.missing) || found.missing.length > 20) return invalid();
  return { code: matching(found.code, CODE), missing: found.missing.map((entry) => matching(entry, FIELD)) };
}

/** Strict: a report the server doesn't fully understand changes nothing. */
export function parseResolveInventoryReport(value: unknown): Report {
  const report = fields(value, ["schemaVersion", "checkId", "checkedAt", "outcome", "resolve", "lists", "items"]);
  if (report.schemaVersion !== RESOLVE_INVENTORY_REPORT_VERSION || !validProjectUuid(report.checkId)) return invalid();
  const outcome = oneOf(report.outcome, RESOLVE_CHECK_OUTCOMES);
  const base = { checkId: report.checkId.toLowerCase(), checkedAt: time(report.checkedAt), outcome };
  if (outcome !== "checked") {
    // A check that never reached Resolve must not carry a list of any kind.
    if (report.resolve !== null || report.lists !== null || report.items !== null) return invalid();
    return { ...base, found: null };
  }
  const resolve = fields(report.resolve, ["edition", "version"]);
  const rawLists = fields(report.lists, RESOLVE_ITEM_KINDS);
  const lists = Object.fromEntries(RESOLVE_ITEM_KINDS.map((kind) => {
    const list = fields(rawLists[kind], ["status", "reason"]);
    const status = oneOf(list.status, ["complete", "partial", "unavailable"]);
    if ((status === "complete") !== (list.reason === null)) return invalid();
    // Resolve has no way to list built-in transitions, so none can be proved gone.
    if (kind === "builtin_transition" && status === "complete") return invalid();
    return [kind, { status, reason: list.reason === null ? null : matching(list.reason, CODE) }];
  })) as Record<ResolveItemKind, ReportedList>;
  if (!Array.isArray(report.items) || report.items.length > MAX_ITEMS) return invalid();
  const items = report.items.map((entry): ReportedItem => {
    const item = fields(entry, ["id", "kind", "name", "fingerprint", "unsupported", "test"]);
    const kind = oneOf(item.kind, RESOLVE_ITEM_KINDS);
    if (typeof item.id !== "string" || item.id.length > 100 || lists[kind].status === "unavailable") return invalid();
    const test = parseTest(item.test);
    if (test && test.testedAt > base.checkedAt) return invalid();
    return { id: matching(item.id, ID_SHAPES[kind]), kind, name: name(item.name),
      fingerprint: item.fingerprint === null ? null : matching(item.fingerprint, DIGEST),
      unsupported: parseUnsupported(item.unsupported), test };
  });
  if (new Set(items.map((item) => item.id)).size !== items.length) return invalid();
  return { ...base, found: { edition: oneOf(resolve.edition, ["studio", "free"]),
    version: matching(resolve.version, VERSION), lists, items } };
}

const REASONS: Readonly<Record<string, string>> = {
  // Why the last attempt did not produce a new list.
  not_running: "Resolve isn't running. This is the list from the last check.",
  not_found: "Resolve wasn't found on this computer. This is the list from the last check.",
  no_connection: "Resolve is open but didn't accept VERA's connection. This is the list from the last check.",
  busy: "Resolve was busy with another VERA job. This is the list from the last check.",
  // Why one list is incomplete.
  no_enumeration: "Resolve can't list its built-in transitions, so VERA shows only the ones it knows.",
  no_open_project: "Open a project in Resolve so VERA can read its render presets.",
  folder_unreadable: "VERA couldn't read every template folder on this computer.",
  too_many_items: "This computer has more templates and presets than VERA can list.",
  read_failed: "VERA couldn't read this list from Resolve.",
  // Why one item can't be selected.
  missing: "It wasn't in Resolve at the last check.",
  not_tested: "Not tested on this computer yet.",
  resolve_changed: "Resolve was updated since the test. Test it again.",
  item_changed: "It changed since the test. Test it again.",
  no_build_route: "It works in Resolve here, but Build can't place this transition yet.",
  build_not_cleared: "It works in Resolve here, but Build isn't cleared for this Resolve version yet.",
  name_not_unique: "Another installed effect has the same name, so VERA can't tell Resolve which one to use.",
  no_field_map: "VERA doesn't know which of this template's fields to fill.",
  quote_not_installed: "It has the fields a quote needs, but it hasn't been installed as a quote template for this project.",
  file_unreadable: "VERA couldn't read this template's file.",
  preset_unreadable: "VERA couldn't read this preset's settings, so it couldn't tell if they change later.",
  may_upload: "This preset can send the render to an online account, so VERA doesn't test it.",
  not_accepted: "Resolve refused to apply it.",
  wrong_placement: "Resolve placed it at the wrong length or position.",
  fields_not_kept: "Resolve didn't keep the text VERA filled in.",
  preset_not_loaded: "Resolve didn't load this preset.",
  render_failed: "The test render didn't finish.",
  not_mp4: "The test render wasn't an MP4 file.",
  no_paired_computer: "Pair a computer with this project to check Resolve for render presets.",
  inventory_not_checked: "Check Resolve for render presets on the paired computer.",
};
const FIELD_LABELS: Readonly<Record<string, string>> = {
  quote: "quote", citation: "citation", speakerName: "speaker name", speakerTitle: "speaker title",
  italicStart: "italic start", italicEnd: "italic end",
};

export interface ResolveReason { readonly code: string; readonly message: string }
function reason(code: string, missing: readonly string[] = []): ResolveReason {
  // A newer agent may send a code this server doesn't know. Never echo it as prose.
  const message = Object.hasOwn(REASONS, code) ? REASONS[code]! : "VERA can't use this on this computer.";
  return { code, message: missing.length === 0 ? message :
    `${message} Missing: ${missing.map((field) => FIELD_LABELS[field] ?? field).join(", ")}.` };
}

interface ItemRow {
  item_id: string; kind: ResolveItemKind; name: string; fingerprint: string | null;
  unsupported: Unsupported | null; last_test: ItemTest | null;
  last_seen_at: string | Date; missing_since: string | Date | null;
}
interface ComputerRow {
  agent_id: string; agent_label: string; last_attempt_at: string | Date | null;
  last_attempt_outcome: ResolveCheckOutcome | null; last_check_at: string | Date | null;
  edition: "studio" | "free" | null; resolve_version: string | null;
  lists: Partial<Record<ResolveItemKind, ReportedList & { readAt: string | null }>> | null;
}

/** Whether Build can place this transition on this Resolve version at its best,
 * asked of the menu's own rule so the versions are kept in one place. */
function buildPlaces(id: string, version: string): boolean {
  return transitionMenuAvailabilityV2(id, { edition: "studio", build: version, selectedIdentityVerified: true,
    scripting: "Local", route: "qualified_external_cli", freshProject: true, frameRate: { numerator: 24, denominator: 1 },
    directCompositionQualified: true, edgeWipeCompositionQualified: true }).available;
}

/** The single rule for "did this pass here, and could Build use it?". Null means yes. */
function blocked(item: ItemRow, version: string): ResolveReason | null {
  if (item.missing_since !== null) return reason("missing");
  if (item.unsupported) return reason(item.unsupported.code, item.unsupported.missing);
  const test = item.last_test;
  if (!test) return reason("not_tested");
  // A result for another Resolve build or an older file says nothing about this one.
  if (test.resolveVersion !== version) return reason("resolve_changed");
  if (test.fingerprint !== item.fingerprint) return reason("item_changed");
  if (test.outcome === "failed") return reason(test.reason ?? "not_accepted");
  // A render preset pass verifies MP4. A matching fingerprint also proves its settings are unchanged.
  if (item.kind === "render_preset" && item.fingerprint === null) return reason("preset_unreadable");
  if (item.kind === "builtin_transition" || item.kind === "fusion_transition") {
    if (!transitionMenuDescriptorV2(item.item_id)) return reason("no_build_route");
    if (!buildPlaces(item.item_id, version)) return reason("build_not_cleared");
  }
  return null;
}

/** Read one computer and its presets in the caller's settings transaction. */
export async function readRenderPresetInventory(
  db: SqlClient, projectId: string, authorization: ProjectAuthorizationService,
): Promise<RenderPresetInventory> {
  const { rows } = await db.query<Omit<ComputerRow, "agent_label"> & AgentPairingRow>(
      "SELECT a.id AS agent_id,c.last_attempt_outcome,c.last_check_at,c.resolve_version,c.lists," +
      "o.created_by,a.revoked_at,a.protocol_version,a.catalog_generation,a.admission_generation::text," +
      "o.catalog_generation AS offer_generation,o.admission_generation::text AS offer_admission " +
      "FROM stt_project_build_agents a LEFT JOIN stt_resolve_computers c ON c.project_id=a.project_id AND c.agent_id=a.id " +
      "JOIN stt_build_pairing_offers o ON o.project_id=a.project_id AND o.id=a.pairing_offer_id " +
      "WHERE a.project_id=$1 AND a.revoked_at IS NULL " +
      "ORDER BY c.last_check_at DESC NULLS LAST,c.last_attempt_at DESC NULLS LAST,a.id",
    [projectId],
  );
  let computer;
  for (const row of rows) {
    try {
      const decision = await authorization.authorizeInTransaction(db, projectId,
        { principalKind: "user", principalId: row.created_by }, "manage_settings");
      if (isCurrentAgentPairing(authorization, row, decision)) {
        computer = row;
        break;
      }
    } catch (error) {
      if (!(error instanceof ProjectAuthError && (error.status === 403 || error.code === "project_archived"))) throw error;
    }
  }
  const list = computer?.lists?.render_preset;
  const attempt = computer?.last_attempt_outcome;
  const absentReason = !computer ? reason("no_paired_computer") :
    list ? reason(list.reason ?? "missing") :
    attempt && attempt !== "checked" ? attemptReason(attempt, false) : reason("inventory_not_checked");
  const version = computer?.resolve_version;
  const checkedAt = computer?.last_check_at;
  const items = computer && version && checkedAt ? (await db.query<ItemRow>(
    "SELECT item_id,kind,name,fingerprint,unsupported,last_test,last_seen_at,missing_since FROM stt_resolve_items " +
      "WHERE project_id=$1 AND agent_id=$2 AND kind='render_preset' ORDER BY name,item_id",
    [projectId, computer.agent_id],
  )).rows : [];
  const candidates = version && checkedAt ? items.map(item => ({
    id: item.item_id, name: item.name, fingerprint: item.fingerprint,
    reason: blocked(item, version) ?? (iso(item.last_seen_at) === iso(checkedAt) ? null : absentReason),
  })) : [];
  return { computerId: computer?.agent_id ?? null, candidates, absentReason };
}

export interface ResolveInventoryItem {
  readonly id: string; readonly kind: ResolveItemKind; readonly name: string;
  readonly selectable: boolean; readonly reason: ResolveReason | null;
  /** The last check that found it. */
  readonly lastSeenAt: string;
  /** The later check that did not. Null while it is present. */
  readonly missingSince: string | null;
  readonly test: { readonly outcome: "passed" | "failed"; readonly testedAt: string; readonly resolveVersion: string } | null;
}
export interface ResolveComputer {
  readonly computerId: string; readonly name: string;
  /** Null until this computer reports for the first time. */
  readonly lastAttempt: { readonly at: string; readonly outcome: ResolveCheckOutcome; readonly reason: ResolveReason | null } | null;
  /** The check the list below comes from. */
  readonly lastCheck: { readonly at: string; readonly edition: "studio" | "free"; readonly version: string } | null;
  readonly lists: Readonly<Record<ResolveItemKind, {
    readonly status: ResolveListStatus; readonly reason: ResolveReason | null; readonly readAt: string | null;
  }>> | null;
  readonly items: readonly ResolveInventoryItem[];
}

const iso = (value: string | Date): string => new Date(value).toISOString();

/** What each paired computer's Resolve offers. An agent reports facts about its
 * own computer; it can never mark an item selectable. */
export class ProjectResolveInventoryService {
  constructor(
    private readonly authorization: ProjectAuthorizationService,
    private readonly agents: ProjectAgentAuthenticationService,
    private readonly clock: BuildClock = () => new Date(),
  ) {}

  async record(credential: AgentCredentialInput, body: unknown): Promise<{ checkId: string; recorded: true }> {
    const report = parseResolveInventoryReport(body);
    if (Date.parse(report.checkedAt) > this.clock().getTime() + MAX_CLOCK_LEAD_MS) return invalid();
    const digest = tokenDigest(JSON.stringify(report));
    return await this.agents.withAuthenticatedAgent(credential, async (db, agentId, now) => {
      const scope = [credential.projectId, agentId];
      const receipt = { checkId: report.checkId, recorded: true as const };
      const sent = await db.query<{ report_digest: string }>(
        "SELECT report_digest FROM stt_resolve_checks WHERE project_id=$1 AND agent_id=$2 AND check_id=$3",
        [...scope, report.checkId]);
      if (sent.rows[0]) {
        if (sent.rows[0].report_digest !== digest) throw new ResolveInventoryError("resolve_check_conflict", 409);
        return receipt;
      }
      const computer = (await db.query<{ last_attempt_at: string | Date; lists: ComputerRow["lists"] }>(
        "SELECT last_attempt_at,lists FROM stt_resolve_computers WHERE project_id=$1 AND agent_id=$2 FOR UPDATE",
        scope)).rows[0];
      // A delayed older report must not undo what a newer check already found.
      if (computer && report.checkedAt <= iso(computer.last_attempt_at)) {
        throw new ResolveInventoryError("resolve_check_out_of_order", 409);
      }
      await db.query(
        "INSERT INTO stt_resolve_checks(project_id,agent_id,check_id,outcome,report_digest,checked_at,received_at) " +
          "VALUES($1,$2,$3,$4,$5,$6,$7)",
        [...scope, report.checkId, report.outcome, digest, report.checkedAt, now]);
      // Resolve closed, missing, unreachable or busy: record only the attempt.
      await db.query(
        "INSERT INTO stt_resolve_computers(project_id,agent_id,last_attempt_at,last_attempt_outcome) " +
          "VALUES($1,$2,$3,$4) ON CONFLICT(project_id,agent_id) DO UPDATE SET " +
          "last_attempt_at=EXCLUDED.last_attempt_at,last_attempt_outcome=EXCLUDED.last_attempt_outcome",
        [...scope, report.checkedAt, report.outcome]);
      if (report.found) await this.replaceLists(db, scope, report.checkedAt, report.found, computer?.lists ?? {});
      return receipt;
    });
  }

  private async replaceLists(
    db: SqlClient, scope: readonly unknown[], checkedAt: string,
    found: NonNullable<Report["found"]>, previous: NonNullable<ComputerRow["lists"]>,
  ): Promise<void> {
    const lists = Object.fromEntries(RESOLVE_ITEM_KINDS.map((kind) => [kind, { ...found.lists[kind],
      readAt: found.lists[kind].status === "unavailable" ? previous[kind]?.readAt ?? null : checkedAt }]));
    await db.query(
      "UPDATE stt_resolve_computers SET last_check_at=$3,edition=$4,resolve_version=$5,lists=$6::jsonb " +
        "WHERE project_id=$1 AND agent_id=$2",
      [...scope, checkedAt, found.edition, found.version, JSON.stringify(lists)]);
    await db.query(
      "INSERT INTO stt_resolve_items(project_id,agent_id,item_id,kind,name,fingerprint,unsupported,last_test," +
        "first_seen_at,last_seen_at) " +
        "SELECT $1::uuid,$2::uuid,i->>'id',i->>'kind',i->>'name',i->>'fingerprint'," +
        "NULLIF(i->'unsupported','null'::jsonb),NULLIF(i->'test','null'::jsonb),$3::timestamptz,$3::timestamptz " +
        "FROM jsonb_array_elements($4::jsonb) AS i " +
        "ON CONFLICT(project_id,agent_id,item_id) DO UPDATE SET name=EXCLUDED.name," +
        "fingerprint=EXCLUDED.fingerprint,unsupported=EXCLUDED.unsupported,last_test=EXCLUDED.last_test," +
        "last_seen_at=EXCLUDED.last_seen_at,missing_since=NULL",
      [...scope, checkedAt, JSON.stringify(found.items)]);
    const complete = RESOLVE_ITEM_KINDS.filter((kind) => found.lists[kind].status === "complete");
    await db.query(
      "UPDATE stt_resolve_items SET missing_since=$3 WHERE project_id=$1 AND agent_id=$2 " +
        "AND missing_since IS NULL AND last_seen_at<$3 " +
        "AND kind IN (SELECT jsonb_array_elements_text($4::jsonb))",
      [...scope, checkedAt, JSON.stringify(complete)]);
  }

  /** Any project member may read which computer checked, when, and what it found. */
  async view(projectId: string, viewer: UserPrincipal): Promise<{ computers: readonly ResolveComputer[] }> {
    if (!validProjectUuid(projectId)) return invalid();
    return await this.authorization.withAuthorizedMutation(projectId, viewer, "view_build_results", async (db) => {
      const computers = await db.query<ComputerRow>(
        "SELECT a.id AS agent_id,o.agent_label,c.last_attempt_at,c.last_attempt_outcome,c.last_check_at," +
          "c.edition,c.resolve_version,c.lists FROM stt_project_build_agents a " +
          "JOIN stt_build_pairing_offers o ON o.project_id=a.project_id AND o.id=a.pairing_offer_id " +
          "LEFT JOIN stt_resolve_computers c ON c.project_id=a.project_id AND c.agent_id=a.id " +
          "WHERE a.project_id=$1 AND a.revoked_at IS NULL ORDER BY o.agent_label,a.id", [projectId]);
      const items = await db.query<ItemRow & { agent_id: string }>(
        "SELECT agent_id,item_id,kind,name,fingerprint,unsupported,last_test,last_seen_at,missing_since " +
          "FROM stt_resolve_items WHERE project_id=$1 ORDER BY kind,name,item_id", [projectId]);
      return { computers: computers.rows.map((row) =>
        computerView(row, items.rows.filter((item) => item.agent_id === row.agent_id))) };
    });
  }
}

function computerView(row: ComputerRow, items: readonly ItemRow[]): ResolveComputer {
  const checked = row.last_check_at !== null && row.edition !== null && row.resolve_version !== null
    ? { at: iso(row.last_check_at), edition: row.edition, version: row.resolve_version } : null;
  const outcome = row.last_attempt_outcome;
  return {
    computerId: row.agent_id, name: row.agent_label,
    lastAttempt: row.last_attempt_at === null || outcome === null ? null :
      { at: iso(row.last_attempt_at), outcome, reason: outcome === "checked" ? null : attemptReason(outcome, checked !== null) },
    lastCheck: checked,
    lists: !checked ? null : Object.fromEntries(RESOLVE_ITEM_KINDS.map((kind) => {
      const list = row.lists![kind]!;
      return [kind, { status: list.status, reason: list.reason === null ? null : reason(list.reason), readAt: list.readAt }];
    })) as NonNullable<ResolveComputer["lists"]>,
    items: !checked ? [] : items.map((item) => {
      const why = blocked(item, checked.version);
      return { id: item.item_id, kind: item.kind, name: item.name, selectable: why === null, reason: why,
        lastSeenAt: iso(item.last_seen_at), missingSince: item.missing_since === null ? null : iso(item.missing_since),
        test: item.last_test && { outcome: item.last_test.outcome, testedAt: item.last_test.testedAt,
          resolveVersion: item.last_test.resolveVersion } };
    }),
  };
}

function attemptReason(outcome: ResolveCheckOutcome, hasList: boolean): ResolveReason {
  const found = reason(outcome);
  return hasList ? found : { ...found,
    message: found.message.replace("This is the list from the last check.", "This computer hasn't completed a check yet.") };
}
