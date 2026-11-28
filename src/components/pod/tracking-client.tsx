"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { FilterBar, type FilterDef } from "@/components/data/filter-bar";
import { ExportButton } from "@/components/data/export-button";
import { formatDate } from "@/lib/utils";
import {
  FIXED_TRACKING_STATUSES,
  TRACKING_COMPLETED,
  TRACKING_OTHER,
  type TrackingType,
} from "@/lib/tracking";
import {
  bulkSaveTracking,
  getTrackingHistory,
  saveTracking,
  saveTrackingStatuses,
  type TrackingHistoryEntry,
} from "@/app/(app)/pod/tracking/actions";

export interface TrackingRow {
  type: TrackingType;
  id: string;
  no: string;
  dateIso: string;
  /** chalan: its LRs; slip: its own LR no. if one was typed (search only) */
  lrs: { lrNo: string; obd: string; lrId?: string }[];
  transport: string;
  broker: string;
  vehicle: string;
  obds: string;
  pickup: string;
  delivery: string;
  status: string | null;
  remark: string;
  updatedAt: string | null;
  updatedBy: string;
  completedAt: string | null;
}

const TYPE_LABEL: Record<TrackingType, string> = { CHALAN: "Challan", SLIP: "Broker Slip" };
const ADVANCED_KEYS = ["chalan", "slip", "lr", "vehicle", "obd", "transport", "broker", "pickup", "delivery", "status"];

const istDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export function TrackingClient({
  rows,
  allRows,
  total,
  startIndex,
  statuses,
  tab,
  type,
  canManageStatuses,
}: {
  rows: TrackingRow[];
  /** every filtered trip — the export takes all of them, not one page */
  allRows: TrackingRow[];
  total: number;
  startIndex: number;
  statuses: string[];
  tab: "ACTIVE" | "COMPLETED" | "ALL";
  type: "ALL" | "CHALAN" | "SLIP";
  canManageStatuses: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [advanced, setAdvanced] = React.useState(() => ADVANCED_KEYS.some((k) => searchParams.get(k)));
  const [viewLrs, setViewLrs] = React.useState<TrackingRow | null>(null);
  const [history, setHistory] = React.useState<{ row: TrackingRow; entries: TrackingHistoryEntry[] | null } | null>(
    null
  );
  const [manageOpen, setManageOpen] = React.useState(false);

  // bulk update: ticked trips of this page ("TYPE:id")
  const { toast } = useToast();
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = React.useState("");
  const [bulkCustom, setBulkCustom] = React.useState("");
  const [bulkRemark, setBulkRemark] = React.useState("");
  const [bulkSaving, setBulkSaving] = React.useState(false);
  const pageKeys = React.useMemo(() => rows.map((r) => `${r.type}:${r.id}`), [rows]);
  // a new page / filter / refresh starts with nothing ticked
  React.useEffect(() => setPicked(new Set()), [pageKeys]);
  const allPicked = pageKeys.length > 0 && pageKeys.every((k) => picked.has(k));
  const togglePick = (key: string, on: boolean) =>
    setPicked((s) => {
      const next = new Set(s);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const runBulk = async () => {
    const status = bulkStatus === TRACKING_OTHER ? bulkCustom.trim() : bulkStatus;
    if (!status) {
      toast({ variant: "destructive", title: bulkStatus === TRACKING_OTHER ? "Type the custom status" : "Select a status" });
      return;
    }
    const items = rows.filter((r) => picked.has(`${r.type}:${r.id}`)).map((r) => ({ type: r.type, id: r.id }));
    setBulkSaving(true);
    try {
      const res = await bulkSaveTracking({ items, status, remark: bulkRemark.trim() || null });
      if (res.ok) {
        toast({
          title: `${res.count} trip${res.count === 1 ? "" : "s"} updated`,
          description: status === TRACKING_COMPLETED ? "Moved to Completed Tracking." : undefined,
        });
        setBulkStatus("");
        setBulkCustom("");
        setBulkRemark("");
        router.refresh();
      } else {
        toast({ variant: "destructive", title: "Bulk update failed", description: res.error });
      }
    } finally {
      setBulkSaving(false);
    }
  };

  const setParam = (key: string, value: string | null) => {
    const p = new URLSearchParams(searchParams.toString());
    if (value) p.set(key, value);
    else p.delete(key);
    p.delete("page");
    router.replace(`${pathname}?${p.toString()}`, { scroll: false });
  };

  const openHistory = async (row: TrackingRow) => {
    setHistory({ row, entries: null });
    const entries = await getTrackingHistory(row.type, row.id);
    setHistory((h) => (h && h.row.id === row.id ? { row, entries } : h));
  };

  const filters: FilterDef[] = [
    { type: "text", key: "q", label: "Search" },
    // the trip date (chalan / slip date) — always visible, IST days
    { type: "daterange", key: "date", label: "Date" },
    ...(advanced
      ? ([
          { type: "text", key: "chalan", label: "Challan No" },
          { type: "text", key: "slip", label: "Broker Slip No" },
          { type: "text", key: "lr", label: "LR No" },
          { type: "text", key: "vehicle", label: "Vehicle No" },
          { type: "text", key: "obd", label: "OBD No" },
          { type: "text", key: "transport", label: "Transport" },
          { type: "text", key: "broker", label: "Broker" },
          { type: "text", key: "pickup", label: "Pickup" },
          { type: "text", key: "delivery", label: "Delivery" },
          {
            type: "select",
            key: "status",
            label: "Status",
            options: [
              { value: "__NONE__", label: "Not tracked yet" },
              ...statuses.filter((s) => s !== TRACKING_OTHER).map((s) => ({ value: s, label: s })),
            ],
          },
        ] as FilterDef[])
      : []),
  ];

  const tabBtn = (value: string, label: string, current: string, key: string, dflt: string) => (
    <Button
      key={`${key}-${value}`}
      size="sm"
      variant={current === value ? "default" : "outline"}
      className="h-8"
      onClick={() => setParam(key, value === dflt ? null : value)}
    >
      {label}
    </Button>
  );

  const cell = "border px-2 py-1 align-top";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {tabBtn("ACTIVE", "Active Tracking", tab, "tab", "ACTIVE")}
        {tabBtn("COMPLETED", "Completed Tracking", tab, "tab", "ACTIVE")}
        {tabBtn("ALL", "All", tab, "tab", "ACTIVE")}
        <span className="mx-1 h-6 w-px bg-border" />
        {tabBtn("ALL", "All Tracking", type, "type", "ALL")}
        {tabBtn("CHALAN", "Challan Tracking", type, "type", "ALL")}
        {tabBtn("SLIP", "Broker Slip Tracking", type, "type", "ALL")}
        <span className="flex-1" />
        <Button size="sm" variant="outline" className="h-8" onClick={() => setAdvanced((a) => !a)}>
          {advanced ? "Hide Advanced Search" : "Advanced Search"}
        </Button>
        {canManageStatuses && (
          <Button size="sm" variant="outline" className="h-8" onClick={() => setManageOpen(true)}>
            Manage Statuses
          </Button>
        )}
        <ExportButton
          rows={allRows}
          fileName="full-vehicle-tracking"
          sheetName="Tracking"
          columns={[
            { header: "Type", accessor: (r) => TYPE_LABEL[r.type] },
            { header: "Challan / Slip No", key: "no" },
            { header: "Date", accessor: (r) => formatDate(r.dateIso) },
            { header: "LR Count", accessor: (r) => (r.type === "CHALAN" ? r.lrs.length : ""), numeric: true },
            { header: "LR Nos", accessor: (r) => (r.type === "CHALAN" ? r.lrs.map((l) => l.lrNo).join(", ") : "") },
            { header: "Transport", key: "transport" },
            { header: "Broker", key: "broker" },
            { header: "Vehicle No", key: "vehicle" },
            { header: "OBD No(s)", key: "obds" },
            { header: "Pickup", key: "pickup" },
            { header: "Delivery", key: "delivery" },
            { header: "Current Status", accessor: (r) => r.status ?? "Not tracked yet" },
            { header: "Remark", key: "remark" },
            { header: "Last Updated", accessor: (r) => (r.updatedAt ? istDateTime(r.updatedAt) : "") },
            { header: "Updated By", key: "updatedBy" },
            { header: "Completed At", accessor: (r) => (r.completedAt ? istDateTime(r.completedAt) : "") },
          ]}
          summary={[{ label: "Trips", value: allRows.length }]}
        />
      </div>
      <FilterBar filters={filters} />
      <div className="text-xs text-muted-foreground">{total} trip{total === 1 ? "" : "s"}</div>

      {/* bulk update — secondary to the per-row daily update */}
      {picked.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-primary/50 bg-primary/5 px-3 py-2">
          <span className="text-sm font-medium">{picked.size} selected — Bulk Update:</span>
          <select
            className="h-8 rounded-md border border-input bg-background px-1 text-xs"
            value={bulkStatus}
            onChange={(e) => setBulkStatus(e.target.value)}
          >
            <option value="">Select status...</option>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {s === TRACKING_OTHER ? "Other (type your own)" : s}
              </option>
            ))}
          </select>
          {bulkStatus === TRACKING_OTHER && (
            <Input
              className="h-8 w-[160px] text-xs"
              placeholder="Custom status"
              value={bulkCustom}
              onChange={(e) => setBulkCustom(e.target.value)}
              maxLength={60}
            />
          )}
          <Input
            className="h-8 w-[240px] text-xs"
            placeholder="Common remark (blank = keep each trip's own)"
            value={bulkRemark}
            onChange={(e) => setBulkRemark(e.target.value)}
            maxLength={500}
          />
          <Button size="sm" className="h-8" disabled={bulkSaving} onClick={() => void runBulk()}>
            {bulkSaving ? "Updating..." : `Update ${picked.size} trip${picked.size === 1 ? "" : "s"}`}
          </Button>
          <Button size="sm" variant="ghost" className="h-8" onClick={() => setPicked(new Set())}>
            Clear selection
          </Button>
        </div>
      )}

      <div className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-[1500px] border-collapse text-xs">
          <thead>
            <tr>
              <th className={`${cell} bg-muted/60`}>
                <input
                  type="checkbox"
                  aria-label="Select all trips on this page"
                  checked={allPicked}
                  onChange={(e) => setPicked(e.target.checked ? new Set(pageKeys) : new Set())}
                />
              </th>
              {[
                "Sr.",
                "Type",
                "Challan / Slip No",
                "Date",
                "LRs",
                "Transport",
                "Broker",
                "Vehicle No",
                "OBD No(s)",
                "Pickup",
                "Delivery",
                "Current Status",
                "Remark",
                "Last Updated",
                "Actions",
              ].map((h) => (
                <th key={h} className={`${cell} whitespace-nowrap bg-muted/60 text-left font-semibold`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <TrackingRowView
                // a saved row remounts on its fresh data
                key={`${r.type}:${r.id}:${r.updatedAt ?? ""}`}
                row={r}
                index={startIndex + i + 1}
                statuses={statuses}
                picked={picked.has(`${r.type}:${r.id}`)}
                onPick={(on) => togglePick(`${r.type}:${r.id}`, on)}
                onViewLrs={() => setViewLrs(r)}
                onHistory={() => void openHistory(r)}
                onSaved={() => router.refresh()}
              />
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={16} className={`${cell} py-6 text-center text-muted-foreground`}>
                  No trips match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* View All: a chalan's LRs and their OBD numbers */}
      <Dialog open={!!viewLrs} onOpenChange={(o) => !o && setViewLrs(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Challan {viewLrs?.no} — LRs</DialogTitle>
          </DialogHeader>
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                <th className="border px-2 py-1 text-left">LR No</th>
                <th className="border px-2 py-1 text-left">OBD No</th>
              </tr>
            </thead>
            <tbody>
              {viewLrs?.lrs.map((l) => (
                <tr key={l.lrNo}>
                  <td className="border px-2 py-1">
                    {l.lrId ? (
                      <a
                        className="text-primary hover:underline"
                        href={`/print/lr/${l.lrId}`}
                        target="_blank"
                        rel="noreferrer"
                        title="Open LR print preview"
                      >
                        {l.lrNo}
                      </a>
                    ) : (
                      l.lrNo
                    )}
                  </td>
                  <td className="border px-2 py-1">{l.obd || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </DialogContent>
      </Dialog>

      {/* History: every update, newest first */}
      <Dialog open={!!history} onOpenChange={(o) => !o && setHistory(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              History — {history ? `${TYPE_LABEL[history.row.type]} ${history.row.no}` : ""}
            </DialogTitle>
          </DialogHeader>
          {!history?.entries ? (
            <div className="p-4 text-sm text-muted-foreground">Loading...</div>
          ) : !history.entries.length ? (
            <div className="p-4 text-sm text-muted-foreground">No updates yet.</div>
          ) : (
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr>
                  {["Date & Time", "By", "Previous Status", "New Status", "Previous Remark", "New Remark", ""].map((h) => (
                    <th key={h} className="border bg-muted/60 px-2 py-1 text-left">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {history.entries.map((e, i) => (
                  <tr key={i}>
                    <td className="whitespace-nowrap border px-2 py-1">{istDateTime(e.at)}</td>
                    <td className="border px-2 py-1">{e.by}</td>
                    <td className="border px-2 py-1">{e.prevStatus || "—"}</td>
                    <td className="border px-2 py-1 font-medium">{e.newStatus}</td>
                    <td className="border px-2 py-1">{e.prevRemark}</td>
                    <td className="border px-2 py-1">{e.newRemark}</td>
                    <td className="border px-2 py-1">{e.note && <Badge variant="secondary">{e.note}</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </DialogContent>
      </Dialog>

      {canManageStatuses && (
        <ManageStatusesDialog
          open={manageOpen}
          onOpenChange={setManageOpen}
          statuses={statuses}
          onSaved={() => router.refresh()}
        />
      )}
    </div>
  );
}

/** One trip: its own status dropdown, remark box and Save. */
function TrackingRowView({
  row,
  index,
  statuses,
  picked,
  onPick,
  onViewLrs,
  onHistory,
  onSaved,
}: {
  row: TrackingRow;
  index: number;
  statuses: string[];
  picked: boolean;
  onPick: (on: boolean) => void;
  onViewLrs: () => void;
  onHistory: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  // a custom (Other) or since-deleted status still shows as the current value
  const options = row.status && !statuses.includes(row.status) ? [row.status, ...statuses] : statuses;
  const [status, setStatus] = React.useState(row.status ?? "");
  const [custom, setCustom] = React.useState("");
  const [remark, setRemark] = React.useState(row.remark);
  const [saving, setSaving] = React.useState(false);
  const completed = !!row.completedAt;

  const finalStatus = status === TRACKING_OTHER ? custom.trim() : status;
  const changed = finalStatus !== (row.status ?? "") || remark.trim() !== row.remark;

  const save = async () => {
    if (!finalStatus) {
      toast({ variant: "destructive", title: status === TRACKING_OTHER ? "Type the custom status" : "Select a status" });
      return;
    }
    setSaving(true);
    try {
      const res = await saveTracking({
        type: row.type,
        id: row.id,
        status: finalStatus,
        remark: remark.trim() || null,
        expectedUpdatedAt: row.updatedAt,
      });
      if (res.ok) {
        toast({
          title: `${TYPE_LABEL[row.type]} ${row.no} updated`,
          description:
            finalStatus === TRACKING_COMPLETED
              ? "Moved to Completed Tracking."
              : completed
                ? "Reopened — back in Active Tracking."
                : undefined,
        });
        onSaved();
      } else {
        toast({ variant: "destructive", title: "Not saved", description: res.error });
      }
    } finally {
      setSaving(false);
    }
  };

  const cell = "border px-2 py-1 align-top";
  return (
    <tr className={completed ? "bg-muted/30" : undefined}>
      <td className={cell}>
        <input
          type="checkbox"
          aria-label={`Select ${TYPE_LABEL[row.type]} ${row.no}`}
          checked={picked}
          onChange={(e) => onPick(e.target.checked)}
        />
      </td>
      <td className={cell}>{index}</td>
      <td className={cell}>
        <Badge variant={row.type === "CHALAN" ? "default" : "secondary"} className="whitespace-nowrap">
          {TYPE_LABEL[row.type]}
        </Badge>
      </td>
      <td className={`${cell} font-medium`}>
        {/* the print preview, not the edit form */}
        <a
          className="text-primary hover:underline"
          href={row.type === "CHALAN" ? `/print/chalan/${row.id}` : `/print/broker-slip/${row.id}`}
          target="_blank"
          rel="noreferrer"
          title="Open print preview"
        >
          {row.no}
        </a>
      </td>
      <td className={`${cell} whitespace-nowrap`}>{formatDate(row.dateIso)}</td>
      <td className={`${cell} whitespace-nowrap`}>
        {row.type === "CHALAN" && (
          <button type="button" className="text-primary hover:underline" onClick={onViewLrs}>
            {row.lrs.length} · View All
          </button>
        )}
      </td>
      <td className={cell}>{row.transport}</td>
      <td className={cell}>{row.broker}</td>
      <td className={`${cell} whitespace-nowrap`}>{row.vehicle}</td>
      <td className={`${cell} max-w-[10rem] break-words`}>{row.obds}</td>
      <td className={cell}>{row.pickup}</td>
      <td className={cell}>{row.delivery}</td>
      <td className={`${cell} min-w-[11rem]`}>
        <select
          className="h-8 w-full rounded-md border border-input bg-background px-1 text-xs"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{completed ? "Choose a status to reopen..." : "Not tracked yet"}</option>
          {options.map((s) => (
            <option key={s} value={s}>
              {s === TRACKING_OTHER ? "Other (type your own)" : s}
            </option>
          ))}
        </select>
        {status === TRACKING_OTHER && (
          <Input
            className="mt-1 h-8 text-xs"
            placeholder="Custom status"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            maxLength={60}
          />
        )}
      </td>
      <td className={`${cell} min-w-[13rem]`}>
        <Input className="h-8 text-xs" value={remark} onChange={(e) => setRemark(e.target.value)} maxLength={500} />
      </td>
      <td className={`${cell} whitespace-nowrap`}>
        {row.updatedAt ? (
          <>
            {istDateTime(row.updatedAt)}
            {row.updatedBy && <div className="text-muted-foreground">{row.updatedBy}</div>}
            {row.completedAt && <div className="text-muted-foreground">Completed {istDateTime(row.completedAt)}</div>}
          </>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className={`${cell} whitespace-nowrap`}>
        <div className="flex gap-1">
          <Button size="sm" className="h-7" disabled={saving || !changed} onClick={() => void save()}>
            {saving ? "Saving..." : "Save"}
          </Button>
          {completed && status === TRACKING_COMPLETED && (
            <Button size="sm" variant="outline" className="h-7" onClick={() => setStatus("")}>
              Reopen
            </Button>
          )}
          <Button size="sm" variant="ghost" className="h-7" onClick={onHistory}>
            History
          </Button>
        </div>
      </td>
    </tr>
  );
}

/** Admin / Owner: add, rename, delete statuses (Other and Completed are fixed). */
function ManageStatusesDialog({
  open,
  onOpenChange,
  statuses,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  statuses: string[];
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const editable = React.useMemo(() => statuses.filter((s) => !FIXED_TRACKING_STATUSES.includes(s)), [statuses]);
  // `from` = the saved name (null for a new one), so a rename can carry trips along
  const [items, setItems] = React.useState<{ from: string | null; name: string }[]>([]);
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => {
    if (open) setItems(editable.map((s) => ({ from: s, name: s })));
  }, [open, editable]);

  const move = (i: number, d: -1 | 1) =>
    setItems((xs) => {
      const j = i + d;
      if (j < 0 || j >= xs.length) return xs;
      const next = [...xs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const save = async () => {
    const list = items.map((x) => x.name.trim()).filter(Boolean);
    const renames = items
      .filter((x) => x.from && x.name.trim() && x.name.trim() !== x.from)
      .map((x) => ({ from: x.from as string, to: x.name.trim() }));
    setSaving(true);
    try {
      const res = await saveTrackingStatuses({ list, renames });
      if (res.ok) {
        toast({ title: "Status list saved" });
        onOpenChange(false);
        onSaved();
      } else {
        toast({ variant: "destructive", title: "Not saved", description: res.error });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Manage Statuses</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          Renaming a status also renames it on active trips (history keeps the old name). Deleting only removes it
          from the list — trips already showing it keep it. &quot;Other&quot; and &quot;Completed&quot; are fixed.
        </p>
        <div className="space-y-1.5">
          {items.map((x, i) => (
            <div key={i} className="flex items-center gap-1">
              <Input
                className="h-8 text-sm"
                value={x.name}
                onChange={(e) => setItems((xs) => xs.map((y, k) => (k === i ? { ...y, name: e.target.value } : y)))}
                maxLength={60}
              />
              <Button size="sm" variant="ghost" className="h-8 px-2" onClick={() => move(i, -1)} aria-label="Move up">
                ↑
              </Button>
              <Button size="sm" variant="ghost" className="h-8 px-2" onClick={() => move(i, 1)} aria-label="Move down">
                ↓
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-8 px-2 text-destructive"
                onClick={() => setItems((xs) => xs.filter((_, k) => k !== i))}
              >
                Delete
              </Button>
            </div>
          ))}
          {FIXED_TRACKING_STATUSES.map((s) => (
            <div key={s} className="flex h-8 items-center rounded-md border bg-muted/40 px-3 text-sm text-muted-foreground">
              {s} (fixed)
            </div>
          ))}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="outline" onClick={() => setItems((xs) => [...xs, { from: null, name: "" }])}>
            + Add Status
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
