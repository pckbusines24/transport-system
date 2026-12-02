import type { Tx } from "@/lib/db";

/**
 * POD remark group — the LRs that unload together: same live chalan AND same
 * consignee. On the POD Confirmation screen, typing an Unload Date / Remark
 * on one ticked line fills the other ticked lines of its group — within that
 * one save only. PODs saved earlier are never prefilled from, nor changed by,
 * a new save; a POD Register edit changes only that POD. Everything else on a
 * POD (ack no, PO, gate entry, weights, file) stays per LR.
 *
 * The group is derived, never stored: an LR with no live chalan is a group
 * of one, and an LR on a different consignee of the same truck is separate.
 */
export interface PodGroup {
  /** "<chalanId>:<consigneeId>", or "lr:<lrId>" for an LR on no live chalan */
  key: string;
  /** every operational LR of the group, the LR itself included */
  lrIds: string[];
}

/** The group of each given LR. */
export async function podGroups(tx: Tx, firmId: string, lrIds: string[]): Promise<Map<string, PodGroup>> {
  const out = new Map<string, PodGroup>();
  if (!lrIds.length) return out;
  const [links, lrs] = await Promise.all([
    tx.chalanLr.findMany({
      where: { lrId: { in: lrIds }, chalan: { firmId, deletedAt: null, cancelledAt: null } },
      select: { lrId: true, chalanId: true },
    }),
    tx.lr.findMany({ where: { id: { in: lrIds }, firmId }, select: { id: true, consigneeId: true } }),
  ]);
  // an LR rides one live chalan
  const chalanOf = new Map(links.map((l) => [l.lrId, l.chalanId]));
  const consigneeOf = new Map(lrs.map((l) => [l.id, l.consigneeId]));
  const chalanIds = Array.from(new Set(links.map((l) => l.chalanId)));
  const members = chalanIds.length
    ? await tx.chalanLr.findMany({
        where: {
          chalanId: { in: chalanIds },
          lr: { firmId, deletedAt: null, lrType: { notIn: ["CANCELLED", "PAPER_CHANGE"] } },
        },
        select: { chalanId: true, lr: { select: { id: true, consigneeId: true } } },
      })
    : [];
  for (const id of lrIds) {
    const chalanId = chalanOf.get(id);
    const consigneeId = consigneeOf.get(id);
    if (!chalanId || !consigneeId) {
      out.set(id, { key: `lr:${id}`, lrIds: [id] });
      continue;
    }
    const ids = members
      .filter((m) => m.chalanId === chalanId && m.lr.consigneeId === consigneeId)
      .map((m) => m.lr.id);
    out.set(id, { key: `${chalanId}:${consigneeId}`, lrIds: ids.includes(id) ? ids : [...ids, id] });
  }
  return out;
}
