// @ts-nocheck
import { useState, useEffect } from "react";
import { useCreateDebitNote, useGetDebitNote, useListParties, useListStockItems, getListDebitNotesQueryKey, customFetch, useListLedgers } from "@workspace/api-client-react";
import { useStockAvailability } from "@/hooks/use-stock-availability";
import { useFetch } from "@/hooks/use-fetch";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useParams } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PartySelect } from "@/components/party-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { formatCurrency, today, GST_RATES } from "@/lib/format";
import { Plus, Trash2, ArrowLeft, Printer, Lock, AlertTriangle } from "lucide-react";
import { getGstRateForDate, computeInvoice } from "../../lib/gst";
import { validateDecimalInput } from "@/lib/utils";

import { UnitSelect } from "@/components/unit-select";
import { useToast } from "@/hooks/use-toast";
import { OtherChargesSection, type OtherCharge } from "@/components/other-charges-section";

interface NoteItem {
  stockItemId?: number;
  batchId?: number;
  itemName: string;
  hsnCode: string;
  quantity: number | string;
  unit: string;
  rate: number | string;
  discountPct: number | string;
  gstPct: number | string;
  gstLocked: boolean;
  gstInclusive: boolean;
  discountAmount: number;
  taxableAmount: number;
  gstAmount: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  isDecimalApplicable?: boolean;
  decimalPlaces?: number;
}

function calcItem(item: Partial<NoteItem>, isInterstate: boolean): NoteItem {
  const qty = Number(item.quantity) || 0;
  const rate = Number(item.rate) || 0;
  const discPct = Number(item.discountPct) || 0;
  const gstPct = Number(item.gstPct) || 0;
  const gstInclusive = item.gstInclusive ?? false;
  
  const baseRate = (gstInclusive && gstPct > 0) ? Number((rate / (1 + gstPct / 100)).toFixed(2)) : rate;
  const subtotal = qty * baseRate;
  const discountAmount = subtotal * (discPct / 100);
  const taxable = subtotal - discountAmount;
  const gstAmount = taxable * (gstPct / 100);
  
  const cgst = isInterstate ? 0 : gstAmount / 2;
  const sgst = isInterstate ? 0 : gstAmount / 2;
  const igst = isInterstate ? gstAmount : 0;
  const total = taxable + gstAmount;

  const isDec = item.isDecimalApplicable !== undefined
    ? (item.isDecimalApplicable === true || (item.isDecimalApplicable as any) === "true" || (item.isDecimalApplicable as any) === 1)
    : true;
  const decPlaces = item.decimalPlaces !== undefined ? Number(item.decimalPlaces) : 2;

  return {
    stockItemId: item.stockItemId,
    batchId: item.batchId,
    itemName: item.itemName || "",
    hsnCode: item.hsnCode || "",
    quantity: typeof item.quantity === 'string' && item.quantity.endsWith('.') ? item.quantity : qty,
    unit: item.unit || "pcs",
    rate: typeof item.rate === 'string' && item.rate.endsWith('.') ? item.rate : rate,
    discountPct: typeof item.discountPct === 'string' && item.discountPct.endsWith('.') ? item.discountPct : discPct,
    gstPct,
    gstLocked: item.gstLocked || false,
    gstInclusive,
    discountAmount,
    taxableAmount: taxable,
    gstAmount,
    cgst,
    sgst,
    igst,
    total,
    isDecimalApplicable: isDec,
    decimalPlaces: decPlaces,
  };
}

function GstToggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex rounded overflow-hidden border text-xs font-medium">
      <button type="button" onClick={() => onChange(false)}
        className={`px-1.5 py-0.5 transition-colors ${!value ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted"}`}>
        Ex
      </button>
      <button type="button" onClick={() => onChange(true)}
        className={`px-1.5 py-0.5 border-l transition-colors ${value ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted"}`}>
        In
      </button>
    </div>
  );
}

export default function DebitNoteForm() {
  const [, setLocation] = useLocation();
  const params = useParams<{ id: string }>();
  const isEdit = !!(params?.id);
  const editId = isEdit ? Number(params.id) : undefined;

  const { toast } = useToast();
  const queryClient = useQueryClient();
  const createMutation = useCreateDebitNote();
  const { data: parties = [] } = useListParties();
  const { data: stockItems = [] } = useListStockItems({});
  const stockAvail = useStockAvailability();
  const { data: batches = [] } = useFetch<any[]>("/api/stock-batches");
  const { data: existing } = useGetDebitNote(editId!, { query: { enabled: isEdit } });
  const { data: ledgers = [] } = useListLedgers();

  const [partyId, setPartyId] = useState<number | undefined>();
  const selectedParty = (parties as any[]).find((p: any) => p.id === partyId);
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState("");
  const [isInterstate, setIsInterstate] = useState(false);
  const [items, setItems] = useState<NoteItem[]>([calcItem({ itemName: "", unit: "pcs", quantity: 0, rate: 0, gstPct: 0, gstLocked: false, gstInclusive: false }, false)]);
  const [charges, setCharges] = useState<OtherCharge[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (isEdit || parties.length === 0) return;
    const searchParams = new URLSearchParams(window.location.search);
    const qsPartyId = searchParams.get("partyId");
    const amount = searchParams.get("interestAmount");
    const qsReason = searchParams.get("reason");

    if (qsPartyId && !partyId) {
      const party = (parties as any[]).find((p: any) => p.id === Number(qsPartyId));
      if (party) setPartyId(party.id);
    }

    if (qsReason && !reason) {
      setReason(qsReason === "interest" ? "Interest charged on overdue balance" : qsReason);
    }

    if (amount && items.length === 1 && items[0].itemName === "") {
      const rate = Number(amount);
      const isInter = selectedParty?.isOutOfState === "true" || selectedParty?.isOutOfState === true;
      setItems([calcItem({
        itemName: "Interest Charges",
        unit: "n/a",
        quantity: 1,
        rate,
      }, isInter)]);
    }
  }, [parties, isEdit, selectedParty]);

  useEffect(() => {
    if (!existing || !isEdit) return;
    const n = existing as any;
    if (n.partyId) setPartyId(n.partyId);
    if (n.date) setDate(n.date);
    setReason(n.reason || "");
    const interstate = n.isInterstate === "true" || n.isInterstate === true;
    setIsInterstate(interstate);
    if (n.items?.length) {
      setItems(n.items.map((i: any) => {
        const si = (stockItems as any[]).find((s: any) => s.id === Number(i.stockItemId));
        const isDec = si?.isDecimalApplicable !== undefined
          ? (si.isDecimalApplicable === true || si.isDecimalApplicable === "true" || si.isDecimalApplicable === 1)
          : (i.isDecimalApplicable !== undefined ? (i.isDecimalApplicable === true || i.isDecimalApplicable === "true" || i.isDecimalApplicable === 1) : true);
        const decPlaces = Number(si?.decimalPlaces ?? i.decimalPlaces ?? 2);
        return calcItem({
          stockItemId: i.stockItemId,
          batchId: i.batchId ? Number(i.batchId) : undefined,
          itemName: i.itemName,
          hsnCode: i.hsnCode || "",
          quantity: Number(i.quantity),
          unit: i.unit,
          rate: Number(i.rate),
          discountPct: Number(i.discountPct) || 0,
          gstPct: Number(i.gstPct) || 0,
          gstLocked: !!i.stockItemId,
          gstInclusive: i.gstInclusive === true || i.gstInclusive === "true",
          isTaxLiability: i.isTaxLiability,
          isDecimalApplicable: isDec,
          decimalPlaces: decPlaces,
        }, interstate);
      }));
    }
    if (n.otherCharges) {
      try { setCharges(JSON.parse(n.otherCharges)); } catch { setCharges([]); }
    }
  }, [existing]);

  useEffect(() => {
    if (!stockItems || (stockItems as any[]).length === 0) return;
    setItems(prev => {
      let changed = false;
      const updated = prev.map(item => {
        if (!item.stockItemId) return item;
        const si = (stockItems as any[]).find((s: any) => s.id === item.stockItemId);
        if (si) {
          const isDec = si.isDecimalApplicable !== undefined
            ? (si.isDecimalApplicable === true || si.isDecimalApplicable === "true" || si.isDecimalApplicable === 1)
            : true;
          const decPlaces = Number(si.decimalPlaces ?? 2);
          if (item.isDecimalApplicable !== isDec || item.decimalPlaces !== decPlaces) {
            changed = true;
            let qty = item.quantity;
            if (!isDec && Number(qty) % 1 !== 0) {
              qty = Math.round(Number(qty)) || 1;
            }
            return { ...item, quantity: qty, isDecimalApplicable: isDec, decimalPlaces: decPlaces };
          }
        }
        return item;
      });
      return changed ? updated : prev;
    });
  }, [stockItems]);

  useEffect(() => {
    if (selectedParty) {
      const interstate = selectedParty.isOutOfState === "true" || selectedParty.isOutOfState === true;
      setIsInterstate(interstate);
      setItems(prev => prev.map(it => calcItem(it, interstate)));
    }
  }, [partyId]);

  const indirectLedgers = ledgers.filter((l: any) => {
    const g = (l.group || "").toLowerCase();
    return g.includes("expense") || g.includes("income");
  });
  const enrichedCharges = charges.map(c => {
    const ledger = indirectLedgers.find(l => l.id === c.ledgerId);
    return {
      ...c,
      gstCalculationMethod: ledger?.gstCalculationMethod || c.gstCalculationMethod || "none",
      gstRate: ledger?.gstRate !== undefined && ledger?.gstRate !== null ? Number(ledger.gstRate) : (c.gstRate || 0)
    };
  });

  const { items: computedItems, totals: cTotals } = computeInvoice(items, enrichedCharges, isInterstate);
  const totals = {
    taxable: cTotals.taxable,
    cgst: cTotals.cgst,
    sgst: cTotals.sgst,
    igst: cTotals.igst,
    grand: cTotals.grand - cTotals.chargesTotal,
  };

  const chargesTotal = charges.reduce((s, c) => s + ((c.type ?? "add") === "deduct" ? -(Number(c.amount) || 0) : (Number(c.amount) || 0)), 0);
  const grandTotal = totals.grand + chargesTotal;

  const updateItem = (index: number, field: keyof NoteItem, value: any) => {
    setItems(prev => {
      const u = [...prev];
      const isDec = u[index].isDecimalApplicable !== undefined
        ? (u[index].isDecimalApplicable === true || (u[index].isDecimalApplicable as any) === "true" || (u[index].isDecimalApplicable as any) === 1)
        : true;
      const decPlaces = Number(u[index].decimalPlaces ?? 2);
      if (field === 'quantity' && typeof value === 'string') {
        if (!validateDecimalInput(value, isDec, decPlaces)) return prev;
      }
      u[index] = calcItem({ ...u[index], [field]: value }, isInterstate);
      return u;
    });
  };

  const selectStock = (index: number, id: string) => {
    const si = (stockItems as any[]).find((s: any) => s.id === Number(id));
    if (si) {
      const gstPct = si.gstApplicable === "true" || si.gstApplicable === true ? getGstRateForDate(si, date) : 0;
      const isDec = si.isDecimalApplicable !== undefined
        ? (si.isDecimalApplicable === true || si.isDecimalApplicable === "true" || si.isDecimalApplicable === 1)
        : true;
      const decPlaces = Number(si.decimalPlaces ?? 2);
      setItems(prev => {
        const u = [...prev];
        let currentQty = u[index].quantity;
        if (!isDec && Number(currentQty) % 1 !== 0) {
          currentQty = Math.round(Number(currentQty)) || 1;
        }
        u[index] = calcItem({
          ...u[index],
          stockItemId: si.id,
          batchId: si.batchId ? Number(si.batchId) : undefined,
          itemName: si.name,
          hsnCode: si.hsnCode || "",
          unit: si.unit,
          rate: si.purchaseRate,
          gstPct,
          quantity: si.unit === "n/a" ? 1 : currentQty,
          gstLocked: true,
          isDecimalApplicable: isDec,
          decimalPlaces: decPlaces,
        }, isInterstate);
        return u;
      });
    }
  };

  const validate = () => {
    const e: Record<string, string> = {};
    if (!partyId) e.party = "Supplier is required";
    if (items.length === 0) e.items = "Add at least one item";
    if (items.some(i => !i.itemName)) e.items = "All items must have a name";
    for (let i = 0; i < items.length; i++) {
      if (items[i].isDecimalApplicable === false && Number(items[i].quantity) % 1 !== 0) {
        e.items = `Row ${i + 1}: Decimal quantity is not allowed for "${items[i].itemName}"`;
        break;
      }
    }
    return e;
  };

  const handleSave = async (afterSave?: (note: any) => void) => {
    const errs = validate();
    if (Object.keys(errs).length > 0) { setErrors(errs); return; }
    setIsSaving(true);
    const payload = {
      date, partyId, partyName: selectedParty?.name || "",
      reason, amount: grandTotal,
      items: computedItems,
      totalTaxable: totals.taxable, totalCgst: totals.cgst,
      totalSgst: totals.sgst, totalIgst: totals.igst, isInterstate,
      otherCharges: charges.length > 0 ? JSON.stringify(charges) : null,
    };
    try {
      let saved: any;
      if (isEdit) {
        saved = await customFetch(`/api/debit-notes/${editId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        toast({ title: "Debit note updated" });
      } else {
        saved = await createMutation.mutateAsync({ data: payload as any });
        toast({ title: "Debit note created", description: "Stock has been updated (removed from inventory)" });
      }
      queryClient.invalidateQueries({ queryKey: getListDebitNotesQueryKey() });
      if (afterSave) afterSave(saved);
      else setLocation("/accounts/debit-notes");
    } catch (err: any) {
      const msg = err?.data?.error || "Failed to save";
      toast({ title: "Error", description: msg, variant: "destructive" });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await handleSave();
  };

  const handleSaveAndPrint = async () => {
    await handleSave((saved: any) => {
      const id = saved?.id || editId;
      if (id) setLocation(`/accounts/debit-notes/${id}?print=1`);
      else setLocation("/accounts/debit-notes");
    });
  };

  const blankItem = () => calcItem({ itemName: "", unit: "pcs", quantity: 0, rate: 0, gstPct: 0, gstLocked: false, gstInclusive: false }, isInterstate);

  // Re-calculate GST rates if invoice date changes
  useEffect(() => {
    if (items.some(it => it.stockItemId)) {
      setItems(prev => prev.map(it => {
        if (!it.stockItemId) return it;
        const si = (stockItems as any[] || []).find(s => s.id === it.stockItemId);
        if (!si) return it;
        const gstPct = si.gstApplicable === "true" || si.gstApplicable === true ? getGstRateForDate(si, date) : 0;
        return calcItem({ ...it, gstPct }, isInterstate);
      }));
    }
  }, [date, stockItems, isInterstate]);

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex items-center gap-3">
        <Button type="button" variant="ghost" size="sm" onClick={() => window.history.back()}><ArrowLeft className="h-4 w-4 mr-2" />Back</Button>
        <h1 className="text-xl font-bold">{isEdit ? "Edit Debit Note" : "New Debit Note"}</h1>
        <span className="text-sm text-muted-foreground">(Purchase Return — stock decreases)</span>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <Card className="xl:col-span-2">
          <CardContent className="p-4 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label>Supplier *</Label>
                <PartySelect
                  value={partyId}
                  onChange={v => { setPartyId(v); setErrors(p => { const n = { ...p }; delete n.party; return n; }); }}
                  parties={parties as any[]}
                  placeholder="Select supplier"
                  hasError={!!errors.party}
                />
                {errors.party && <p className="text-xs text-destructive">{errors.party}</p>}
              </div>
              <div className="space-y-1">
                <Label>Date</Label>
                <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label>Reason</Label>
                <Textarea value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Goods returned to supplier, quality issue..." rows={2} className={errors.reason ? "border-destructive" : ""} />
                {errors.reason && <p className="text-xs text-destructive">{errors.reason}</p>}
              </div>
            </div>

            {isInterstate && <div className="text-xs text-amber-600 font-medium bg-amber-50 px-3 py-2 rounded">Interstate supplier — IGST will apply</div>}

            {errors.items && <p className="text-xs text-destructive">{errors.items}</p>}

            {/* Mobile & Tablet card layout */}
            <div className="lg:hidden space-y-3">
              {computedItems.map((item, i) => (
                <div key={i} className="border rounded-lg p-3 space-y-3 bg-card shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-muted-foreground">Item {i + 1}</span>
                    <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-destructive shrink-0" onClick={() => setItems(prev => prev.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
                  </div>
                  <Select onValueChange={v => selectStock(i, v)}>
                    <SelectTrigger className="h-10 text-sm w-full"><SelectValue placeholder="Select item" /></SelectTrigger>
                    <SelectContent>
                      {(stockItems as any[]).map((s: any) => {
                        const phys = stockAvail[s.id]?.physicalStock ?? s.physicalStock ?? 0;
                        return (
                          <SelectItem key={s.id} value={String(s.id)}>
                            <div className="flex items-center justify-between gap-3 w-full">
                              <span className="font-medium">{s.name}</span>
                              <span className={`text-xs px-2 py-0.5 rounded-full font-medium shrink-0 ${
                                Number(phys) < 0
                                  ? "text-red-700 bg-red-100 dark:text-red-400 dark:bg-red-950/40"
                                  : Number(phys) === 0
                                  ? "text-amber-700 bg-amber-100 dark:text-amber-400 dark:bg-amber-950/40"
                                  : "text-emerald-700 bg-emerald-100 dark:text-emerald-400 dark:bg-emerald-950/40"
                              }`}>
                                Stock: {phys} {s.unit || ""}
                              </span>
                            </div>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                  {!item.stockItemId && <Input className="h-10 text-sm" placeholder="Item name *" value={item.itemName} onChange={e => updateItem(i, "itemName", e.target.value)} />}
                  {item.stockItemId && <div className="text-sm text-muted-foreground px-1 -mt-1">{item.itemName}</div>}
                  {item.stockItemId && stockAvail[item.stockItemId] && (
                    <p className="text-xs px-1 -mt-1">
                      <span className="text-muted-foreground">Phys: {stockAvail[item.stockItemId].physicalStock}</span>
                      {" · "}
                      <span className={stockAvail[item.stockItemId].availableStock < 0 ? "text-red-600 font-medium" : stockAvail[item.stockItemId].availableStock === 0 ? "text-amber-600 font-medium" : "text-green-600 font-medium"}>
                        Avail: {stockAvail[item.stockItemId].availableStock}
                      </span>
                      {` ${item.unit}`}
                    </p>
                  )}
                  {item.stockItemId && (
                    <div className="flex items-center gap-1.5 mt-1">
                      <span className="text-xs text-muted-foreground shrink-0">Batch:</span>
                      <Select value={item.batchId ? String(item.batchId) : "none"} onValueChange={v => updateItem(i, "batchId", v === "none" ? undefined : Number(v))}>
                        <SelectTrigger className="h-8 text-xs flex-1"><SelectValue placeholder="— none —" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">— none —{item.stockItemId && stockAvail[item.stockItemId] ? ` · avail: ${stockAvail[item.stockItemId].unbatchedAvailable}` : ""}</SelectItem>
                          {(batches as any[]).filter((b: any) => !item.stockItemId || b.items?.some((bi: any) => bi.id === item.stockItemId)).map((b: any) => {
                            const avail = Number(b.physicalStock) - Number(b.reservedStock);
                            const isDefault = b.items?.some((bi: any) => bi.id === item.stockItemId);
                            return <SelectItem key={b.id} value={String(b.id)}>{b.name}{isDefault ? " (default)" : ""} · avail: {avail}</SelectItem>;
                          })}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Qty</Label>
                      <Input className="h-10 text-base px-2.5 tabular-nums" type="number" inputMode={item.isDecimalApplicable === false ? "numeric" : "decimal"} min="0" step={item.isDecimalApplicable === false ? "1" : "any"} value={item.quantity || ""} disabled={item.unit === "n/a"} onChange={e => updateItem(i, "quantity", e.target.value)} placeholder="0" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Unit</Label>
                      {item.stockItemId ? (
                        <div className="h-10 flex items-center gap-1.5 px-2 bg-muted rounded-md border text-sm text-muted-foreground"><Lock className="h-3 w-3 shrink-0" />{item.unit}</div>
                      ) : (
                        <UnitSelect value={item.unit} onChange={v => updateItem(i, "unit", v)} className="h-10" />
                      )}
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Rate</Label>
                      <Input className="h-10 text-base px-2.5 tabular-nums" type="number" inputMode="decimal" min="0" step="any" value={item.rate || ""} onChange={e => updateItem(i, "rate", e.target.value)} placeholder="0.00" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">GST Type</Label>
                      <div className="flex rounded overflow-hidden border text-[11px] font-medium h-10">
                        <button type="button" onClick={() => updateItem(i, "gstInclusive", false)}
                          className={`flex-1 transition-colors ${!item.gstInclusive ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground"}`}>Ex</button>
                        <button type="button" onClick={() => updateItem(i, "gstInclusive", true)}
                          className={`flex-1 border-l transition-colors ${item.gstInclusive ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground"}`}>In</button>
                      </div>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground flex items-center gap-1">GST% {item.gstLocked && <Lock className="h-3 w-3 text-muted-foreground" />}</Label>
                      <Select value={String(item.gstPct)} onValueChange={v => updateItem(i, "gstPct", v)} disabled={item.gstLocked}>
                        <SelectTrigger className="h-10 text-sm"><SelectValue /></SelectTrigger>
                        <SelectContent>{GST_RATES.map(r => <SelectItem key={r} value={String(r)}>{r}%</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1 flex items-end justify-end">
                      <div>
                        <Label className="text-xs text-muted-foreground">Total</Label>
                        <div className="h-10 flex items-center justify-end font-bold text-base">{formatCurrency(item.baseAmount + (item.baseAmount * (Number(item.gstPct) || 0) / 100))}</div>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
              <Button type="button" variant="outline" className="w-full h-10" onClick={() => setItems(prev => [...prev, blankItem()])}><Plus className="h-4 w-4 mr-2" />Add Item</Button>
            </div>

            {/* Desktop & Landscape Tablet table layout */}
            <div className="hidden lg:block overflow-x-auto">
              <Table className="min-w-[820px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="min-w-[200px]">Item</TableHead>
                    <TableHead className="min-w-[100px] w-28">Qty</TableHead>
                    <TableHead className="min-w-[92px] w-24">Unit</TableHead>
                    <TableHead className="min-w-[120px] w-32">Rate</TableHead>
                    <TableHead className="min-w-[128px] w-36">GST Type / %</TableHead>
                    <TableHead className="min-w-[100px] w-28 text-right">Taxable</TableHead>
                    <TableHead className="min-w-[104px] w-28 text-right">Total</TableHead>
                    <TableHead className="w-10"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {computedItems.map((item, i) => (
                    <TableRow key={i}>
                      <TableCell>
                        <Select onValueChange={v => selectStock(i, v)}>
                          <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select item" /></SelectTrigger>
                          <SelectContent>
                            {(stockItems as any[]).map((s: any) => {
                              const phys = stockAvail[s.id]?.physicalStock ?? s.physicalStock ?? 0;
                              return (
                                <SelectItem key={s.id} value={String(s.id)}>
                                  <div className="flex items-center justify-between gap-3 w-full">
                                    <span className="font-medium">{s.name}</span>
                                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium shrink-0 ${
                                      Number(phys) < 0
                                        ? "text-red-700 bg-red-100 dark:text-red-400 dark:bg-red-950/40"
                                        : Number(phys) === 0
                                        ? "text-amber-700 bg-amber-100 dark:text-amber-400 dark:bg-amber-950/40"
                                        : "text-emerald-700 bg-emerald-100 dark:text-emerald-400 dark:bg-emerald-950/40"
                                    }`}>
                                      Stock: {phys} {s.unit || ""}
                                    </span>
                                  </div>
                                </SelectItem>
                              );
                            })}
                          </SelectContent>
                        </Select>
                        {!item.stockItemId && <Input className="h-7 mt-1 text-xs" placeholder="Item name" value={item.itemName} onChange={e => updateItem(i, "itemName", e.target.value)} />}
                        {item.stockItemId && <div className="text-xs text-muted-foreground mt-1 px-1">{item.itemName}</div>}
                        {item.stockItemId && stockAvail[item.stockItemId] && (
                          <p className="text-xs mt-0.5 px-1">
                            <span className="text-muted-foreground">Phys: {stockAvail[item.stockItemId].physicalStock}</span>
                            {" · "}
                            <span className={stockAvail[item.stockItemId].availableStock < 0 ? "text-red-600 font-medium" : stockAvail[item.stockItemId].availableStock === 0 ? "text-amber-600 font-medium" : "text-green-600 font-medium"}>
                              Avail: {stockAvail[item.stockItemId].availableStock}
                            </span>
                            {` ${item.unit}`}
                          </p>
                        )}
                        {item.stockItemId && (
                          <div className="flex items-center gap-1 mt-1">
                            <span className="text-[11px] text-muted-foreground shrink-0">Batch:</span>
                            <Select value={item.batchId ? String(item.batchId) : "none"} onValueChange={v => updateItem(i, "batchId", v === "none" ? undefined : Number(v))}>
                              <SelectTrigger className="h-7 text-xs flex-1"><SelectValue placeholder="— none —" /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value="none">— none —{item.stockItemId && stockAvail[item.stockItemId] ? ` · avail: ${stockAvail[item.stockItemId].unbatchedAvailable}` : ""}</SelectItem>
                                {(batches as any[]).filter((b: any) => !item.stockItemId || b.items?.some((bi: any) => bi.id === item.stockItemId)).map((b: any) => {
                                  const avail = Number(b.physicalStock) - Number(b.reservedStock);
                                  const isDefault = b.items?.some((bi: any) => bi.id === item.stockItemId);
                                  return <SelectItem key={b.id} value={String(b.id)}>{b.name}{isDefault ? " (default)" : ""} · avail: {avail}</SelectItem>;
                                })}
                              </SelectContent>
                            </Select>
                          </div>
                        )}
                      </TableCell>
                      <TableCell><Input className="h-9 min-w-[84px] w-full px-2.5 text-sm tabular-nums" type="number" inputMode={item.isDecimalApplicable === false ? "numeric" : "decimal"} min="0" step={item.isDecimalApplicable === false ? "1" : "any"} value={item.quantity || ""} disabled={item.unit === "n/a"} onChange={e => updateItem(i, "quantity", e.target.value)} placeholder="Qty" /></TableCell>
                      <TableCell>{item.stockItemId ? (
                        <div className="h-9 flex items-center gap-1 px-2 bg-muted rounded border text-sm text-muted-foreground whitespace-nowrap"><Lock className="h-3 w-3 shrink-0" />{item.unit}</div>
                      ) : (
                        <UnitSelect value={item.unit} onChange={v => updateItem(i, "unit", v)} className="h-9" />
                      )}</TableCell>
                      <TableCell><Input className="h-9 min-w-[104px] w-full px-2.5 text-sm tabular-nums" type="number" inputMode="decimal" min="0" step="any" value={item.rate || ""} onChange={e => updateItem(i, "rate", e.target.value)} placeholder="Rate" /></TableCell>
                      <TableCell>
                        <div className="space-y-1">
                          <div className="flex rounded overflow-hidden border text-[10px] font-medium max-w-[80px]">
                            <button type="button" onClick={() => updateItem(i, "gstInclusive", false)}
                              className={`flex-1 px-1 py-0.5 transition-colors ${!item.gstInclusive ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted"}`}>Ex</button>
                            <button type="button" onClick={() => updateItem(i, "gstInclusive", true)}
                              className={`flex-1 px-1 py-0.5 border-l transition-colors ${item.gstInclusive ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted"}`}>In</button>
                          </div>
                          <div className="flex items-center gap-1">
                            <Select value={String(item.gstPct)} onValueChange={v => updateItem(i, "gstPct", v)} disabled={item.gstLocked}>
                              <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
                              <SelectContent>{GST_RATES.map(r => <SelectItem key={r} value={String(r)}>{r}%</SelectItem>)}</SelectContent>
                            </Select>
                            {item.gstLocked && <Lock className="h-3 w-3 text-muted-foreground shrink-0" />}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="text-right text-xs text-muted-foreground">{formatCurrency(item.baseAmount)}</TableCell>
                      <TableCell className="text-right font-medium">{formatCurrency(item.baseAmount + (item.baseAmount * (Number(item.gstPct) || 0) / 100))}</TableCell>
                      <TableCell><Button type="button" size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={() => setItems(prev => prev.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setItems(prev => [...prev, blankItem()])}><Plus className="h-3.5 w-3.5 mr-1" />Add Item</Button>
            </div>

            {/* Other Charges */}
            <div className="border rounded-lg p-3 bg-muted/20">
              <OtherChargesSection charges={charges} onChange={setCharges} ledgers={ledgers as any[]} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Summary</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">Taxable</span><span>{formatCurrency(totals.taxable)}</span></div>
            {totals.cgst > 0 && <><div className="flex justify-between"><span className="text-muted-foreground">CGST</span><span>{formatCurrency(totals.cgst)}</span></div><div className="flex justify-between"><span className="text-muted-foreground">SGST</span><span>{formatCurrency(totals.sgst)}</span></div></>}
            {totals.igst > 0 && <div className="flex justify-between"><span className="text-muted-foreground">IGST</span><span>{formatCurrency(totals.igst)}</span></div>}
            {chargesTotal !== 0 && <div className="flex justify-between"><span className="text-muted-foreground">Other Charges</span><span className={chargesTotal < 0 ? "text-red-600" : ""}>{chargesTotal < 0 ? "− " : "+ "}{formatCurrency(Math.abs(chargesTotal))}</span></div>}
            <div className="flex justify-between items-center font-bold text-base border-t pt-2">
              <span>Debit Amount</span>
              <div className="flex items-center gap-2">
                {grandTotal % 1 !== 0 && grandTotal > 0 && (
                  <Button type="button" variant="outline" size="sm" className="h-6 text-[10px] px-2 py-0" onClick={() => {
                    const rounded = Math.round(grandTotal);
                      const diff = rounded - grandTotal;
                      if (diff !== 0) {
                        setCharges(prev => [...prev, { name: "Round Off", amount: String(Math.abs(diff).toFixed(2)), type: diff > 0 ? "add" : "deduct" }]);
                      }
                    }}>Auto Round Off</Button>
                )}
                <span className="text-red-600">{formatCurrency(grandTotal)}</span>
              </div>
            </div>
            <p className="text-xs text-muted-foreground pt-1">Items will be removed from inventory on save.</p>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap gap-3 pt-2 border-t">
        <Button type="submit" disabled={isSaving}>
          {isSaving ? "Saving..." : isEdit ? "Update Debit Note" : "Save Debit Note"}
        </Button>
        <Button type="button" variant="outline" disabled={isSaving} onClick={handleSaveAndPrint} className="gap-2">
          <Printer className="h-4 w-4" />Save &amp; Print
        </Button>
      </div>
    </form>
  );
}
