import { requireSession } from "@/lib/session";
import { authorize } from "@/lib/authz";
import { withTenant } from "@/lib/db";
import { compareLrNo, formatDate, istDayEnd, istDayStart } from "@/lib/utils";
import { resolveTrackingStatuses } from "@/lib/tracking";
import { InfoHint } from "@/components/ui/info-hint";
import { PaginationBar, parsePage } from "@/components/data/pagination-bar";
import { TrackingClient, type TrackingRow } from "@/components/pod/tracking-client";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
/** a date's IST calendar day as yyyy-mm-dd */
const istIso = (d: Date) => formatDate(d).split("/").reverse().join("-");
const uniq = (xs: string[]) => Array.from(new Set(xs.map((x) => x.trim()).filter(Boolean)));

/**
 * Full Vehicle Tracking — one line per final chalan and per broker slip,
 * dated on/after the firm's tracking start date. The daily status / remark
 * live on the document's tracking columns (written only by this module),
 * history in the audit log. Chalan / slip data is read, never changed.
 */
export default async function FullVehicleTrackingPage({
  searchParams,
}: {
  searchParams: Record<string, string | undefined>;
}) {
  const session = requireSession();
  await authorize(session, "pod", "view");
  const q = (k: string) => searchParams[k]?.trim() || "";
  const tab = q("tab") === "COMPLETED" ? "COMPLETED" : q("tab") === "ALL" ? "ALL" : "ACTIVE";
  const type = q("type") === "CHALAN" ? "CHALAN" : q("type") === "SLIP" ? "SLIP" : "ALL";
  const page = parsePage(searchParams.page);

  const data = await withTenant(session.tenantId, async (tx) => {
    const firm = await tx.firm.findUniqueOrThrow({ where: { id: session.firmId } });
    const startIso = firm.trackingStartDate ? istIso(firm.trackingStartDate) : "";
    // the trip's own date: tracking start date, then the user's period
    const fromIso = [startIso, q("date_from")].filter(Boolean).sort().pop() ?? "";
    const dateWhere = {
      ...(fromIso ? { gte: istDayStart(fromIso) } : {}),
      ...(q("date_to") ? { lte: istDayEnd(q("date_to")) } : {}),
    };
    const hasDate = Object.keys(dateWhere).length > 0;
    const tabWhere =
      tab === "ACTIVE"
        ? { trackingCompletedAt: null }
        : tab === "COMPLETED"
          ? { trackingCompletedAt: { not: null } }
          : {};

    const [chalans, slips] = await Promise.all([
      type === "SLIP"
        ? Promise.resolve([])
        : tx.chalan.findMany({
            // FY continuity: the start date bounds the list, not the year
            where: {
              firmId: session.firmId,
              deletedAt: null,
              cancelledAt: null,
              isFinal: true,
              ...(hasDate ? { chalanDate: dateWhere } : {}),
              ...tabWhere,
            },
            include: {
              lrs: {
                include: {
                  lr: {
                    select: {
                      id: true,
                      lrNo: true,
                      obdNo: true,
                      lrType: true,
                      deletedAt: true,
                      sourceCityId: true,
                      destCityId: true,
                      invoices: { select: { obdNo: true } },
                    },
                  },
                },
              },
            },
          }),
      type === "CHALAN"
        ? Promise.resolve([])
        : tx.brokerSlip.findMany({
            where: {
              firmId: session.firmId,
              deletedAt: null,
              ...(hasDate ? { slipDate: dateWhere } : {}),
              ...tabWhere,
            },
          }),
    ]);

    const vehicleIds = uniq([...chalans.map((c) => c.vehicleId), ...slips.map((s) => s.vehicleId ?? "")]);
    const partyIds = uniq([
      ...chalans.map((c) => c.brokerId),
      ...slips.flatMap((s) => [s.transporterId ?? "", s.ownerId ?? ""]),
    ]);
    const cityIds = uniq([
      ...chalans.flatMap((c) => c.lrs.flatMap((l) => [l.lr.sourceCityId, l.lr.destCityId])),
      ...slips.flatMap((s) => [s.loadStationId ?? "", s.destCityId ?? ""]),
    ]);
    const userIds = uniq([...chalans, ...slips].map((d) => d.trackingUpdatedById ?? ""));
    const [vehicles, parties, cities, users] = await Promise.all([
      tx.vehicle.findMany({ where: { id: { in: vehicleIds } }, select: { id: true, number: true } }),
      tx.party.findMany({ where: { id: { in: partyIds } }, select: { id: true, name: true } }),
      tx.city.findMany({ where: { id: { in: cityIds } }, select: { id: true, name: true } }),
      tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
    ]);
    const vehicleNo = new Map(vehicles.map((v) => [v.id, v.number]));
    const partyName = new Map(parties.map((p) => [p.id, p.name]));
    const cityName = new Map(cities.map((c) => [c.id, c.name]));
    const userName = new Map(users.map((u) => [u.id, u.name]));

    const tracking = (d: {
      trackingStatus: string | null;
      trackingRemark: string | null;
      trackingUpdatedAt: Date | null;
      trackingUpdatedById: string | null;
      trackingCompletedAt: Date | null;
    }) => ({
      status: d.trackingStatus,
      remark: d.trackingRemark ?? "",
      updatedAt: d.trackingUpdatedAt ? d.trackingUpdatedAt.toISOString() : null,
      updatedBy: d.trackingUpdatedById ? (userName.get(d.trackingUpdatedById) ?? "") : "",
      completedAt: d.trackingCompletedAt ? d.trackingCompletedAt.toISOString() : null,
    });

    const rows: TrackingRow[] = [
      ...chalans.map((c): TrackingRow => {
        const lrs = c.lrs
          .map((l) => l.lr)
          .filter((lr) => !lr.deletedAt && lr.lrType !== "CANCELLED" && lr.lrType !== "PAPER_CHANGE")
          .sort((a, b) => compareLrNo(a.lrNo, b.lrNo));
        const lrList = lrs.map((lr) => ({
          lrId: lr.id,
          lrNo: lr.lrNo,
          obd: uniq([lr.obdNo ?? "", ...lr.invoices.map((i) => i.obdNo ?? "")]).join(", "),
        }));
        return {
          type: "CHALAN",
          id: c.id,
          no: c.chalanNo,
          dateIso: c.chalanDate.toISOString(),
          lrs: lrList,
          transport: c.transportName || c.ownerName || "",
          broker: partyName.get(c.brokerId) ?? "",
          vehicle: vehicleNo.get(c.vehicleId) ?? "",
          obds: uniq(lrList.flatMap((l) => l.obd.split(", "))).join(", "),
          // the chalan's own from/to are rarely filled — its LRs carry the route
          pickup: uniq(lrs.map((lr) => cityName.get(lr.sourceCityId) ?? "")).join(", "),
          delivery: uniq(lrs.map((lr) => cityName.get(lr.destCityId) ?? "")).join(", "),
          ...tracking(c),
        };
      }),
      ...slips.map(
        (s): TrackingRow => ({
          type: "SLIP",
          id: s.id,
          no: s.slipNo,
          dateIso: s.slipDate.toISOString(),
          // a slip needs no LR / chalan; its own LR no. (if typed) stays searchable
          lrs: s.lrNo ? [{ lrNo: s.lrNo, obd: "" }] : [],
          transport: s.ownerName || (s.ownerId ? (partyName.get(s.ownerId) ?? "") : ""),
          broker: s.transporterId ? (partyName.get(s.transporterId) ?? "") : "",
          vehicle: s.vehicleId ? (vehicleNo.get(s.vehicleId) ?? "") : "",
          obds: "",
          pickup: s.loadStationId ? (cityName.get(s.loadStationId) ?? "") : "",
          delivery: s.destCityId ? (cityName.get(s.destCityId) ?? "") : "",
          ...tracking(s),
        })
      ),
    ];
    return { rows, statuses: resolveTrackingStatuses(firm.trackingStatuses), startIso };
  });

  // text searches (quick + advanced), case-insensitive "contains"
  const has = (hay: string, needle: string) => hay.toLowerCase().includes(needle.toLowerCase());
  const quick = q("q");
  const statusQ = q("status");
  const filtered = data.rows
    .filter(
      (r) =>
        !quick ||
        [r.no, r.vehicle, r.obds, r.transport, r.broker, r.pickup, r.delivery, r.status ?? "", ...r.lrs.map((l) => l.lrNo)].some(
          (v) => has(v, quick)
        )
    )
    .filter((r) => !q("chalan") || (r.type === "CHALAN" && has(r.no, q("chalan"))))
    .filter((r) => !q("slip") || (r.type === "SLIP" && has(r.no, q("slip"))))
    .filter((r) => !q("lr") || r.lrs.some((l) => has(l.lrNo, q("lr"))))
    .filter((r) => !q("vehicle") || has(r.vehicle, q("vehicle")))
    .filter((r) => !q("obd") || has(r.obds, q("obd")))
    .filter((r) => !q("transport") || has(r.transport, q("transport")))
    .filter((r) => !q("broker") || has(r.broker, q("broker")))
    .filter((r) => !q("pickup") || has(r.pickup, q("pickup")))
    .filter((r) => !q("delivery") || has(r.delivery, q("delivery")))
    .filter((r) => !statusQ || (statusQ === "__NONE__" ? !r.status : r.status === statusQ))
    // newest trip first; same day: higher number first
    .sort((a, b) => b.dateIso.localeCompare(a.dateIso) || compareLrNo(b.no, a.no));

  const lastPage = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, lastPage);
  const pageRows = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  return (
    <div className="space-y-4 p-4">
      <h1 className="page-title flex items-center gap-2">
        Full Vehicle Tracking
        <InfoHint>
          Every final chalan and every broker slip dated
          {data.startIso ? ` on or after ${formatDate(istDayStart(data.startIso))}` : ""} (tracking start date in
          Settings → Firm). Update each trip&apos;s status and remark in its row; &quot;Completed&quot; moves it to the
          Completed tab. Chalan and broker slip data is only read, never changed.
        </InfoHint>
      </h1>
      <TrackingClient
        rows={pageRows}
        allRows={filtered}
        total={filtered.length}
        startIndex={(current - 1) * PAGE_SIZE}
        statuses={data.statuses}
        tab={tab}
        type={type}
        canManageStatuses={session.role === "ADMIN" || session.role === "OWNER"}
      />
      <PaginationBar
        page={current}
        pageSize={PAGE_SIZE}
        total={filtered.length}
        basePath="/pod/tracking"
        searchParams={searchParams}
        hideSinglePage
      />
    </div>
  );
}
