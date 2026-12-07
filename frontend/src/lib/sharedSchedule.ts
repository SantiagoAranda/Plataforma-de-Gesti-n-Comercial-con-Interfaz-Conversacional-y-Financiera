import type { Item, SharedScheduleMember } from "@/src/types/item";

/** F1.6-D: client side of the F1.6-C shared schedule contract (PATCH/POST /items `sharedSchedule`). */
export type SharedScheduleConflict = {
  date: string;
  a: { itemId: string; name: string; start: number; end: number };
  b: { itemId: string; name: string; start: number; end: number };
};
export type SharedScheduleIssue =
  | { kind: "invalid"; ids: string[] }
  | { kind: "conflict"; total: number; conflicts: SharedScheduleConflict[] };

/** State and actions the form hook hands to the shared schedule UI. */
export type SharedScheduleProps = {
  mode: "own" | "shared";
  setMode: (mode: "own" | "shared") => void;
  selfId: string | null;
  /** Other members of the final composition (draft). */
  ids: string[];
  /** Other members when editing started (`previousItemIds`). */
  initialIds: string[];
  knownMembers: SharedScheduleMember[];
  items: Item[] | null;
  loading: boolean;
  loadError: boolean;
  reload: () => void;
  issue: SharedScheduleIssue | null;
  dialog: { kind: "merge"; id: string; ids: string[] } | { kind: "save" } | null;
  toggle: (id: string) => void;
  confirmMerge: () => void;
  confirmSave: () => void;
  cancelDialog: () => void;
  busy: boolean;
};

export const sameIds =(a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

/** Services that may share an agenda with `selfId`: active services with agenda, other than itself. */
export const sharedCandidates = (items: Item[], selfId: string | null) =>
  items.filter((i) => i.id !== selfId && i.type === "SERVICE" && i.requiresAppointment && i.status === "ACTIVE");

/** Other members of `id`'s current group according to the loaded list (archived ones included). */
export const groupMatesOf = (id: string, items: Item[], selfId: string | null) =>
  (items.find((i) => i.id === id)?.sharedSchedule ?? []).filter((m) => m.id !== selfId);

/**
 * Ids that leave or join together with `id`: a member of another group can only join or leave with
 * its whole group (F1.6-C rejects partial joins as stale). Members of the edited service's own group
 * (`ownIds`) move one by one.
 */
export const bundleOf = (id: string, items: Item[], selfId: string | null, ownIds: string[]) =>
  ownIds.includes(id) ? [id] : [id, ...groupMatesOf(id, items, selfId).map((m) => m.id).filter((m) => !ownIds.includes(m))];

const NUMBER_WORDS = ["", "un", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez"];
export const countWord = (n: number) => NUMBER_WORDS[n] ?? String(n);

/** «A», «A y B», «A, B y C». */
export const joinNames = (names: string[]) =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} y ${names[names.length - 1]}`;

/** Composition review shown before saving a change that affects other services. */
export function summarizeSharedChange(initial: string[], selected: string[]) {
  const leaving = initial.filter((id) => !selected.includes(id));
  return {
    current: initial,
    joining: selected.filter((id) => !initial.includes(id)),
    leaving,
    final: selected,
    // F1.6-C: dropped members keep their old group; a group of one is dissolved.
    leavingTogether: leaving.length > 1,
  };
}

export const minuteLabel = (minute: number) => {
  const h = Math.floor(minute / 60), m = String(minute % 60).padStart(2, "0");
  return `${h % 12 || 12}:${m} ${h < 12 ? "a. m." : "p. m."}`;
};

export const conflictDate = (date: string) => {
  const [y, mo, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).toLocaleDateString("es-CO", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
};

/** Readable data of a member that may only be known through a group listing (archived ones). */
export function memberInfo(id: string, items: Item[], known: SharedScheduleMember[]): SharedScheduleMember | null {
  const item = items.find((i) => i.id === id);
  if (item) return { id, name: item.name, durationMinutes: item.durationMinutes ?? null, status: item.status };
  return known.find((m) => m.id === id) ?? items.flatMap((i) => i.sharedSchedule ?? []).find((m) => m.id === id) ?? null;
}
