// @ts-nocheck
import { useState, useEffect, useRef } from "react";
import { useCreatePurchaseOrder, useGetPurchaseOrder, useListParties, useListStockItems, getListPurchaseOrdersQueryKey, customFetch } from "@workspace/api-client-react";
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
import { formatCurrency, today, GST_RATES } from "@/lib/format";
import { Plus, Trash2, ArrowLeft, Lock } from "lucide-react";
import { getGstRateForDate } from "../../lib/gst";
import { validateDecimalInput } from "@/lib/utils";

import { UnitSelect } from "@/components/unit-select";
import { useToast } from "@/hooks/use-toast";
import { QuickAddPartyDialog } from "@/components/quick-add-party-dialog";
import { QuickAddItemDialog } from "@/components/quick-add-item-dialog";
import { ItemSearchCombobox } from "@/components/item-search-combobox";
import { getListStockItemsQueryKey } from "@workspace/api-client-react";

interface POItem {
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

function calcItem(item: Partial<POItem>): POItem {
  const qty = Number(item.quantity) || 0;
  const rate = Number(item.rate) || 0;
  const discPct = Number(item.discountPct) || 0;
  const gstPct = Number(item.gstPct) || 0;
  const gstInclusive = item.gstInclusive ?? false;
  const subtotal = qty * rate;
  const discountAmount = subtotal * (discPct / 100);
  const grossAmount = subtotal - discountAmount;
  const taxable = (gstInclusive && gstPct > 0) ? grossAmount / (1 + gstPct / 100) : grossAmount;
  const gstAmount = (gstInclusive && gstPct > 0) ? grossAmount - taxable : taxable * (gstPct / 100);
  const total = gstInclusive ? grossAmount : grossAmount + gstAmount;

  const isDec = item.isDecimalApplicable !== undefined
    ? (item.isDecimalApplicable === true || (item.isDecimalApplicable as any) === "true" || (item.isDecimalApplicable as any) === 1)
    : true;
  const decPlaces = item.decimalPlaces !== undefined ? Number(item.decimalPlaces) : 2;

  return {
    stockItemId: item.stockItemId,
    batchId: item.batchId,
    itemName: item.itemName || "",
    hsnCode: item.hsnCode || "",
    quantity: typeof item.quantity === 'string' && item.quantity.endsWith('.') ? item.quantity : qty, unit: item.unit || "pcs", rate: typeof item.rate === 'string' && item.rate.endsWith('.') ? item.rate : rate,
    discountPct: typeof item.discountPct === 'string' && item.discountPct.endsWith('.') ? item.discountPct : discPct, discountAmount, gstPct,
    gstLocked: item.gstLocked ?? false,
    gstInclusive,
    taxableAmount: taxable,
    gstAmount,
    cgst: gstAmount / 2, sgst: gstAmount / 2, igst: 0,
    total,
    isDecimalApplicable: isDec,
    decimalPlaces: decPlaces,
  };
}

export default function PurchaseOrderForm() {
  const [, setLocation] = useLocation();
  const params = useParams<{ id: string }>();
  const isEdit = !!(params?.id);
  const editId = isEdit ? Number(params.id) : undefined;

  const { toast } = useToast();
  const queryClient = useQueryClient();
  const createMutation = useCreatePurchaseOrder();
  const { data: parties = [] } = useListParties();
  const { data: stockItems = [] } = useListStockItems({});
  const stockAvail = useStockAvailability();
  const { data: batches = [] } = useFetch<any[]>("/api/stock-batches");
  const { data: existing } = useGetPurchaseOrder(editId!, { query: { enabled: isEdit } });

  const [partyId, setPartyId] = useState<number | undefined>();
  const [partyName, setPartyName] = useState("");
  const [date, setDate] = useState(today());
  const [deliveryDate, setDeliveryDate] = useState("");
  const [notes, setNotes] = useState("");
  const [items, setItems] = useState<POItem[]>([calcItem({ itemName: "", unit: "pcs", quantity: 0, rate: 0, gstPct: 18, gstInclusive: false })]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [showAddParty, setShowAddParty] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddForIndex, setQuickAddForIndex] = useState<number | null>(null);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    if (!existing || !isEdit || hasLoadedRef.current) return;
    hasLoadedRef.current = true;
    const o = existing as any;
    if (o.partyId) setPartyId(o.partyId);
    setPartyName(o.partyName || "");
    if (o.date) setDate(o.date);
    setDeliveryDate(o.deliveryDate || "");
    setNotes(o.notes || "");
    if (o.items?.length) {
      setItems(o.items.map((i: any) => {
        const si = (stockItems as any[]).find((s: any) => s.id === Number(i.stockItemId));
        const isDec = si?.isDecimalApplicable !== undefined
          ? (si.isDecimalApplicable === true || si.isDecimalApplicable === "true" || si.isDecimalApplicable === 1)
          : (i.isDecimalApplicable !== undefined ? (i.isDecimalApplicable === true || i.isDecimalApplicable === "true" || i.isDecimalApplicable === 1) : true);
        const decPlaces = Number(si?.decimalPlaces ?? i.decimalPlaces ?? 2);
        return calcItem({
          stockItemId: i.stockItemId, batchId: i.batchId || undefined, itemName: i.itemName, hsnCode: i.hsnCode || "",
          quantity: Number(i.quantity), unit: i.unit, rate: Number(i.rate),
          discountPct: Number(i.discountPct) || 0, gstPct: Number(i.gstPct) || 0,
          gstLocked: !!i.stockItemId, gstInclusive: i.gstInclusive === true || i.gstInclusive === "true", isTaxLiability: i.isTaxLiability,
          isDecimalApplicable: isDec, decimalPlaces: decPlaces,
        });
      }));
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

  const grandTotal = items.reduce((s, i) => s + i.total, 0);

  const selectParty = (id: string) => {
    const p = (parties as any[]).find((p: any) => p.id === Number(id));
    if (p) { setPartyId(p.id); setPartyName(p.name); setErrors(prev => { const n = { ...prev }; delete n.party; return n; }); }
  };

  const updateItem = (index: number, field: keyof POItem, value: any) => {
    setItems(prev => {
      const u = [...prev];
      const isDec = u[index].isDecimalApplicable !== undefined
        ? (u[index].isDecimalApplicable === true || (u[index].isDecimalApplicable as any) === "true" || (u[index].isDecimalApplicable as any) === 1)
        : true;
      const decPlaces = Number(u[index].decimalPlaces ?? 2);
      if (field === 'quantity' && typeof value === 'string') {
        if (!validateDecimalInput(value, isDec, decPlaces)) return prev;
      }
      u[index] = calcItem({ ...u[index], [field]: value });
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
        });
        return u;
      });
    }
  };

  const clearItem = (index: number) => {
    setItems(prev => { const u = [...prev]; u[index] = calcItem({ ...u[index], stockItemId: undefined, batchId: undefined, itemName: "", hsnCode: "", gstLocked: false, isDecimalApplicable: true, decimalPlaces: 2 }); return u; });
  };

  const handleQuickAdded = (newItem: any) => {
    queryClient.invalidateQueries({ queryKey: getListStockItemsQueryKey({}) });
    if (quickAddForIndex !== null) {
      const gstPct = newItem.gstApplicable === "true" || newItem.gstApplicable === true ? getGstRateForDate(newItem, date) : 0;
      const isDec = newItem.isDecimalApplicable !== undefined
        ? (newItem.isDecimalApplicable === true || newItem.isDecimalApplicable === "true" || newItem.isDecimalApplicable === 1)
        : true;
      const decPlaces = Number(newItem.decimalPlaces ?? 2);
      setItems(prev => {
        const u = [...prev];
        let currentQty = u[quickAddForIndex].quantity;
        if (!isDec && Number(currentQty) % 1 !== 0) {
          currentQty = Math.round(Number(currentQty)) || 1;
        }
        u[quickAddForIndex] = calcItem({
          ...u[quickAddForIndex],
          stockItemId: newItem.id,
          batchId: newItem.batchId ? Number(newItem.batchId) : undefined,
          itemName: newItem.name,
          unit: newItem.unit,
          rate: newItem.purchaseRate,
          gstPct,
          quantity: newItem.unit === "n/a" ? 1 : currentQty,
          gstLocked: true,
          isDecimalApplicable: isDec,
          decimalPlaces: decPlaces,
        });
        return u;
      });
    }
  };

  const validate = () => {
    const e: Record<string, string> = {};
    if (!partyId) e.party = "Supplier is required";
    if (!date) e.date = "Date is required";
    if (items.length === 0) e.items = "At least one item is required";
    if (items.some(i => !i.itemName)) e.items = "All items must have a name";
    for (let i = 0; i < items.length; i++) {
      if (items[i].isDecimalApplicable === false && Number(items[i].quantity) % 1 !== 0) {
        e.items = `Row ${i + 1}: Decimal quantity is not allowed for "${items[i].itemName}"`;
        break;
      }
    }
    return e;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs = validate();
    if (Object.keys(errs).length > 0) { setErrors(errs); return; }
    const payload = { date, partyId, partyName, notes, deliveryDate: deliveryDate || undefined, grandTotal, items };
    try {
      if (isEdit) {
        await customFetch(`/api/purchase-orders/${editId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
        toast({ title: "Purchase order updated" });
      } else {
        await createMutation.mutateAsync({ data: payload as any });
        toast({ title: "Purchase order created" });
      }
      queryClient.invalidateQueries({ queryKey: getListPurchaseOrdersQueryKey() });
      setLocation("/purchase/orders");
    } catch (err: any) {
      const msg = err?.data?.error || "Failed to save";
      toast({ title: "Error", description: msg, variant: "destructive" });
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Button type="button" variant="ghost" size="sm" onClick={() => window.history.back()}><ArrowLeft className="h-4 w-4 mr-2" />Back</Button>
          <h1 className="text-xl font-bold">{isEdit ? "Edit Purchase Order" : "New Purchase Order"}</h1>
        </div>
        <Button type="submit" disabled={createMutation.isPending}>
          {createMutation.isPending ? "Saving..." : isEdit ? "Update PO" : "Save PO"}
        </Button>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Supplier & Date</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <Label>Supplier *</Label>
              <button type="button" onClick={() => setShowAddParty(true)} className="text-xs text-primary hover:underline font-medium">+ Add Party</button>
            </div>
            <PartySelect
              value={partyId}
              onChange={v => selectParty(String(v))}
              parties={parties as any[]}
              placeholder="Select supplier"
              hasError={!!errors.party}
            />
            {errors.party && <p className="text-xs text-destructive">{errors.party}</p>}
          </div>
          <div className="space-y-1"><Label>PO Date *</Label><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
          <div className="space-y-1"><Label>Expected Delivery Date</Label><Input type="date" min={date} value={deliveryDate} onChange={e => setDeliveryDate(e.target.value)} /></div>
          <div className="space-y-1"><Label>Notes</Label><Input value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional notes" /></div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Items</CardTitle></CardHeader>
        <CardContent>
          {errors.items && <p className="text-xs text-destructive mb-2">{errors.items}</p>}

          {/* Mobile & Tablet card layout */}
          <div className="lg:hidden space-y-3">
            {items.map((item, i) => (
              <div key={i} className="border rounded-lg p-3 space-y-3 bg-card shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-muted-foreground">Item {i + 1}</span>
                  <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-destructive shrink-0" onClick={() => setItems(prev => prev.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
                </div>
                <ItemSearchCombobox
                  stockItems={stockItems as any[]}
                  itemName={item.itemName}
                  stockItemId={item.stockItemId}
                  stockAvail={stockAvail}
                  onNameChange={v => updateItem(i, "itemName", v)}
                  onItemSelect={si => selectStock(i, String(si.id))}
                  onClear={() => clearItem(i)}
                  onQuickAdd={() => { setQuickAddForIndex(i); setQuickAddOpen(true); }}
                  inputClassName="h-10"
                />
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
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-muted-foreground shrink-0">Batch:</span>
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
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
                  <div className="space-y-1"><Label className="text-xs text-muted-foreground">Qty</Label><Input className="h-10 text-base px-2.5 tabular-nums" type="number" inputMode={item.isDecimalApplicable === false ? "numeric" : "decimal"} min="0" step={item.isDecimalApplicable === false ? "1" : "any"} value={item.quantity || ""} disabled={item.unit === "n/a"} onChange={e => updateItem(i, "quantity", e.target.value)} placeholder="0" /></div>
                  <div className="space-y-1"><Label className="text-xs text-muted-foreground">Unit</Label>
                    {item.stockItemId ? (
                      <div className="h-10 flex items-center gap-1.5 px-2 bg-muted rounded-md border text-sm text-muted-foreground"><Lock className="h-3 w-3 shrink-0" />{item.unit}</div>
                    ) : (
                      <UnitSelect value={item.unit} onChange={v => updateItem(i, "unit", v)} className="h-10" />
                    )}
                  </div>
                  <div className="space-y-1"><Label className="text-xs text-muted-foreground">Rate</Label><Input className="h-10 text-base px-2.5 tabular-nums" type="number" inputMode="decimal" min="0" step="any" value={item.rate || ""} onChange={e => updateItem(i, "rate", e.target.value)} placeholder="0.00" /></div>
                  <div className="space-y-1"><Label className="text-xs text-muted-foreground">Disc%</Label><Input className="h-10 text-base px-2.5 tabular-nums" type="number" inputMode="decimal" min="0" max="100" value={item.discountPct || ""} onChange={e => updateItem(i, "discountPct", e.target.value)} placeholder="0" /></div>
                  {/* Per-item GST Type toggle */}
                  <div className="col-span-2 space-y-1">
                    <Label className="text-xs text-muted-foreground">GST Type</Label>
                    <div className="flex rounded-md overflow-hidden border text-sm font-medium h-10">
                      <button type="button" onClick={() => updateItem(i, "gstInclusive", false)}
                        className={`flex-1 transition-colors ${!item.gstInclusive ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground"}`}>
                        Exclusive
                      </button>
                      <button type="button" onClick={() => updateItem(i, "gstInclusive", true)}
                        className={`flex-1 border-l transition-colors ${item.gstInclusive ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground"}`}>
                        Inclusive
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1"><Label className="text-xs text-muted-foreground">GST%</Label>
                    {item.gstLocked ? (
                      <div className="h-10 flex items-center gap-1.5 px-2 bg-muted rounded-md border text-sm text-muted-foreground"><Lock className="h-3 w-3 shrink-0" />{item.gstPct}%</div>
                    ) : (
                      <Select value={String(item.gstPct)} onValueChange={v => updateItem(i, "gstPct", v)}>
                        <SelectTrigger className="h-10 text-sm"><SelectValue /></SelectTrigger>
                        <SelectContent>{GST_RATES.map(r => <SelectItem key={r} value={String(r)}>{r}%</SelectItem>)}</SelectContent>
                      </Select>
                    )}
                  </div>
                  <div className="space-y-1"><Label className="text-xs text-muted-foreground">Total</Label><div className="h-10 flex items-center justify-end font-bold text-base">{formatCurrency(item.total)}</div></div>
                </div>
                {/* Inclusive GST breakdown */}
                {item.quantity > 0 && item.rate > 0 && item.gstInclusive && item.gstPct > 0 && (
                  <div className="mt-1 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs space-y-1">
                    <p className="font-semibold text-amber-800 mb-1">GST Inclusive Breakdown</p>
                    <div className="flex justify-between text-amber-900"><span>Rate entered (incl. {item.gstPct}% GST)</span><span className="font-medium">{formatCurrency(item.rate)} × {item.quantity}</span></div>
                    {item.discountAmount > 0 && <div className="flex justify-between text-red-700"><span>Discount ({item.discountPct}%)</span><span>− {formatCurrency(item.discountAmount)}</span></div>}
                    <div className="flex justify-between text-green-800 font-medium"><span>Cost Price (base)</span><span>{formatCurrency(item.taxableAmount)}</span></div>
                    <div className="flex justify-between text-blue-800 font-medium"><span>GST ({item.gstPct}%)</span><span>+ {formatCurrency(item.gstAmount)}</span></div>
                    <div className="flex justify-between font-bold border-t border-amber-200 pt-1 mt-0.5 text-amber-900"><span>Item Total</span><span>{formatCurrency(item.total)}</span></div>
                  </div>
                )}
                {/* Standard breakdown for exclusive GST */}
                {item.quantity > 0 && item.rate > 0 && (!item.gstInclusive || item.gstPct === 0) && (
                  <div className="mt-1 rounded-md bg-muted/40 px-3 py-2 text-xs space-y-0.5">
                    {item.discountAmount > 0 && <div className="flex justify-between text-muted-foreground"><span>Subtotal</span><span>{formatCurrency(item.quantity * item.rate)}</span></div>}
                    {item.discountAmount > 0 && <div className="flex justify-between text-red-600"><span>Discount ({item.discountPct}%)</span><span>− {formatCurrency(item.discountAmount)}</span></div>}
                    <div className="flex justify-between text-muted-foreground"><span>{item.discountAmount > 0 ? "Taxable" : "Base amount"}</span><span>{formatCurrency(item.taxableAmount)}</span></div>
                    {item.gstPct > 0 && <div className="flex justify-between text-muted-foreground"><span>GST ({item.gstPct}%)</span><span>+ {formatCurrency(item.gstAmount)}</span></div>}
                    <div className="flex justify-between font-bold border-t border-border/60 pt-1 mt-1"><span>Total</span><span>{formatCurrency(item.total)}</span></div>
                  </div>
                )}
              </div>
            ))}
            <Button type="button" variant="outline" className="w-full h-10" onClick={() => setItems(prev => [...prev, calcItem({ itemName: "", unit: "pcs", quantity: 0, rate: 0, gstPct: 18, gstInclusive: false })])}><Plus className="h-4 w-4 mr-2" />Add Item</Button>
            <div className="font-bold text-right text-base">Total: {formatCurrency(grandTotal)}</div>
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
                  <TableHead className="min-w-[88px] w-24">Disc%</TableHead>
                  <TableHead className="min-w-[128px] w-36">GST Type / %</TableHead>
                  <TableHead className="min-w-[104px] w-28 text-right">Total</TableHead>
                  <TableHead className="w-10"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item, i) => (
                  <TableRow key={i}>
                    <TableCell>
                      <ItemSearchCombobox
                        stockItems={stockItems as any[]}
                        itemName={item.itemName}
                        stockItemId={item.stockItemId}
                        stockAvail={stockAvail}
                        onNameChange={v => updateItem(i, "itemName", v)}
                        onItemSelect={si => selectStock(i, String(si.id))}
                        onClear={() => clearItem(i)}
                        onQuickAdd={() => { setQuickAddForIndex(i); setQuickAddOpen(true); }}
                      />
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
                        <div className="flex items-center gap-1 mt-0.5">
                          <span className="text-xs text-muted-foreground shrink-0">Batch:</span>
                          <Select value={item.batchId ? String(item.batchId) : "none"} onValueChange={v => updateItem(i, "batchId", v === "none" ? undefined : Number(v))}>
                            <SelectTrigger className="h-6 text-xs py-0 flex-1 min-w-0"><SelectValue placeholder="— none —" /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">— none —{item.stockItemId && stockAvail[item.stockItemId] ? ` · avail: ${stockAvail[item.stockItemId].unbatchedAvailable}` : ""}</SelectItem>
                              {(batches as any[]).filter((b: any) => !item.stockItemId || b.items?.some((bi: any) => bi.id === item.stockItemId)).map((b: any) => {
                                const avail = Number(b.physicalStock) - Number(b.reservedStock);
                                const isDefault = b.items?.some((bi: any) => bi.id === item.stockItemId);
                                return <SelectItem key={b.id} value={String(b.id)}>{b.name}{isDefault ? " (default)" : ""} · {avail}</SelectItem>;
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
                    <TableCell><Input className="h-9 min-w-[76px] w-full px-2 text-sm tabular-nums" type="number" inputMode="decimal" min="0" max="100" value={item.discountPct || ""} onChange={e => updateItem(i, "discountPct", e.target.value)} placeholder="0" /></TableCell>
                    <TableCell>
                      <div className="space-y-1">
                        <div className="flex rounded overflow-hidden border text-xs font-medium">
                          <button type="button" onClick={() => updateItem(i, "gstInclusive", false)}
                            className={`flex-1 px-1 py-0.5 transition-colors ${!item.gstInclusive ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted"}`}>Ex</button>
                          <button type="button" onClick={() => updateItem(i, "gstInclusive", true)}
                            className={`flex-1 px-1 py-0.5 border-l transition-colors ${item.gstInclusive ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted"}`}>In</button>
                        </div>
                        {item.gstLocked ? (
                          <div className="h-7 flex items-center gap-1 px-2 bg-muted rounded border text-xs text-muted-foreground"><Lock className="h-3 w-3 shrink-0" />{item.gstPct}%</div>
                        ) : (
                          <Select value={String(item.gstPct)} onValueChange={v => updateItem(i, "gstPct", v)}>
                            <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
                            <SelectContent>{GST_RATES.map(r => <SelectItem key={r} value={String(r)}>{r}%</SelectItem>)}</SelectContent>
                          </Select>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">{formatCurrency(item.total)}</TableCell>
                    <TableCell><Button type="button" size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={() => setItems(prev => prev.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="flex items-center justify-between mt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setItems(prev => [...prev, calcItem({ itemName: "", unit: "pcs", quantity: 0, rate: 0, gstPct: 18, gstInclusive: false })])}><Plus className="h-3.5 w-3.5 mr-1" />Add Item</Button>
              <div className="font-bold">Total: {formatCurrency(grandTotal)}</div>
            </div>
          </div>
        </CardContent>
      </Card>

      <QuickAddPartyDialog
        open={showAddParty}
        onOpenChange={setShowAddParty}
        defaultAccountGroup="Sundry Creditors"
        onCreated={p => { setPartyId(p.id); setPartyName(p.name); setErrors(prev => { const n = { ...prev }; delete n.party; return n; }); }}
      />
      <QuickAddItemDialog
        open={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
        onAdded={handleQuickAdded}
      />
    </form>
  );
}
