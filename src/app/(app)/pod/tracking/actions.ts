"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { withTenant } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { audit } from "@/lib/audit";
import {
  FIXED_TRACKING_STATUSES,
  TRACKING_COMPLETED,
  TRACKING_OTHER,
  resolveTrackingStatuses,
  trackingKey,
  type TrackingType,
} from "@/lib/tracking";

const PATH = "/pod/tracking";

const saveSchema = z.object({
  type: z.enum(["CHALAN", "SLIP"]),
  id: z.string().min(1),
  status: z.string().trim().min(1, "Select a status").max(60),
  remark: z.string().trim().max(500).optional().nullable(),
  /** the trip's trackingUpdatedAt when the row was loaded (null = never) —
   *  a different value means someone else saved in between */
  expectedUpdatedAt: z.string().nullable(),
});

type TripRow = {
  id: string;
  no: string;
  trackingStatus: string | null;
  trackingRemark: string | null;
  trackingUpdatedAt: Date | null;
  trackingUpdatedById: string | null;
  trackingCompletedAt: Date | null;
};

/** One trip's tracking fields, row-locked for the update that follows. */
async function lockTrip(
  tx: Prisma.TransactionClient,
  firmId: string,
  type: TrackingType,
  id: string
): Promise<TripRow | null> {
  const select = {
    id: true,
    trackingStatus: true,
    trackingRemark: true,
    trackingUpdatedAt: true,
    trackingUpdatedById: true,
    trackingCompletedAt: true,
  } as const;
  if (type === "CHALAN") {
    await tx.$queryRaw`SELECT "id" FROM "Chalan" WHERE "id" = ${id} FOR UPDATE`;
    const c = await tx.chalan.findFirst({
      where: { id, firmId, deletedAt: null, cancelledAt: null, isFinal: true },
      select: { ...select, chalanNo: true },
    });
    return c ? { ...c, no: c.chalanNo } : null;
  }
  await tx.$queryRaw`SELECT "id" FROM "BrokerSlip" WHERE "id" = ${id} FOR UPDATE`;
  const s = await tx.brokerSlip.findFirst({
    where: { id, firmId, deletedAt: null },
    select: { ...select, slipNo: true },
  });
  return s ? { ...s, no: s.slipNo } : null;
}

async function userName(tx: Prisma.TransactionClient, id: string | null): Promise<string> {
  if (!id) return "another user";
  const u = await tx.user.findUnique({ where: { id }, select: { name: true } });
  return u?.name ?? "another user";
}

/**
 * Save one trip's status + remark (the daily update). "Completed" moves it to
 * the Completed tab with the time and user; any other status on a completed
 * trip reopens it. Only the tracking columns are written — never the chalan /
 * slip's own figures.
 */
export async function saveTracking(
  input: unknown
): Promise<{ ok: true; updatedAt: string } | { ok: false; error: string }> {
  const session = requireSession();
  await authorize(session, "pod", "edit");
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const data = parsed.data;
  if (data.status === TRACKING_OTHER) return { ok: false, error: "Type the custom status for Other." };
  try {
    return await withTenant(session.tenantId, async (tx) => {
      const trip = await lockTrip(tx, session.firmId, data.type, data.id);
      if (!trip) return { ok: false as const, error: "This trip no longer exists (deleted, cancelled or not final)." };
      const current = trip.trackingUpdatedAt ? trip.trackingUpdatedAt.toISOString() : null;
      if (current !== data.expectedUpdatedAt) {
        const by = await userName(tx, trip.trackingUpdatedById);
        return {
          ok: false as const,
          error: `${by} updated this trip${trip.trackingUpdatedAt ? ` at ${trip.trackingUpdatedAt.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })}` : ""} — refresh to see the latest before saving.`,
        };
      }
      const now = new Date();
      const completing = data.status === TRACKING_COMPLETED;
      const fields = {
        trackingStatus: data.status,
        trackingRemark: data.remark || null,
        trackingUpdatedAt: now,
        trackingUpdatedById: session.userId,
        // completing keeps the first completion time; any other status reopens
        trackingCompletedAt: completing ? (trip.trackingCompletedAt ?? now) : null,
        // the first completer stays; reopening clears it
        trackingCompletedById: completing ? (trip.trackingCompletedAt ? undefined : session.userId) : null,
      };
      if (data.type === "CHALAN") await tx.chalan.update({ where: { id: trip.id }, data: fields });
      else await tx.brokerSlip.update({ where: { id: trip.id }, data: fields });
      await audit(tx, session, {
        entity: "Tracking",
        entityId: trackingKey(data.type, trip.id),
        action: "UPDATE",
        before: { status: trip.trackingStatus, remark: trip.trackingRemark },
        after: {
          type: data.type,
          refNo: trip.no,
          status: data.status,
          remark: data.remark || null,
          ...(completing && !trip.trackingCompletedAt ? { completed: true } : {}),
          ...(!completing && trip.trackingCompletedAt ? { reopened: true } : {}),
        },
      });
      return { ok: true as const, updatedAt: now.toISOString() };
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Save failed" };
  } finally {
    revalidatePath(PATH);
  }
}

const bulkSchema = z.object({
  items: z
    .array(z.object({ type: z.enum(["CHALAN", "SLIP"]), id: z.string().min(1) }))
    .min(1, "Select at least one trip")
    .max(200, "Update at most 200 trips at once"),
  status: z.string().trim().min(1, "Select a status").max(60),
  /** blank = each trip keeps its own remark */
  remark: z.string().trim().max(500).optional().nullable(),
});

/**
 * Bulk update (secondary workflow): one status, and optionally one common
 * remark, for several chalans / broker slips. Each trip is locked, saved and
 * gets its own history entry, exactly like a row save — all or nothing.
 */
export async function bulkSaveTracking(
  input: unknown
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const session = requireSession();
  await authorize(session, "pod", "edit");
  const parsed = bulkSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const data = parsed.data;
  if (data.status === TRACKING_OTHER) return { ok: false, error: "Type the custom status for Other." };
  const completing = data.status === TRACKING_COMPLETED;
  try {
    return await withTenant(session.tenantId, async (tx) => {
      const now = new Date();
      for (const item of data.items) {
        const trip = await lockTrip(tx, session.firmId, item.type, item.id);
        if (!trip) throw new Error("A selected trip no longer exists (deleted, cancelled or not final) — refresh and retry.");
        const remark = data.remark ? data.remark : trip.trackingRemark;
        const fields = {
          trackingStatus: data.status,
          trackingRemark: remark || null,
          trackingUpdatedAt: now,
          trackingUpdatedById: session.userId,
          trackingCompletedAt: completing ? (trip.trackingCompletedAt ?? now) : null,
          trackingCompletedById: completing ? (trip.trackingCompletedAt ? undefined : session.userId) : null,
        };
        if (item.type === "CHALAN") await tx.chalan.update({ where: { id: trip.id }, data: fields });
        else await tx.brokerSlip.update({ where: { id: trip.id }, data: fields });
        await audit(tx, session, {
          entity: "Tracking",
          entityId: trackingKey(item.type, trip.id),
          action: "UPDATE",
          before: { status: trip.trackingStatus, remark: trip.trackingRemark },
          after: {
            type: item.type,
            refNo: trip.no,
            status: data.status,
            remark: remark || null,
            bulk: true,
            ...(completing && !trip.trackingCompletedAt ? { completed: true } : {}),
            ...(!completing && trip.trackingCompletedAt ? { reopened: true } : {}),
          },
        });
      }
      return { ok: true as const, count: data.items.length };
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Bulk update failed" };
  } finally {
    revalidatePath(PATH);
  }
}

export interface TrackingHistoryEntry {
  at: string;
  by: string;
  prevStatus: string;
  newStatus: string;
  prevRemark: string;
  newRemark: string;
  note: string;
}

/** Every update of one trip, newest first — never deleted. */
export async function getTrackingHistory(type: TrackingType, id: string): Promise<TrackingHistoryEntry[]> {
  const session = requireSession();
  await authorize(session, "pod", "view");
  return withTenant(session.tenantId, async (tx) => {
    const rows = await tx.auditLog.findMany({
      where: { entity: "Tracking", entityId: trackingKey(type, id), firmId: session.firmId },
      orderBy: { createdAt: "desc" },
      include: { user: { select: { name: true } } },
    });
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    return rows.map((r) => {
      const b = (r.before ?? {}) as Record<string, unknown>;
      const a = (r.after ?? {}) as Record<string, unknown>;
      return {
        at: r.createdAt.toISOString(),
        by: r.user?.name ?? "",
        prevStatus: str(b.status),
        newStatus: str(a.status),
        prevRemark: str(b.remark),
        newRemark: str(a.remark),
        note: [a.bulk && "Bulk update", a.completed && "Completed", a.reopened && "Reopened"]
          .filter(Boolean)
          .join(" · "),
      };
    });
  });
}

const statusesSchema = z.object({
  /** the editable statuses in order (Other / Completed are added back) */
  list: z.array(z.string().trim().min(1).max(60)).max(100),
  /** renamed statuses: active trips showing `from` switch to `to` */
  renames: z.array(z.object({ from: z.string().min(1), to: z.string().trim().min(1).max(60) })).default([]),
});

/** Admin / Owner: replace the status list; a rename carries active trips along. */
export async function saveTrackingStatuses(
  input: unknown
): Promise<{ ok: true; statuses: string[] } | { ok: false; error: string }> {
  const session = requireSession();
  if (session.role !== "ADMIN" && session.role !== "OWNER") {
    return { ok: false, error: "Only Admin / Owner can change the status list." };
  }
  await authorize(session, "pod", "edit");
  const parsed = statusesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const list = parsed.data.list.filter((s) => !FIXED_TRACKING_STATUSES.includes(s));
  if (new Set(list.map((s) => s.toLowerCase())).size !== list.length) {
    return { ok: false, error: "Two statuses have the same name." };
  }
  try {
    return await withTenant(session.tenantId, async (tx) => {
      const firm = await tx.firm.findUniqueOrThrow({ where: { id: session.firmId } });
      const before = resolveTrackingStatuses(firm.trackingStatuses);
      const statuses = resolveTrackingStatuses(list);
      await tx.firm.update({ where: { id: session.firmId }, data: { trackingStatuses: statuses } });
      // history keeps the old name; only ACTIVE trips follow a rename
      for (const r of parsed.data.renames) {
        if (FIXED_TRACKING_STATUSES.includes(r.from) || r.from === r.to) continue;
        const where = { firmId: session.firmId, trackingStatus: r.from, trackingCompletedAt: null };
        await tx.chalan.updateMany({ where, data: { trackingStatus: r.to } });
        await tx.brokerSlip.updateMany({ where, data: { trackingStatus: r.to } });
      }
      await audit(tx, session, {
        entity: "TrackingStatuses",
        entityId: session.firmId,
        action: "UPDATE",
        before: { statuses: before },
        after: { statuses, renames: parsed.data.renames },
      });
      return { ok: true as const, statuses };
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Save failed" };
  } finally {
    revalidatePath(PATH);
  }
}
