import type { ClientTransport, CollaborationClient } from "./client.js";

export const BROWSER_COLLABORATION_PATH = /^\/authoring\/projects\/([a-f0-9-]{36})\/collaboration$/u;
export const BROWSER_COLLABORATION_PROTOCOL = "vera-collaboration-v1";
export const BROWSER_TICKET_PREFIX = "vera-ticket.";
export const CLOSE_ACCOUNT_SESSION_ENDED = 4401;
export const CLOSE_ACCESS_REMOVED = 4403;
export const CLOSE_MEMBERSHIP_CHANGED = 4409;

export interface BrowserAccess {
  projectId: string;
  actorId: string;
  membershipVersion: number;
  csrfToken: string;
}

export interface BrowserConnection {
  close(): void;
  closed: Promise<{ code: number; reason: string }>;
}

const bindings = new WeakMap<CollaborationClient, { id?: string; active: boolean; ended: boolean }>();

/**
 * Open a binary socket under the shell's current account access snapshot.
 * The caller owns the client. Ordinary disconnects keep its pending edits for
 * reconnect under the same binding. On 4401, 4403, 4409 or a stale ticket
 * response, hold pending edits for discard and use a new client after access
 * is established again. Abort also closes an already-open socket.
 */
export async function connectBrowserCollaboration(
  client: CollaborationClient, access: BrowserAccess, signal?: AbortSignal,
): Promise<BrowserConnection> {
  const path = `/authoring/projects/${access.projectId}/collaboration`;
  if (!BROWSER_COLLABORATION_PATH.test(path)) throw new Error("invalid_project");
  const binding = bindings.get(client) ?? { active: false, ended: false };
  if (binding.ended) throw new Error("collaboration_access_changed");
  if (binding.active) throw new Error("collaboration_already_connected");
  bindings.set(client, binding);
  binding.active = true;
  const endBinding = () => {
    binding.ended = true;
    client.canEdit = false;
  };
  try {
    const response = await fetch(`${path}-ticket`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json", "X-Vera-Authoring": "1", "X-Vera-CSRF": access.csrfToken,
      },
      body: JSON.stringify({ actorId: access.actorId, membershipVersion: access.membershipVersion }),
      credentials: "same-origin",
      redirect: "error",
      ...(signal && { signal }),
    });
    if (!response.ok) {
      if ([401, 403, 409].includes(response.status)) endBinding();
      const body = await response.json() as { error: string };
      throw Object.assign(new Error(body.error), { status: response.status });
    }
    const { ticket, bindingId } = await response.json() as { ticket: string; bindingId: string };
    if (binding.id !== undefined && binding.id !== bindingId) {
      endBinding();
      throw new Error("collaboration_access_changed");
    }
    binding.id = bindingId;
    signal?.throwIfAborted();
    const url = new URL(path, location.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url, [BROWSER_COLLABORATION_PROTOCOL, BROWSER_TICKET_PREFIX + ticket]);
    socket.binaryType = "arraybuffer";
    const close = () => { socket.close(); };
    const transport: ClientTransport = { send: (bytes) => { socket.send(new Uint8Array(bytes)); }, close };
    signal?.addEventListener("abort", close, { once: true });

    let settle!: (result: { code: number; reason: string }) => void;
    const closed = new Promise<{ code: number; reason: string }>((resolve) => { settle = resolve; });
    return await new Promise<BrowserConnection>((resolve, reject) => {
      let attached = false;
      socket.addEventListener("open", () => {
        if (signal?.aborted || socket.protocol !== BROWSER_COLLABORATION_PROTOCOL) { close(); return; }
        attached = true;
        client.attach(transport);
        resolve({ close, closed });
      });
      socket.addEventListener("message", ({ data }) => {
        if (attached && data instanceof ArrayBuffer) client.receive(new Uint8Array(data));
      });
      socket.addEventListener("close", ({ code, reason }) => {
        signal?.removeEventListener("abort", close);
        binding.active = false;
        if (code === CLOSE_ACCOUNT_SESSION_ENDED || code === CLOSE_ACCESS_REMOVED || code === CLOSE_MEMBERSHIP_CHANGED) {
          endBinding();
        }
        if (attached) client.detached();
        settle({ code, reason });
        if (!attached) reject(signal?.aborted
          ? new DOMException("Aborted", "AbortError") : new Error("collaboration_connection_failed"));
      }, { once: true });
    });
  } catch (error) {
    binding.active = false;
    throw error;
  }
}
