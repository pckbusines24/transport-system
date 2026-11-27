/**
 * Full Vehicle Tracking — shared status rules (client and server).
 *
 * A trip is a chalan or a broker slip; its current status and remark live on
 * the document itself (tracking* columns), its history in the audit log
 * (entity "Tracking", entityId "<TYPE>:<id>").
 */

export type TrackingType = "CHALAN" | "SLIP";

/** saving this status completes the trip (Active -> Completed) */
export const TRACKING_COMPLETED = "Completed";
/** not a status: opens a box to type a one-off custom status */
export const TRACKING_OTHER = "Other";

/** the two the screen depends on — they cannot be renamed or deleted */
export const FIXED_TRACKING_STATUSES: readonly string[] = [TRACKING_OTHER, TRACKING_COMPLETED];

export const DEFAULT_TRACKING_STATUSES: readonly string[] = [
  "Vehicle Not Placed",
  "Vehicle Placed",
  "Loading Pending",
  "Loading Started",
  "Material Loaded",
  "In Transit",
  "Reached Destination",
  "Unloading Started",
  "Unloading Pending",
  "Delivered",
  TRACKING_OTHER,
  TRACKING_COMPLETED,
];

/** The firm's status list (stored JSON, or the defaults), always ending in
 *  Other and Completed. */
export function resolveTrackingStatuses(stored: unknown): string[] {
  const list = Array.isArray(stored)
    ? stored.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
    : [...DEFAULT_TRACKING_STATUSES];
  const editable = Array.from(new Set(list.filter((s) => !FIXED_TRACKING_STATUSES.includes(s))));
  return [...editable, TRACKING_OTHER, TRACKING_COMPLETED];
}

/** audit-log entity id of a trip */
export const trackingKey = (type: TrackingType, id: string) => `${type}:${id}`;
