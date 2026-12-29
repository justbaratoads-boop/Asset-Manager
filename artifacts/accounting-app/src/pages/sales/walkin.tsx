import { useState } from "react";
import { useCreateSaleInvoice, useListStockItems, getListSaleInvoicesQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCurrency, today, GST_RATES } from "@/lib/format";
import { Plus, Trash2, ShoppingCart } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { validateDecimalInput } from "@/lib/utils";

interface Item { itemName: string; hsnCode: string; quantity: number; unit: string; rate: number; gstPct: number; taxableAmount: number; cgst: number; sgst: number; igst: number; total: number; isDecimalApplicable?: boolean; decimalPlaces?: number; }

function calc(item: Partial<Item>): Item {
  const qty = Number(item.quantity) || 0;
  const rate = Number(item.rate) || 0;
  const gstPct = Number(item.gstPct) || 0;
  const taxable = qty * rate;
  const gstAmount = taxable * (gstPct / 100);
  return { itemName: item.itemName || "", hsnCode: item.hsnCode || "", quantity: qty, unit: item.unit || "pcs", rate, gstPct, taxableAmount: taxable, cgst: gstAmount / 2, sgst: gstAmount / 2, igst: 0, total: taxable + gstAmount, isDecimalApplicable: item.isDecimalApplicable ?? true, decimalPlaces: item.decimalPlaces ?? 2 };
}

export default function WalkinSale() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const createMutation = useCreateSaleInvoice();
  const { data: stockItems = [] } = useListStockItems({});
  const [date, setDate] = useState(today());
  const [customerName, setCustomerName] = useState("");
  const [items, setItems] = useState<Item[]>([calc({ itemName: "", unit: "pcs", quantity: 0, rate: 0, gstPct: 18 })]);
  const [paymentMode, setPaymentMode] = useState("cash");
  const grand = items.reduce((s, i) => s + i.total, 0);

  const updateItem = (index: number, field: keyof Item, value: any) => {
    setItems(prev => {
      const u = [...prev];
      if (field === 'quantity' && typeof value === 'string') {
        if (!validateDecimalInput(value, u[index].isDecimalApplicable ?? true, u[index].decimalPlaces ?? 2)) return prev;
      }
      u[index] = calc({ ...u[index], [field]: value });
      return u;
    });
  };

  const selectStock = (index: number, id: string) => {
    const si = (stockItems as any[]).find((s: any) => s.id === Number(id));
    if (si) setItems(prev => { const u = [...prev]; u[index] = calc({ ...u[index], itemName: si.name, hsnCode: si.hsnCode || "", unit: si.unit, rate: si.saleRate, isDecimalApplicable: si.isDecimalApplicable ?? true, decimalPlaces: si.decimalPlaces ?? 2 }); return u; });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await createMutation.mutateAsync({
        data: {
          date, partyName: customerName || "Walk-in Customer",
          isGst: true, isInterstate: false,
          subtotal: grand, totalDiscount: 0, totalTaxable: grand, totalCgst: items.reduce((s, i) => s + i.cgst, 0), totalSgst: items.reduce((s, i) => s + i.sgst, 0), totalIgst: 0, totalGst: items.reduce((s, i) => s + i.cgst + i.sgst, 0),
          grandTotal: grand, amountPaid: grand, balanceDue: 0, status: "paid",
          items, payments: [{ mode: paymentMode, amount: grand, reference: "" }],
        } as any,
      });
      queryClient.invalidateQueries({ queryKey: getListSaleInvoicesQueryKey() });
      toast({ title: "Walk-in sale recorded" });
      setLocation("/sales/invoices");
    } catch (err: any) { toast({ title: "Error", description: err?.data?.error || "Failed to save", variant: "destructive" }); }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 max-w-4xl">
      <div className="flex items-center gap-3">
        <ShoppingCart className="h-6 w-6 text-primary" />
        <h1 className="text-xl font-bold">Walk-in Sale</h1>
      </div>
      <Card>
        <CardContent className="p-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1"><Label>Customer Name</Label><Input placeholder="Walk-in Customer" value={customerName} onChange={e => setCustomerName(e.target.value)} /></div>
            <div className="space-y-1"><Label>Date</Label><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
          </div>

          {/* Mobile & Tablet card layout */}
          <div className="lg:hidden space-y-3">
            {items.map((item, i) => (
              <div key={i} className="border rounded-lg p-3 space-y-3 bg-card shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-muted-foreground">Item {i + 1}</span>
                  <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-destructive shrink-0" onClick={() => setItems(prev => prev.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
                </div>
                <Select onValueChange={v => selectStock(i, v)}>
                  <SelectTrigger className="h-10 text-sm"><SelectValue placeholder="Select item" /></SelectTrigger>
                  <SelectContent>
                    {(stockItems as any[]).map((s: any) => {
                      const phys = s.physicalStock ?? 0;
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
                <Input className="h-10 text-sm" placeholder="Item name" value={item.itemName} onChange={e => updateItem(i, "itemName", e.target.value)} />
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Qty</Label>
                    <Input className="h-10 text-base px-2.5 tabular-nums" type="number" inputMode="decimal" min="0" step="any" value={item.quantity || ""} placeholder="0" onChange={e => updateItem(i, "quantity", e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Rate</Label>
                    <Input className="h-10 text-base px-2.5 tabular-nums" type="number" inputMode="decimal" min="0" step="any" value={item.rate || ""} placeholder="0.00" onChange={e => updateItem(i, "rate", e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">GST%</Label>
                    <Select value={String(item.gstPct)} onValueChange={v => updateItem(i, "gstPct", v)}>
                      <SelectTrigger className="h-10 text-sm"><SelectValue /></SelectTrigger>
                      <SelectContent>{GST_RATES.map(r => <SelectItem key={r} value={String(r)}>{r}%</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Total</Label>
                    <div className="h-10 flex items-center justify-end font-bold text-base">{formatCurrency(item.total)}</div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="hidden lg:block overflow-x-auto">
          <Table className="min-w-[680px]">
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-[200px]">Item</TableHead>
                <TableHead className="min-w-[100px] w-28">Qty</TableHead>
                <TableHead className="min-w-[120px] w-32">Rate</TableHead>
                <TableHead className="min-w-[100px] w-28">GST%</TableHead>
                <TableHead className="min-w-[110px] text-right">Total</TableHead>
                <TableHead className="w-10"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item, i) => (
                <TableRow key={i}>
                  <TableCell>
                    <Select onValueChange={v => selectStock(i, v)}>
                      <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select item" /></SelectTrigger>
                      <SelectContent>
                        {(stockItems as any[]).map((s: any) => {
                          const phys = s.physicalStock ?? 0;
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
                    <Input className="h-8 mt-1 text-xs" placeholder="Name" value={item.itemName} onChange={e => updateItem(i, "itemName", e.target.value)} />
                  </TableCell>
                  <TableCell><Input className="h-9 min-w-[84px] w-full px-2.5 text-sm tabular-nums" type="number" inputMode="decimal" min="0" step="any" value={item.quantity || ""} placeholder="Qty" onChange={e => updateItem(i, "quantity", e.target.value)} /></TableCell>
                  <TableCell><Input className="h-9 min-w-[104px] w-full px-2.5 text-sm tabular-nums" type="number" inputMode="decimal" min="0" step="any" value={item.rate || ""} placeholder="Rate" onChange={e => updateItem(i, "rate", e.target.value)} /></TableCell>
                  <TableCell>
                    <Select value={String(item.gstPct)} onValueChange={v => updateItem(i, "gstPct", v)}>
                      <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                      <SelectContent>{GST_RATES.map(r => <SelectItem key={r} value={String(r)}>{r}%</SelectItem>)}</SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell className="text-right font-medium">{formatCurrency(item.total)}</TableCell>
                  <TableCell><Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-destructive" onClick={() => setItems(prev => prev.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => setItems(prev => [...prev, calc({ itemName: "", unit: "pcs", quantity: 0, rate: 0, gstPct: 18 })])}><Plus className="h-3.5 w-3.5 mr-1" />Add Item</Button>
          <div className="flex items-center gap-4 pt-4 border-t">
            <div className="space-y-1 flex-1">
              <Label>Payment Mode</Label>
              <Select value={paymentMode} onValueChange={setPaymentMode}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{["cash", "upi", "cheque", "bank_transfer"].map(m => <SelectItem key={m} value={m} className="capitalize">{m.replace("_", " ")}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="text-right">
              <p className="text-sm text-muted-foreground">Total Amount</p>
              <p className="text-2xl font-bold">{formatCurrency(grand)}</p>
            </div>
          </div>
        </CardContent>
      </Card>
      <Button type="submit" size="lg" className="w-full" disabled={createMutation.isPending}>{createMutation.isPending ? "Processing..." : `Collect ${formatCurrency(grand)}`}</Button>
    </form>
  );
}
