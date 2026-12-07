// @ts-nocheck
import { useState, useEffect, useRef } from "react";
import { useRoute, Link, useLocation } from "wouter";
import { useGetSaleInvoice, useGetCompanySettings, getGetSaleInvoiceQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useFetch } from "@/hooks/use-fetch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatCurrency, formatDate } from "@/lib/format";
import { Printer, ArrowLeft, Copy, IndianRupee, Edit, FileCheck } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { customFetch } from "@workspace/api-client-react";
import { ShareButton } from "@/components/share-button";
import { formatSaleInvoiceShareText } from "@/lib/invoice-share";

/** Always returns the pre-GST base rate per unit, regardless of inclusive/exclusive. */
function itemBaseRate(item: any): number {
  const rate = Number(item.rate) || 0;
  const gstPct = Number(item.gstPct) || 0;
  // Read gstInclusive directly from DB — no heuristic needed
  const isInclusive = (item.gstInclusive === true || item.gstInclusive === "true") && gstPct > 0;
  return isInclusive ? Number((rate / (1 + gstPct / 100)).toFixed(2)) : rate;
}

const PRINT_SETTINGS_KEY = "print_settings";

function loadPrintSettings() {
  try { return JSON.parse(localStorage.getItem(PRINT_SETTINGS_KEY) || "{}"); }
  catch { return {}; }
}

function getBatchName(batchId: number | null | undefined, batches: any[] = []): string {
  if (!batchId) return "";
  const b = (batches || []).find((x: any) => Number(x.id) === Number(batchId));
  if (!b) return `Batch #${batchId}`;
  const name = b.name || b.batchNumber || `Batch #${batchId}`;
  return name + (b.expiryDate ? ` (Exp: ${b.expiryDate})` : "");
}

const BASE_PAYMENT_MODES = [
  { value: "cash", label: "Cash" },
];

function statusBadge(status: string) {
  const map: Record<string, string> = {
    paid: "bg-green-100 text-green-700 border-green-200",
    partial: "bg-amber-100 text-amber-700 border-amber-200",
    confirmed: "bg-blue-100 text-blue-700 border-blue-200",
    cancelled: "bg-red-100 text-red-700 border-red-200",
  };
  return map[status] || "bg-gray-100 text-gray-600";
}

function fmtN(n: number) {
  return "₹" + new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n) || 0);
}

function buildInvoiceHtml(inv: any, company: any, ps: any, batches: any[] = []): string {
  const isKaccha = inv?.isKaccha === true || inv?.isKaccha === "true";
  const showHsn = !isKaccha && ps.showHsnCode !== false;
  const showBank = !isKaccha && ps.showBankDetails !== false;
  const showSig = ps.showSignatureLine !== false;
  const showCompanyName = ps.showCompanyName !== false;
  const showAddr = ps.showAddress !== false;
  const showGstin = !isKaccha && ps.showGstin !== false;
  const showPartyGstin = !isKaccha && ps.showPartyGstin !== false;
  const showLogo = ps.showLogo !== false;
  const showFooter = ps.showFooter !== false;
  const showGstInfo = !isKaccha;
  const billTitle = isKaccha ? (company?.kacchaInvoiceName || "ESTIMATE") : (ps.billTitle || "TAX INVOICE");
  const terms = ps.termsAndConditions || "";

  const co = company as any;
  const logoHtml = showLogo && co?.logoUrl
    ? `<img class="co-logo" src="${co.logoUrl}" alt="Logo">`
    : "";
  const coName = showCompanyName ? (co?.companyName || co?.name || "") : "";
  const coAddr = showAddr ? [co?.address, co?.city, co?.state, co?.pincode].filter(Boolean).join(", ") : "";
  const coGstin = showGstin && co?.gstin ? `GSTIN: ${co.gstin}` : "";

  const items: any[] = inv?.items || [];
  const otherCharges: { name?: string; ledgerName?: string; amount: number; type?: string; gstCalculationMethod?: string }[] = (() => {
    try { return JSON.parse(inv?.otherCharges || "[]"); } catch { return []; }
  })();

  // Use pre-tax base amounts (matching gst.ts) to apportion assessable charges
  const totalItemValue = items.reduce((sum: number, i: any) => {
    const qty = Number(i.quantity) || 0;
    const rate = Number(i.rate) || 0;
    const disc = Number(i.discountPct) || 0;
    const gstPct = Number(i.gstPct) || 0;
    const baseRate = i.gstInclusive && gstPct > 0 ? Number((rate / (1 + gstPct / 100)).toFixed(2)) : rate;
    return sum + qty * baseRate * (1 - disc / 100);
  }, 0) || 0;

  const hasDiscount = items.some((item: any) => Number(item.discountPct) > 0) || Number(inv?.totalDiscount) > 0;

  const assessableCharges = otherCharges.filter(c => c.gstCalculationMethod === 'assessable_value');
  const totalAssessableAmount = assessableCharges.reduce((sum, c) => sum + (c.type === 'deduct' ? -Number(c.amount) : Number(c.amount)), 0);
  const baseTaxableTotal = totalItemValue;

  let baseCgst = 0;
  let baseSgst = 0;
  let baseIgst = 0;

  const itemRows = items.map((item: any, i: number) => {
    const qty = Number(item.quantity) || 0;
    const rate = Number(item.rate) || 0;
    const discPct = Number(item.discountPct) || 0;
    const gstPct = Number(item.gstPct) || 0;
    const baseRate = item.gstInclusive && gstPct > 0 ? Number((rate / (1 + gstPct / 100)).toFixed(2)) : rate;
    const baseAmount = qty * baseRate * (1 - discPct / 100);
    const apportioned = totalItemValue > 0 ? (baseAmount / totalItemValue) * totalAssessableAmount : 0;
    const baseTaxableAmount = Number(item.taxableAmount || 0) - apportioned;

    const isInterstate = inv?.isInterstate === true || inv?.isInterstate === "true";
    if (isInterstate) {
      baseIgst += Number(((baseTaxableAmount * gstPct) / 100).toFixed(2));
    } else {
      baseCgst += Number(((baseTaxableAmount * (gstPct / 2)) / 100).toFixed(2));
      baseSgst += Number(((baseTaxableAmount * (gstPct / 2)) / 100).toFixed(2));
    }

    const batchLabel = item.batchId ? getBatchName(item.batchId, batches) : "";

    return `
    <tr>
      <td class="tc col-num">${i + 1}</td>
      <td class="tl col-item">${item.itemName || ""}${batchLabel ? `<div style="font-size:0.8em;color:#2563eb;margin-top:2px;">${batchLabel}</div>` : ""}${item.description ? `<div style="font-size:.82em;color:#6b7280;font-style:italic;margin-top:1px">${item.description}</div>` : ""}</td>
      ${showHsn ? `<td class="tc col-hsn">${item.hsnCode || ""}</td>` : ""}
      <td class="tr col-qty">${item.quantity} ${item.unit || ""}</td>
      <td class="tr col-rate">${fmtN(itemBaseRate(item))}</td>
      ${hasDiscount ? `<td class="tr col-disc">${item.discountPct || 0}%</td>` : ""}
      ${showGstInfo ? `<td class="tr col-gst">${item.gstPct || 0}%</td>` : ""}
      <td class="tr col-amt"><strong>${fmtN(baseAmount)}</strong></td>
    </tr>`;
  }).join("");

  baseCgst = Number(baseCgst.toFixed(2));
  baseSgst = Number(baseSgst.toFixed(2));
  baseIgst = Number(baseIgst.toFixed(2));

  const displayCgst = Number(inv?.totalCgst || 0);
  const displaySgst = Number(inv?.totalSgst || 0);
  const displayIgst = Number(inv?.totalIgst || 0);

  const otherChargesExcludingRoundOff = otherCharges.filter(c => (c.name || c.ledgerName || "").toLowerCase() !== "round off");
  const roundOffCharge = otherCharges.find(c => (c.name || c.ledgerName || "").toLowerCase() === "round off");

  const totalsHtml = [
    `<div class="tot-row"><span>Taxable</span><span>${fmtN(baseTaxableTotal)}</span></div>`,
    Number(inv?.totalDiscount) > 0
      ? `<div class="tot-row disc"><span>Discount</span><span>−${fmtN(inv?.totalDiscount)}</span></div>` : "",
    ...otherChargesExcludingRoundOff.map(c => `<div class="tot-row"><span>${c.name || c.ledgerName || "Other"}</span><span>${c.type === "deduct" ? "- " : "+ "}${fmtN(c.amount)}</span></div>`),
    displayCgst > 0 && showGstInfo
      ? `<div class="tot-row"><span>CGST</span><span>${fmtN(displayCgst)}</span></div>` : "",
    displaySgst > 0 && showGstInfo
      ? `<div class="tot-row"><span>SGST</span><span>${fmtN(displaySgst)}</span></div>` : "",
    displayIgst > 0 && showGstInfo
      ? `<div class="tot-row"><span>IGST</span><span>${fmtN(displayIgst)}</span></div>` : "",
    roundOffCharge
      ? `<div class="tot-row"><span>${roundOffCharge.name || roundOffCharge.ledgerName}</span><span>${roundOffCharge.type === "deduct" ? "- " : "+ "}${fmtN(roundOffCharge.amount)}</span></div>` : "",
    `<div class="tot-row grand"><span>Total</span><span>${fmtN(inv?.grandTotal)}</span></div>`,
    `<div class="tot-row paid"><span>Paid</span><span>${fmtN(inv?.amountPaid)}</span></div>`,
    Number(inv?.balanceDue) > 0
      ? `<div class="tot-row due"><span>Balance Due</span><span>${fmtN(inv?.balanceDue)}</span></div>` : "",
  ].join("");

  const bankHtml = showBank && co?.bankAccount ? `
    <div class="bank">
      <div class="sec-label">Bank Details</div>
      <div>${co.bankName ? co.bankName + " — " : ""}A/C: ${co.bankAccount}</div>
      ${co.bankIfsc ? `<div>IFSC: ${co.bankIfsc}${co.bankBranch ? " | Branch: " + co.bankBranch : ""}</div>` : ""}
    </div>` : "";

  const sigHtml = showSig ? `
    <div class="sigs">
      <div class="sig-blk"><div class="sig-line"></div><div class="sig-lbl">Customer Signature</div></div>
      <div class="sig-blk"><div class="sig-line"></div><div class="sig-lbl">${coName ? `For ${coName}<br>` : ""}Authorised Signatory</div></div>
    </div>` : "";

  const notesHtml = inv?.notes ? `<div class="terms"><div class="sec-label">Notes / Additional Details</div><div style="white-space: pre-wrap;">${inv.notes}</div></div>` : "";
  const termsHtml = terms ? `<div class="terms"><div class="sec-label">Terms &amp; Conditions</div><div style="white-space: pre-wrap;">${terms}</div></div>` : "";
  const footerHtml = showFooter && co?.billFooter ? `<div class="bill-ftr">${co.billFooter}</div>` : "";

  return `<div class="invoice">
  <div class="inv-header">
    <div class="co-info">${logoHtml}<div class="co-text">${coName ? `<div class="co-name">${coName}</div>` : ""}${coAddr ? `<div class="co-addr">${coAddr}</div>` : ""}${coGstin ? `<div class="co-gstin">${coGstin}</div>` : ""}${co?.phone ? `<div class="co-phone">${co.phone}</div>` : ""}</div></div>
    <div class="inv-meta"><div class="inv-title">${billTitle}</div><div class="inv-num">#${inv?.invoiceNumber || ""}</div><div class="inv-date">Date: ${inv?.date ? new Date(inv.date).toLocaleDateString("en-IN") : ""}</div></div>
  </div>
  <div class="inv-body">
    <div class="bill-to">
      <div class="bt-label">Bill To</div>
      <div class="bt-name">${inv?.partyName || inv?.customerName || "—"}</div>
      ${showPartyGstin && inv?.partyGstin ? `<div class="bt-gstin">GSTIN: ${inv.partyGstin}</div>` : ""}
      ${inv?.billingAddress ? `<div class="bt-addr">${inv.billingAddress}</div>` : ""}
    </div>
    <div class="table-wrap">
      <table class="items-tbl">
        <thead><tr>
          <th class="tc col-num">#</th>
          <th class="tl col-item">Item</th>
          ${showHsn ? '<th class="tc col-hsn">HSN</th>' : ""}
          <th class="tr col-qty">Qty</th>
          <th class="tr col-rate">Rate</th>
          ${hasDiscount ? '<th class="tr col-disc">Disc%</th>' : ""}
          ${showGstInfo ? '<th class="tr col-gst">GST%</th>' : ""}
          <th class="tr col-amt">Amount</th>
        </tr></thead>
        <tbody>${itemRows}</tbody>
      </table>
    </div>
    <div class="inv-footer"><div class="totals">${totalsHtml}</div></div>
    ${notesHtml}${termsHtml}${bankHtml}${sigHtml}${footerHtml}
  </div>
</div>`;
}

const BASE_CSS = `
  *{margin:0;padding:0;box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact;}
  .invoice{width:100%;max-width:100%;color:inherit;}
  .tr{text-align:right !important;white-space:nowrap;}
  .tl{text-align:left !important;}
  .tc{text-align:center !important;white-space:nowrap;}
  .inv-header{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;margin-bottom:14px;}
  .co-info{display:flex;align-items:flex-start;gap:10px;flex:1 1 0%;min-width:0;}
  .co-text{flex:1 1 0%;min-width:0;overflow-wrap:break-word;word-break:break-word;}
  .co-logo{height:48px;width:auto;max-width:96px;object-fit:contain;flex-shrink:0;}
  .inv-meta{flex:0 0 auto;text-align:right;max-width:45%;}
  .inv-title{font-weight:700;line-height:1.15;white-space:nowrap;}
  .inv-num{font-family:monospace;font-size:.9em;margin-top:3px;white-space:nowrap;}
  .inv-date{font-size:.88em;color:#555;margin-top:2px;white-space:nowrap;}
  .inv-body{width:100%;}
  .bill-to{padding:8px 0;margin-bottom:14px;border-top:1px solid #e5e7eb;border-bottom:1px solid #e5e7eb;}
  .bt-label{font-size:.75em;text-transform:uppercase;color:#6b7280;margin-bottom:2px;letter-spacing:.04em;}
  .bt-name{font-weight:700;font-size:1.05em;}
  .bt-gstin,.bt-addr{font-size:.85em;color:#555;margin-top:2px;overflow-wrap:break-word;}
  .table-wrap{width:100%;overflow-x:auto;}
  .items-tbl{width:100%;border-collapse:collapse;margin-bottom:14px;table-layout:auto;}
  .items-tbl th,.items-tbl td{vertical-align:top;word-break:normal;overflow-wrap:break-word;}
  .items-tbl th.tr,.items-tbl td.tr{text-align:right !important;white-space:nowrap;}
  .items-tbl th.tl,.items-tbl td.tl{text-align:left !important;}
  .items-tbl th.tc,.items-tbl td.tc{text-align:center !important;white-space:nowrap;}
  .col-num{width:26px;}
  .col-item{width:auto;}
  .col-hsn,.col-qty,.col-rate,.col-disc,.col-gst,.col-amt{width:1%;white-space:nowrap;}
  .inv-footer{display:flex;justify-content:flex-end;margin-bottom:14px;width:100%;}
  .totals{width:100%;max-width:280px;margin-left:auto;}
  .tot-row{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:2.5px 0;font-size:.9em;}
  .tot-row span:last-child{white-space:nowrap;text-align:right;}
  .tot-row.grand{font-weight:700;font-size:1.05em;border-top:1px solid #9ca3af;padding-top:5px;margin-top:3px;}
  .tot-row.paid{color:#16a34a;}
  .tot-row.due{color:#dc2626;font-weight:600;}
  .tot-row.disc{color:#dc2626;}
  .bank{font-size:.83em;color:#444;margin-bottom:12px;padding-top:10px;border-top:1px solid #e5e7eb;}
  .sec-label{font-weight:600;font-size:.75em;text-transform:uppercase;color:#6b7280;margin-bottom:4px;letter-spacing:.04em;}
  .sigs{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;margin-top:30px;}
  .sig-blk{text-align:center;min-width:110px;max-width:45%;}
  .sig-line{border-bottom:1px solid #9ca3af;width:140px;max-width:100%;height:38px;margin:0 auto 5px;}
  .sig-lbl{font-size:.78em;color:#6b7280;line-height:1.3;}
  .terms{margin-top:10px;font-size:.8em;color:#6b7280;padding-top:8px;border-top:1px solid #e5e7eb;}
  .bill-ftr{margin-top:14px;text-align:center;font-size:.83em;color:#6b7280;border-top:1px solid #e5e7eb;padding-top:8px;}
`;

const ON_SCREEN_MOBILE_CSS = `
  @media screen and (max-width: 640px) {
    #invoice-print .inv-template-wrapper {
      font-size: 11px !important;
      padding: 12px !important;
    }
    #invoice-print .inv-template-wrapper.is-bleed-header {
      padding: 0 0 12px 0 !important;
    }
    #invoice-print .inv-template-wrapper.is-bleed-header .inv-header {
      padding: 14px 12px !important;
    }
    #invoice-print .inv-template-wrapper.is-bleed-header .inv-body {
      padding: 10px 12px 0 !important;
    }
    #invoice-print .inv-title {
      font-size: 1.15em !important;
    }
    #invoice-print .co-logo {
      height: 36px !important;
    }
    #invoice-print .items-tbl th,
    #invoice-print .items-tbl td {
      padding: 4px 3px !important;
      font-size: 10px !important;
    }
    #invoice-print .col-num {
      width: 18px !important;
    }
    #invoice-print .totals {
      max-width: 100% !important;
    }
    #invoice-print .sig-blk {
      min-width: 90px !important;
    }
    #invoice-print .sig-line {
      width: 100px !important;
      height: 30px !important;
    }
  }
`;

const PRINT_CSS: Record<string, string> = {
  a4_1: `${BASE_CSS}
    body{font-family:Arial,sans-serif;font-size:12.5px;padding:14mm;width:100%;max-width:210mm;margin:0 auto;color:#000;background:#fff}
    .co-name{font-size:1.25em;font-weight:700}
    .co-addr,.co-gstin,.co-phone{font-size:.85em;color:#444;margin-top:2px}
    .inv-title{font-size:1.5em;font-weight:700;color:#4f46e5}
    .items-tbl th{background:#f3f4f6;padding:6px 7px;border:1px solid #d1d5db;font-size:.84em}
    .items-tbl td{padding:5px 7px;border:1px solid #e5e7eb;font-size:.9em}
    @page{size:A4 portrait;margin:0}`,

  a4_2: `${BASE_CSS}
    body{font-family:Arial,sans-serif;font-size:12.5px;width:100%;max-width:210mm;margin:0 auto;color:#000;background:#fff;padding:0 0 14mm 0}
    .inv-header{background:#4f46e5;color:#fff;padding:12mm 14mm 10mm;margin-bottom:0}
    .co-name{font-size:1.25em;font-weight:700;color:#fff}
    .co-addr,.co-gstin,.co-phone{font-size:.85em;color:rgba(255,255,255,.8);margin-top:2px}
    .inv-title{font-size:1.45em;font-weight:700;color:#fff}
    .inv-num,.inv-date{color:rgba(255,255,255,.85)}
    .inv-body{padding:12px 14mm 0}
    .bill-to{margin:0 0 12px;border-top:2px solid #4f46e5;border-bottom:none;padding:8px 0}
    .items-tbl th{padding:7px 7px;border-bottom:2px solid #4f46e5;color:#4f46e5;font-size:.84em;background:none}
    .items-tbl td{padding:6px 7px;border-bottom:1px solid #f3f4f6;font-size:.9em}
    .items-tbl tbody tr:nth-child(even) td{background:#f5f3ff}
    .tot-row.grand{color:#4f46e5}
    .inv-footer{margin:12px 0}
    @page{size:A4 portrait;margin:0}`,

  a4_3: `${BASE_CSS}
    body{font-family:Georgia,'Times New Roman',serif;font-size:12px;padding:16mm;width:100%;max-width:210mm;margin:0 auto;color:#111;background:#fff}
    .co-name{font-size:1.3em;font-weight:700;letter-spacing:.02em}
    .co-addr,.co-gstin,.co-phone{font-size:.85em;color:#555;margin-top:2px}
    .inv-title{font-size:1.35em;font-weight:400;letter-spacing:.1em;text-transform:uppercase}
    .bill-to{border-top:2px solid #111;border-bottom:1px solid #ccc;padding:8px 0}
    .items-tbl th{padding:6px 5px;border-bottom:2px solid #111;font-size:.82em;text-transform:uppercase;letter-spacing:.04em;background:none}
    .items-tbl td{padding:5px 5px;border-bottom:1px solid #e5e7eb;font-size:.9em}
    .tot-row.grand{border-top:2px solid #111}
    @page{size:A4 portrait;margin:0}`,

  a5_1: `${BASE_CSS}
    body{font-family:Arial,sans-serif;font-size:10.5px;padding:9mm;width:100%;max-width:148mm;margin:0 auto;color:#000;background:#fff}
    .co-logo{height:38px;max-width:76px}
    .co-name{font-size:1.18em;font-weight:700}
    .co-addr,.co-gstin,.co-phone{font-size:.86em;color:#555;margin-top:1.5px}
    .inv-header{margin-bottom:10px;gap:10px}
    .inv-title{font-size:1.25em;font-weight:700;color:#4f46e5}
    .bill-to{padding:6px 0;margin-bottom:10px}
    .col-num{width:22px}
    .items-tbl{margin-bottom:10px}
    .items-tbl th{background:#f3f4f6;padding:4px 4px;border:1px solid #d1d5db;font-size:.82em}
    .items-tbl td{padding:3.5px 4px;border:1px solid #e5e7eb;font-size:.88em}
    .totals{max-width:225px}
    .tot-row{font-size:.9em}
    .sigs{margin-top:22px}.sig-blk{min-width:95px}.sig-line{width:110px;height:30px}
    @page{size:A5 portrait;margin:0}`,

  a5_2: `${BASE_CSS}
    body{font-family:Arial,sans-serif;font-size:10px;padding:8mm;width:100%;max-width:148mm;margin:0 auto;color:#000;background:#fff}
    .co-logo{height:34px;max-width:72px}
    .co-name{font-size:1.18em;font-weight:700}
    .co-addr,.co-gstin,.co-phone{font-size:.86em;color:#555;margin-top:1.5px}
    .inv-title{font-size:1.2em;font-weight:700;color:#374151}
    .inv-header{margin-bottom:10px;gap:10px}
    .bill-to{padding:5px 0;margin-bottom:9px}
    .col-num{width:22px}
    .items-tbl{margin-bottom:10px}
    .items-tbl th{background:#374151;color:#fff;padding:4px 4px;border:none;font-size:.82em}
    .items-tbl td{padding:3.5px 4px;border-bottom:1px solid #f3f4f6;font-size:.88em}
    .items-tbl tbody tr:nth-child(even) td{background:#f9fafb}
    .totals{max-width:220px}
    .tot-row{padding:2px 0;font-size:.9em}
    .sigs{margin-top:18px}.sig-blk{min-width:95px}.sig-line{width:105px;height:28px}
    @page{size:A5 portrait;margin:0}`,

  a5_3: `${BASE_CSS}
    body{font-family:'Segoe UI',Arial,sans-serif;font-size:10px;padding:0 0 9mm 0;width:100%;max-width:148mm;margin:0 auto;color:#000;background:#fff}
    .inv-header{background:#1e293b;color:#fff;padding:7mm 8mm 6mm;margin-bottom:0;gap:10px}
    .co-logo{height:34px;max-width:72px}
    .co-name{font-size:1.18em;font-weight:700;color:#fff}
    .co-addr,.co-gstin,.co-phone{font-size:.86em;color:rgba(255,255,255,.75);margin-top:1.5px}
    .inv-title{font-size:1.2em;font-weight:700;color:#fff}
    .inv-num,.inv-date{color:rgba(255,255,255,.8)}
    .inv-body{padding:9px 8mm 0}
    .bill-to{margin:0 0 9px;border-top:2px solid #1e293b;border-bottom:none;padding:5px 0}
    .col-num{width:22px}
    .items-tbl{margin-bottom:10px}
    .items-tbl th{padding:4px 4px;border-bottom:2px solid #1e293b;color:#1e293b;font-size:.82em;background:none}
    .items-tbl td{padding:3.5px 4px;border-bottom:1px solid #f1f5f9;font-size:.88em}
    .totals{max-width:220px}
    .tot-row{font-size:.9em}.tot-row.grand{color:#1e293b}
    .inv-footer{margin:10px 0}
    .sigs{margin-top:18px}.sig-blk{min-width:95px}.sig-line{width:105px;height:28px}
    @page{size:A5 portrait;margin:0}`,

  thermal_1: `${BASE_CSS}
    body{font-family:'Courier New',Courier,monospace;font-size:11px;padding:3mm;width:80mm;max-width:80mm;margin:0 auto;color:#000;background:#fff}
    .inv-header{display:block;text-align:center;border-bottom:1px dashed #000;padding-bottom:7px;margin-bottom:7px}
    .co-info{display:block;text-align:center}
    .co-logo{height:42px;display:block;margin:0 auto 5px}
    .co-name{font-size:1.1em;font-weight:700;text-transform:uppercase;letter-spacing:.05em}
    .co-addr,.co-gstin,.co-phone{font-size:.88em}
    .inv-meta{text-align:center;margin-top:5px;max-width:100%}
    .inv-title{font-weight:700;text-transform:uppercase;font-size:1em;white-space:normal}
    .bill-to{border-top:1px dashed #000;border-bottom:1px dashed #000;padding:5px 0;margin-bottom:6px}
    .bt-label{font-size:.78em}
    .items-tbl th{border-top:1px dashed #000;border-bottom:1px dashed #000;padding:2px 2px;font-size:.85em;background:none}
    .items-tbl td{padding:2px 2px;border:none;font-size:.9em}
    .inv-footer{display:block;border-top:1px dashed #000;padding-top:6px;margin-top:4px}
    .bank{margin-bottom:6px;border-bottom:1px dashed #000;padding-bottom:5px;font-size:.85em}
    .totals{width:100%;max-width:100%}
    .tot-row{font-size:.9em}
    .tot-row.grand{font-size:1em;font-weight:700;border-top:1px solid #000;padding-top:3px}
    .sigs{display:block;text-align:center;margin-top:14px}
    .sig-blk{display:inline-block;margin:0 8px;min-width:0;max-width:none}
    .sig-line{width:90px;height:30px;margin:0 auto}
    .terms{font-size:.8em;border-top:1px dashed #000;padding-top:5px;margin-top:8px}
    .bill-ftr{border-top:1px dashed #000;padding-top:5px;margin-top:8px;font-size:.85em}
    @page{size:80mm auto;margin:0}`,

  thermal_2: `${BASE_CSS}
    body{font-family:'Courier New',Courier,monospace;font-size:11px;padding:3mm;width:80mm;max-width:80mm;margin:0 auto;color:#000;background:#fff}
    .inv-header{display:block;text-align:center;border-bottom:1px solid #000;padding-bottom:6px;margin-bottom:6px}
    .co-info{display:block;text-align:center}
    .co-logo{height:38px;display:block;margin:0 auto 4px}
    .co-name{font-size:1.1em;font-weight:700}
    .co-addr,.co-gstin,.co-phone{font-size:.88em}
    .inv-meta{text-align:center;margin-top:4px;max-width:100%}
    .inv-title{font-weight:700;text-transform:uppercase;white-space:normal}
    .bill-to{border-top:1px solid #000;border-bottom:1px solid #000;padding:4px 0;margin-bottom:5px}
    .items-tbl th{border-top:1px solid #000;border-bottom:1px solid #000;padding:2px;font-size:.85em;background:none}
    .items-tbl td{padding:2px;border:none;font-size:.9em}
    .inv-footer{display:block;border-top:1px solid #000;padding-top:5px;margin-top:3px}
    .bank{display:none}
    .totals{width:100%;max-width:100%}
    .tot-row.grand{font-weight:700;border-top:1px solid #000;padding-top:3px}
    .sigs{display:block;text-align:center;margin-top:12px}
    .sig-blk{display:inline-block;margin:0 8px;min-width:0;max-width:none}
    .sig-line{width:84px;height:28px;margin:0 auto}
    .terms{font-size:.8em;border-top:1px solid #000;padding-top:4px}
    .bill-ftr{border-top:1px solid #000;padding-top:4px;margin-top:6px;font-size:.85em}
    @page{size:80mm auto;margin:0}`,

  thermal_3: `${BASE_CSS}
    body{font-family:'Courier New',Courier,monospace;font-size:11px;padding:2mm;width:80mm;max-width:80mm;margin:0 auto;color:#000;background:#fff}
    .inv-header{display:block;text-align:center;margin-bottom:5px}
    .co-info{display:block;text-align:center}
    .co-logo{display:none}
    .co-name{font-size:1.15em;font-weight:700;text-transform:uppercase;letter-spacing:1px}
    .co-addr,.co-gstin,.co-phone{display:none}
    .inv-meta{text-align:center;margin-top:3px;max-width:100%}
    .inv-title{font-weight:700;text-transform:uppercase;white-space:normal}
    .bill-to{padding:3px 0;margin-bottom:4px;border-top:1px dashed #000;border-bottom:none}
    .bt-gstin,.bt-addr{display:none}
    .items-tbl th{border-top:1px dashed #000;border-bottom:1px dashed #000;padding:2px;background:none;font-size:.85em}
    .items-tbl td{padding:1px 2px;border:none;font-size:.9em}
    .inv-footer{display:block;border-top:1px dashed #000;padding-top:3px}
    .bank{display:none}
    .totals{width:100%;max-width:100%}
    .tot-row.grand{font-weight:700;border-top:1px solid #000;padding-top:3px}
    .sigs{display:block;text-align:center;margin-top:10px}
    .sig-blk{display:inline-block;margin:0 6px;min-width:0;max-width:none}
    .sig-line{width:78px;height:26px;margin:0 auto}
    .terms{display:none}
    .bill-ftr{text-align:center;border-top:1px dashed #000;padding-top:4px;margin-top:6px}
    @page{size:80mm auto;margin:0}`
};

function InvoiceDocument({ invoice, company, copyLabel, batches = [] }: { invoice: any; company: any; copyLabel?: string; batches?: any[] }) {
  const ps = loadPrintSettings();
  const isKaccha = invoice?.isKaccha === true || invoice?.isKaccha === "true";
  const showLogo = ps.showLogo !== false;
  const showGstin = !isKaccha && ps.showGstin !== false;
  const showPartyGstin = !isKaccha && ps.showPartyGstin !== false;
  const showHsnCode = !isKaccha && ps.showHsnCode !== false;
  const showBankDetails = !isKaccha && ps.showBankDetails !== false;
  const showSignatureLine = ps.showSignatureLine !== false;
  const showFooter = ps.showFooter !== false;
  const showAddress = ps.showAddress !== false;
  const showGstInfo = !isKaccha;
  const billTitle = isKaccha ? (company?.kacchaInvoiceName || "ESTIMATE") : (ps.billTitle || "TAX INVOICE");
  const termsAndConditions = ps.termsAndConditions || "";
  
  const hasDiscount = (invoice?.items || []).some((item: any) => Number(item.discountPct) > 0) || Number(invoice?.totalDiscount) > 0;

  const otherChargesList = (() => {
    try { return JSON.parse(invoice?.otherCharges || "[]"); } catch { return []; }
  })();

  // Use pre-tax base amounts (matching gst.ts) to apportion assessable charges
  const totalItemValue = (invoice?.items || []).reduce((sum: number, i: any) => {
    const qty = Number(i.quantity) || 0;
    const rate = Number(i.rate) || 0;
    const disc = Number(i.discountPct) || 0;
    const gstPct = Number(i.gstPct) || 0;
    const baseRate = i.gstInclusive && gstPct > 0 ? Number((rate / (1 + gstPct / 100)).toFixed(2)) : rate;
    const subtotal = qty * baseRate;
    return sum + subtotal * (1 - disc / 100);
  }, 0) || 0;

  const assessableCharges = otherChargesList.filter((c: any) => c.gstCalculationMethod === 'assessable_value');
  const totalAssessableAmount = assessableCharges.reduce((sum: number, c: any) => sum + (c.type === 'deduct' ? -Number(c.amount) : Number(c.amount)), 0);
  const baseTaxableTotal = totalItemValue;
  const chargeWithGst = otherChargesList.find((c: any) => Number(c.gstRate) > 0 || c.gstCalculationMethod === 'flat_rate' || c.gstCalculationMethod === 'assessable_value');
  const chargeName = chargeWithGst ? (chargeWithGst.name || chargeWithGst.ledgerName) : "Additional Field";

  const isInterstate = invoice?.isInterstate === true || invoice?.isInterstate === "true";
  let baseCgst = 0;
  let baseSgst = 0;
  let baseIgst = 0;
  (invoice?.items || []).forEach((item: any) => {
    const qty = Number(item.quantity) || 0;
    const rate = Number(item.rate) || 0;
    const discPct = Number(item.discountPct) || 0;
    const gstPct = Number(item.gstPct) || 0;
    const baseRate = item.gstInclusive && gstPct > 0 ? Number((rate / (1 + gstPct / 100)).toFixed(2)) : rate;
    const baseAmount = qty * baseRate * (1 - discPct / 100);
    const apportioned = totalItemValue > 0 ? (baseAmount / totalItemValue) * totalAssessableAmount : 0;
    const baseTaxableAmount = Number(item.taxableAmount || 0) - apportioned;

    if (isInterstate) {
      baseIgst += Number(((baseTaxableAmount * gstPct) / 100).toFixed(2));
    } else {
      baseCgst += Number(((baseTaxableAmount * (gstPct / 2)) / 100).toFixed(2));
      baseSgst += Number(((baseTaxableAmount * (gstPct / 2)) / 100).toFixed(2));
    }
  });
  baseCgst = Number(baseCgst.toFixed(2));
  baseSgst = Number(baseSgst.toFixed(2));
  baseIgst = Number(baseIgst.toFixed(2));

  const displayCgst = Number(invoice?.totalCgst || 0);
  const displaySgst = Number(invoice?.totalSgst || 0);
  const displayIgst = Number(invoice?.totalIgst || 0);

  return (
    <div className="bg-white border rounded-xl p-4 sm:p-8 max-w-3xl mx-auto text-black" id="invoice-print">
      {copyLabel && (
        <div className="text-right text-xs font-semibold text-gray-500 mb-2 uppercase tracking-wider">{copyLabel}</div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-4 mb-6 sm:mb-8">
        <div className="flex items-start gap-3">
          {showLogo && company?.logoUrl && (
            <img src={company.logoUrl} alt="Logo" className="h-14 w-auto object-contain shrink-0" />
          )}
          <div>
            <h2 className="text-lg sm:text-xl font-bold">{company?.companyName || company?.name || "Company Name"}</h2>
            {showAddress && (
              <p className="text-xs sm:text-sm text-gray-600 whitespace-pre-line">
                {company?.address}{company?.city ? `, ${company.city}` : ""}{company?.state ? `, ${company.state}` : ""}{company?.pincode ? ` - ${company.pincode}` : ""}
              </p>
            )}
            {showGstin && company?.gstin && <p className="text-xs sm:text-sm">GSTIN: {company.gstin}</p>}
            {company?.phone && <p className="text-xs sm:text-sm">{company.phone}</p>}
            {company?.email && <p className="text-xs sm:text-sm">{company.email}</p>}
          </div>
        </div>
        <div className="sm:text-right">
          <h1 className="text-xl sm:text-2xl font-bold text-primary">{billTitle}</h1>
          <p className="font-mono text-sm">#{invoice.invoiceNumber}</p>
          <p className="text-sm">{formatDate(invoice.date)}</p>
        </div>
      </div>

      {/* Bill To */}
      <div className="border-t border-b py-3 mb-5">
        <p className="text-xs text-gray-500 uppercase font-semibold mb-1">Bill To</p>
        <p className="font-semibold">{invoice.partyName}</p>
        {showPartyGstin && invoice.partyGstin && <p className="text-sm">GSTIN: {invoice.partyGstin}</p>}
        {invoice.billingAddress && <p className="text-sm text-gray-600">{invoice.billingAddress}</p>}
      </div>

      {/* Items */}
      <div className="overflow-x-auto -mx-4 sm:mx-0">
        <table className="w-full text-sm mb-6 min-w-[500px] px-4 sm:px-0">
          <thead>
            <tr className="border-b">
              <th className="text-center py-2 pl-4 sm:pl-0 font-semibold w-8">#</th>
              <th className="text-left py-2 font-semibold">Item</th>
              {showHsnCode && <th className="text-center py-2 font-semibold w-20">HSN</th>}
              <th className="text-right py-2 font-semibold whitespace-nowrap">Qty</th>
              <th className="text-right py-2 font-semibold whitespace-nowrap">Rate</th>
              {hasDiscount && <th className="text-right py-2 font-semibold whitespace-nowrap">Disc%</th>}
              {showGstInfo && <th className="text-right py-2 font-semibold whitespace-nowrap">GST%</th>}
              <th className="text-right py-2 pr-4 sm:pr-0 font-semibold whitespace-nowrap">Total</th>
            </tr>
          </thead>
          <tbody>
            {invoice.items?.map((item: any, i: number) => {
              const qty = Number(item.quantity) || 0;
              const rate = Number(item.rate) || 0;
              const discPct = Number(item.discountPct) || 0;
              const factor = 1 - discPct / 100;
              const gstPct = Number(item.gstPct) || 0;
              // Use pre-tax base rate for apportionment (same as totalItemValue above)
              const isInclusive = (item.gstInclusive === true || item.gstInclusive === "true") && gstPct > 0;
              const baseRate = isInclusive ? Number((rate / (1 + gstPct / 100)).toFixed(2)) : rate;
              const baseAmount = qty * baseRate * factor;

              return (
                <tr key={i} className="border-b align-top">
                  <td className="py-2 pl-4 sm:pl-0 text-center">{i + 1}</td>
                  <td className="py-2 text-left">
                    <div>{item.itemName}</div>
                      {item.batchId && getBatchName(item.batchId, batches) ? (
                        <div className="text-xs text-blue-600 font-medium">{getBatchName(item.batchId, batches)}</div>
                      ) : null}
                      {item.description && <div className="text-xs text-gray-500 italic mt-0.5">{item.description}</div>}
                  </td>
                  {showHsnCode && <td className="py-2 text-center text-gray-500 whitespace-nowrap">{item.hsnCode}</td>}
                  <td className="py-2 text-right whitespace-nowrap">{item.quantity} {item.unit}</td>
                  <td className="py-2 text-right whitespace-nowrap">{formatCurrency(itemBaseRate(item))}</td>
                  {hasDiscount && <td className="py-2 text-right whitespace-nowrap">{item.discountPct}%</td>}
                  {showGstInfo && <td className="py-2 text-right whitespace-nowrap">{item.gstPct}%</td>}
                  <td className="py-2 text-right pr-4 sm:pr-0 font-medium whitespace-nowrap">{formatCurrency(baseAmount)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Totals */}
      <div className="flex justify-end mb-4">
        <div className="w-full sm:w-64 space-y-1 text-sm border rounded-lg p-3 sm:border-none sm:rounded-none sm:p-0">
          <div className="flex justify-between"><span className="text-gray-600">Taxable</span><span>{formatCurrency(baseTaxableTotal)}</span></div>
          {Number(invoice.totalDiscount) > 0 && (
            <div className="flex justify-between text-red-600"><span>Discount</span><span>-{formatCurrency(invoice.totalDiscount)}</span></div>
          )}
          {(() => {
            let parsedCharges: {name?: string; ledgerName?: string; amount: number; type?: string}[] = [];
            try { parsedCharges = JSON.parse(invoice.otherCharges || "[]"); } catch {}
            const nonRoundOff = parsedCharges.filter(c => (c.name || c.ledgerName || "").toLowerCase() !== "round off");
            const roundOff = parsedCharges.find(c => (c.name || c.ledgerName || "").toLowerCase() === "round off");

            return (
              <>
                {nonRoundOff.map((c: any, i: number) => (
                  <div key={i} className="flex justify-between">
                    <span className="text-gray-600">{c.name || c.ledgerName || "Other Charges"}</span>
                    <span>{c.type === "deduct" ? "- " : "+ "}{formatCurrency(Number(c.amount))}</span>
                  </div>
                ))}
                {displayCgst > 0 && showGstInfo && (
                  <div className="flex justify-between"><span className="text-gray-600">CGST</span><span>{formatCurrency(displayCgst)}</span></div>
                )}
                {displaySgst > 0 && showGstInfo && (
                  <div className="flex justify-between"><span className="text-gray-600">SGST</span><span>{formatCurrency(displaySgst)}</span></div>
                )}
                {displayIgst > 0 && showGstInfo && (
                  <div className="flex justify-between"><span className="text-gray-600">IGST</span><span>{formatCurrency(displayIgst)}</span></div>
                )}
                {roundOff && (
                  <div className="flex justify-between">
                    <span className="text-gray-600">{roundOff.name || roundOff.ledgerName}</span>
                    <span>{roundOff.type === "deduct" ? "- " : "+ "}{formatCurrency(Number(roundOff.amount))}</span>
                  </div>
                )}
              </>
            );
          })()}
          <div className="flex justify-between font-bold text-base border-t pt-2 mt-1">
            <span>Total</span><span>{formatCurrency(invoice.grandTotal)}</span>
          </div>
          <div className="flex justify-between text-green-600">
            <span>Paid</span><span>{formatCurrency(invoice.amountPaid)}</span>
          </div>
          {Number(invoice.balanceDue) > 0 && (
            <div className="flex justify-between font-semibold text-red-600">
              <span>Balance Due</span><span>{formatCurrency(invoice.balanceDue)}</span>
            </div>
          )}
        </div>
      </div>

      {/* Payment details */}
      {invoice.payments?.length > 0 && (
        <div className="mt-4 pt-4 border-t">
          <p className="text-sm font-semibold mb-2">Payment Details</p>
          {invoice.payments.map((p: any, i: number) => {
            const modeLabel = BASE_PAYMENT_MODES.find(m => m.value === p.mode)?.label
              ?? (p.mode === "receipt_voucher" ? "Receipt Voucher" : p.mode?.replace(/_/g, " ") ?? "");
            return (
              <p key={i} className="text-sm text-gray-500 capitalize">
                {modeLabel}: {formatCurrency(p.amount)}{p.reference ? ` (Ref: ${p.reference})` : ""}
              </p>
            );
          })}
        </div>
      )}

      {/* Notes */}
        {invoice?.notes && (
          <div className="mt-4 pt-3 border-t">
            <p className="text-xs font-semibold text-gray-500 mb-1">Notes / Additional Details</p>
            <p className="text-xs text-gray-500 whitespace-pre-line">{invoice.notes}</p>
          </div>
        )}

      {/* Terms */}
      {termsAndConditions && (
        <div className="mt-4 pt-3 border-t">
          <p className="text-xs font-semibold text-gray-500 mb-1">Terms & Conditions</p>
          <p className="text-xs text-gray-500 whitespace-pre-line">{termsAndConditions}</p>
        </div>
      )}

      {/* Bank details */}
      {showBankDetails && company?.bankAccount && (
        <div className="mt-4 pt-4 border-t">
          <p className="text-sm font-semibold mb-1">Bank Details</p>
          <p className="text-sm text-gray-600">{company.bankName} — A/C: {company.bankAccount}</p>
          {company.bankIfsc && (
            <p className="text-sm text-gray-600">IFSC: {company.bankIfsc}{company.bankBranch ? ` | Branch: ${company.bankBranch}` : ""}</p>
          )}
        </div>
      )}


      {/* Signature */}
      {showSignatureLine && (
        <div className="mt-8 flex justify-between text-sm text-gray-500">
          <div className="text-center">
            <div className="border-t border-gray-400 mt-8 pt-1 w-32 sm:w-36">Customer Signature</div>
          </div>
          <div className="text-center">
            <div className="border-t border-gray-400 mt-8 pt-1 w-36 sm:w-48">
              For {company?.companyName || company?.name || ""}<br />Authorised Signatory
            </div>
          </div>
        </div>
      )}

      {/* Footer */}
      {showFooter && company?.billFooter && (
        <div className="mt-8 pt-4 border-t text-center text-sm text-gray-500">{company.billFooter}</div>
      )}
    </div>
  );
}

function AcknowledgmentDocument({ invoice, company }: { invoice: any; company: any }) {
  const ps = loadPrintSettings();
  const showLogo = ps.showLogo !== false;
  const amountPaid = Number(invoice.amountPaid) || 0;
  const grandTotal = Number(invoice.grandTotal) || 0;
  const isFullyPaid = amountPaid >= grandTotal;

  const otherChargesList = (() => {
    try { return JSON.parse(invoice?.otherCharges || "[]"); } catch { return []; }
  })();

  // Use pre-tax base amounts (matching gst.ts) to apportion assessable charges
  const totalItemValue = (invoice?.items || []).reduce((sum: number, i: any) => {
    const qty = Number(i.quantity) || 0;
    const rate = Number(i.rate) || 0;
    const disc = Number(i.discountPct) || 0;
    const gstPct = Number(i.gstPct) || 0;
    const baseRate = i.gstInclusive && gstPct > 0 ? Number((rate / (1 + gstPct / 100)).toFixed(2)) : rate;
    return sum + qty * baseRate * (1 - disc / 100);
  }, 0) || 0;

  const assessableCharges = otherChargesList.filter(c => c.gstCalculationMethod === 'assessable_value');
  const totalAssessableAmount = assessableCharges.reduce((sum, c) => sum + (c.type === 'deduct' ? -Number(c.amount) : Number(c.amount)), 0);
  const baseTaxableTotal = totalItemValue;
  const chargeWithGst = otherChargesList.find((c: any) => Number(c.gstRate) > 0 || c.gstCalculationMethod === 'flat_rate' || c.gstCalculationMethod === 'assessable_value');
  const chargeName = chargeWithGst ? (chargeWithGst.name || chargeWithGst.ledgerName) : "Additional Field";

  const isInterstate = invoice?.isInterstate === true || invoice?.isInterstate === "true";
  let baseCgst = 0;
  let baseSgst = 0;
  let baseIgst = 0;
  (invoice?.items || []).forEach((item: any) => {
    const qty = Number(item.quantity) || 0;
    const rate = Number(item.rate) || 0;
    const discPct = Number(item.discountPct) || 0;
    const gstPct = Number(item.gstPct) || 0;
    const baseRate = item.gstInclusive && gstPct > 0 ? Number((rate / (1 + gstPct / 100)).toFixed(2)) : rate;
    const baseAmount = qty * baseRate * (1 - discPct / 100);
    const apportioned = totalItemValue > 0 ? (baseAmount / totalItemValue) * totalAssessableAmount : 0;
    const baseTaxableAmount = Number(item.taxableAmount || 0) - apportioned;

    if (isInterstate) {
      baseIgst += Number(((baseTaxableAmount * gstPct) / 100).toFixed(2));
    } else {
      baseCgst += Number(((baseTaxableAmount * (gstPct / 2)) / 100).toFixed(2));
      baseSgst += Number(((baseTaxableAmount * (gstPct / 2)) / 100).toFixed(2));
    }
  });
  baseCgst = Number(baseCgst.toFixed(2));
  baseSgst = Number(baseSgst.toFixed(2));
  baseIgst = Number(baseIgst.toFixed(2));

  const displayCgst = Number(invoice?.totalCgst || 0);
  const displaySgst = Number(invoice?.totalSgst || 0);
  const displayIgst = Number(invoice?.totalIgst || 0);

  return (
    <div id="acknowledgment-print" className="bg-white border rounded-xl p-8 max-w-2xl mx-auto text-black text-sm">
      {/* Header */}
      <div className="flex justify-between items-start mb-6">
        <div className="flex items-start gap-3">
          {showLogo && company?.logoUrl && (
            <img src={company.logoUrl} alt="Logo" className="h-12 w-auto object-contain shrink-0" />
          )}
          <div>
            <p className="font-bold text-base">{company?.companyName || company?.name || ""}</p>
            {company?.address && <p className="text-xs text-gray-500">{company.address}{company?.city ? `, ${company.city}` : ""}{company?.state ? `, ${company.state}` : ""}</p>}
            {company?.gstin && <p className="text-xs text-gray-500">GSTIN: {company.gstin}</p>}
          </div>
        </div>
        <div className="text-right">
          <h1 className="text-xl font-bold uppercase tracking-wide text-gray-800">Acknowledgment</h1>
          <p className="text-xs text-gray-500 mt-0.5">Against Invoice #{invoice.invoiceNumber}</p>
          <p className="text-xs text-gray-500">{formatDate(invoice.date)}</p>
        </div>
      </div>

      {/* Party */}
      <div className="border rounded-lg px-4 py-3 mb-5 bg-gray-50">
        <p className="text-xs text-gray-400 uppercase font-semibold mb-0.5">Received From</p>
        <p className="font-semibold text-base">{invoice.partyName || invoice.customerName || "—"}</p>
      </div>

      {/* Items */}
      <table className="w-full mb-5 text-sm border-collapse">
        <thead>
          <tr className="border-b-2 border-gray-300">
            <th className="text-left py-2 font-semibold w-6">#</th>
            <th className="text-left py-2 font-semibold">Item Description</th>
            <th className="text-right py-2 font-semibold">Qty</th>
            <th className="text-right py-2 font-semibold">Rate</th>
            <th className="text-right py-2 font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {invoice.items?.map((item: any, i: number) => {
            const qty = Number(item.quantity) || 0;
            const rate = Number(item.rate) || 0;
            const discPct = Number(item.discountPct) || 0;
            const factor = 1 - discPct / 100;
            const gstPct = Number(item.gstPct) || 0;
            // Use pre-tax base rate for apportionment (same as totalItemValue above)
            const isInclusive = (item.gstInclusive === true || item.gstInclusive === "true") && gstPct > 0;
            const baseRate = isInclusive ? Number((rate / (1 + gstPct / 100)).toFixed(2)) : rate;
            const baseAmount = qty * baseRate * factor;

            return (
              <tr key={i} className="border-b border-gray-200">
                <td className="py-1.5">{i + 1}</td>
                <td className="py-1.5">{item.itemName}</td>
                <td className="py-1.5 text-right">{item.quantity} {item.unit}</td>
                <td className="py-1.5 text-right">{formatCurrency(itemBaseRate(item))}</td>
                <td className="py-1.5 text-right font-medium">{formatCurrency(baseAmount)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* Totals */}
      <div className="flex justify-end mb-6">
        <div className="w-56 space-y-1 text-sm">
          <div className="flex justify-between text-gray-500"><span>Taxable</span><span>{formatCurrency(baseTaxableTotal)}</span></div>
          {Number(invoice.totalDiscount) > 0 && <div className="flex justify-between text-red-500"><span>Discount</span><span>-{formatCurrency(invoice.totalDiscount)}</span></div>}
          {(() => {
            const nonRoundOff = otherChargesList.filter((c: any) => (c.name || c.ledgerName || "").toLowerCase() !== "round off");
            const roundOff = otherChargesList.find((c: any) => (c.name || c.ledgerName || "").toLowerCase() === "round off");

            return (
              <>
                {nonRoundOff.map((c: any, i: number) => (
                  <div key={i} className="flex justify-between text-gray-500">
                    <span>{c.name || c.ledgerName || "Other"}</span>
                    <span>{c.type === "deduct" ? "- " : "+ "}{formatCurrency(Number(c.amount))}</span>
                  </div>
                ))}
                {displayCgst > 0 && <div className="flex justify-between text-gray-500"><span>CGST</span><span>{formatCurrency(displayCgst)}</span></div>}
                {displaySgst > 0 && <div className="flex justify-between text-gray-500"><span>SGST</span><span>{formatCurrency(displaySgst)}</span></div>}
                {displayIgst > 0 && <div className="flex justify-between text-gray-500"><span>IGST</span><span>{formatCurrency(displayIgst)}</span></div>}
                {roundOff && (
                  <div className="flex justify-between text-gray-500">
                    <span>{roundOff.name || roundOff.ledgerName}</span>
                    <span>{roundOff.type === "deduct" ? "- " : "+ "}{formatCurrency(Number(roundOff.amount))}</span>
                  </div>
                )}
              </>
            );
          })()}
          <div className="flex justify-between font-bold text-base border-t pt-2 mt-1"><span>Total</span><span>{formatCurrency(grandTotal)}</span></div>
          <div className="flex justify-between text-green-600 font-medium"><span>Amount Received</span><span>{formatCurrency(amountPaid)}</span></div>
          {!isFullyPaid && (
            <div className="flex justify-between text-red-500 font-medium"><span>Balance Due</span><span>{formatCurrency(grandTotal - amountPaid)}</span></div>
          )}
        </div>
      </div>

      {/* Receipt Statement */}
      <div className="border-2 border-gray-300 rounded-lg p-4 mb-8 bg-gray-50">
        <p className="text-sm leading-relaxed text-gray-700">
          I / We hereby acknowledge the receipt of goods and{" "}
          {isFullyPaid
            ? <>an amount of <span className="font-bold text-black">{formatCurrency(amountPaid)}</span> (in full settlement) against Invoice <span className="font-semibold">#{invoice.invoiceNumber}</span> dated {formatDate(invoice.date)}.</>
            : <>a partial payment of <span className="font-bold text-black">{formatCurrency(amountPaid)}</span> against Invoice <span className="font-semibold">#{invoice.invoiceNumber}</span> dated {formatDate(invoice.date)}. Balance due: <span className="font-bold text-red-600">{formatCurrency(grandTotal - amountPaid)}</span>.</>
          }
          {" "}All goods have been received in good condition.
        </p>
      </div>

      {/* Signatures */}
      <div className="flex justify-between items-end mt-4">
        <div className="text-center space-y-2">
          <div className="h-12 border-b border-gray-400 w-40"></div>
          <p className="text-xs text-gray-500">Date: _______________</p>
        </div>
        <div className="text-center space-y-2">
          <div className="h-12 border-b border-gray-400 w-48"></div>
          <p className="text-xs text-gray-500">Customer Signature &amp; Stamp</p>
        </div>
        <div className="text-center space-y-2">
          <div className="h-12 border-b border-gray-400 w-48"></div>
          <p className="text-xs text-gray-500">
            For {company?.companyName || company?.name || ""}<br />
            <span className="text-gray-400">Authorised Signatory</span>
          </p>
        </div>
      </div>
    </div>
  );
}

export default function SaleInvoiceView() {
  const [, params] = useRoute("/sales/invoices/:id");
  const [, search] = useLocation();
  const id = Number(params?.id);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { data: invoice, isLoading } = useGetSaleInvoice(id, { query: { enabled: !!id } });
  const { data: company } = useGetCompanySettings();
  const { data: batches = [] } = useFetch<any[]>("/api/stock-batches");

  const [printDialogOpen, setPrintDialogOpen] = useState(false);
  const [copies, setCopies] = useState("1");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewHtml, setPreviewHtml] = useState<string>("");
  const [previewScale, setPreviewScale] = useState<number>(1);
  const [previewIframeHeight, setPreviewIframeHeight] = useState<number>(900);
  const previewContainerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [ps, setPs] = useState(loadPrintSettings());
  const defaultCopies = ps.invoiceCopies || "1";
  const copyLabelsStr = ps.copyLabels || "Original, Duplicate, Triplicate";
  const copyLabels = copyLabelsStr.split(",").map((s: string) => s.trim());
  const acknowledgmentEnabled = ps.printAcknowledgment === true;

  const paperType = (ps.printerType || "a4") as "a4" | "a5" | "thermal";
  const paperWidthPx = paperType === "thermal" ? 302 : paperType === "a5" ? 559 : 794;
  const isBleedHeader = (paperType === "a4" && (ps.layoutStyle || "1") === "2") || (paperType === "a5" && (ps.layoutStyle || "1") === "3");

  useEffect(() => {
    if (!previewOpen) return;
    const updateScale = () => {
      const container = previewContainerRef.current;
      if (!container) return;
      const availWidth = container.clientWidth - 16;
      if (availWidth > 0) {
        setPreviewScale(Math.min(1, Math.max(0.28, availWidth / paperWidthPx)));
      }
    };
    const t = setTimeout(updateScale, 30);
    window.addEventListener("resize", updateScale);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined" && previewContainerRef.current) {
      ro = new ResizeObserver(updateScale);
      ro.observe(previewContainerRef.current);
    }
    return () => {
      clearTimeout(t);
      window.removeEventListener("resize", updateScale);
      ro?.disconnect();
    };
  }, [previewOpen, paperWidthPx]);

  // Record payment dialog
  const [payDialogOpen, setPayDialogOpen] = useState(false);
  const [payAmount, setPayAmount] = useState("");
  const [payMode, setPayMode] = useState("cash");
  const [payRef, setPayRef] = useState("");
  const [payError, setPayError] = useState("");
  const [isSavingPay, setIsSavingPay] = useState(false);
  const [bankAccounts, setBankAccounts] = useState<{ value: string; label: string }[]>([]);

  useEffect(() => {
    customFetch<any>("/api/ledgers?group=Bank%20Accounts").then((data: any) => {
      if (Array.isArray(data)) setBankAccounts(data.map((l: any) => ({ value: `bank_${l.id}`, label: l.name })));
    }).catch(() => {});
  }, []);

  const allPaymentModes = [...BASE_PAYMENT_MODES, ...bankAccounts];

  const inv = invoice as any;
  const balanceDue = Number(inv?.balanceDue) || 0;

  const openPayDialog = () => {
    setPayAmount(String(balanceDue.toFixed(2)));
    setPayMode("cash");
    setPayRef("");
    setPayError("");
    setPayDialogOpen(true);
  };

  const handleRecordPayment = async () => {
    const amt = Number(payAmount);
    if (!amt || amt <= 0) { setPayError("Enter a valid amount"); return; }
    if (amt > balanceDue) { setPayError(`Amount cannot exceed balance due (${formatCurrency(balanceDue)})`); return; }
    setIsSavingPay(true);
    try {
      await customFetch(`/api/sale-invoices/${id}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: payMode, amount: amt, reference: payRef }),
      });
      await queryClient.invalidateQueries({ queryKey: getGetSaleInvoiceQueryKey(id) });
      toast({ title: "Payment recorded successfully" });
      setPayDialogOpen(false);
    } catch (err: any) {
      const msg = err?.data?.error || "Failed to record payment";
      toast({ title: "Error", description: msg, variant: "destructive" });
    } finally {
      setIsSavingPay(false);
    }
  };

  useEffect(() => {
    if (new URLSearchParams(search || "").get("print") === "1") {
      setPrintDialogOpen(true);
    }
  }, [search]);

  const handlePrintAcknowledgment = () => {
    const content = document.getElementById("acknowledgment-print")?.innerHTML || "";
    const html = `<!DOCTYPE html><html><head><title>Acknowledgment - ${inv?.invoiceNumber}</title><style>body{font-family:sans-serif;font-size:13px;padding:24px;color:#000;max-width:700px;margin:0 auto}table{border-collapse:collapse;width:100%}@media print{body{padding:0}}</style></head><body>${content}</body></html>`;
    const win = window.open("", "_blank");
    if (win) {
      win.document.write(html);
      win.document.close();
      win.print();
    }
  };

  const buildPrintHtml = (numCopies: number) => {
    const printerType = ps.printerType || "a4";
    const layoutStyle = ps.layoutStyle || "1";
    const cssKey = `${printerType}_${layoutStyle}`;
    const css = PRINT_CSS[cssKey] || PRINT_CSS["a4_1"];
    const invoiceBody = buildInvoiceHtml(inv, company, ps, batches);
    const elements: string[] = [];
    for (let i = 0; i < numCopies; i++) {
      const pageBreak = i > 0 ? `<div style="page-break-before:always"></div>` : "";
      const copyBadge = numCopies > 1
        ? `<div style="text-align:right;font-size:11px;font-weight:600;color:#999;margin-bottom:6px;text-transform:uppercase;letter-spacing:.05em">${copyLabels[i] || `Copy ${i + 1}`}</div>`
        : "";
      elements.push(`${pageBreak}${copyBadge}${invoiceBody}`);
    }
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Invoice ${inv?.invoiceNumber}</title><style>${css}</style></head><body>${elements.join("")}</body></html>`;
  };

  const handleOpenPreview = () => {
    const html = buildPrintHtml(Number(copies));
    setPreviewHtml(html);
    setPreviewIframeHeight(paperType === "a5" ? 794 : 1123);
    setPrintDialogOpen(false);
    setPreviewOpen(true);
  };

  const handlePrintFromPreview = async () => {
    const { printOrShareDocument } = await import("@/lib/mobile-print");
    const filename = `invoice-${inv?.invoiceNumber || id}.pdf`;
    const title = `Invoice #${inv?.invoiceNumber || id}`;
    const html = buildPrintHtml(Number(copies));

    toast({ title: "Preparing document..." });
    const ok = await printOrShareDocument({
      html,
      filename,
      title,
      paperSize: paperType,
    });
    if (!ok) {
      toast({ title: "Unable to open print / share sheet", variant: "destructive" });
    }
  };

  const handleDirectPrint = async () => {
    const { printOrShareDocument } = await import("@/lib/mobile-print");
    const filename = `invoice-${inv?.invoiceNumber || id}.pdf`;
    const title = `Invoice #${inv?.invoiceNumber || id}`;
    const html = buildPrintHtml(Number(defaultCopies) || 1);

    toast({ title: "Opening print / share options..." });
    const ok = await printOrShareDocument({
      html,
      filename,
      title,
      paperSize: paperType,
    });
    if (!ok) {
      toast({ title: "Unable to open print / share sheet", variant: "destructive" });
    }
  };

  const handleClosePreview = () => {
    setPreviewOpen(false);
    setPreviewHtml("");
  };

  const handleUpdatePs = (key: string, value: string) => {
    const updated = { ...ps, [key]: value };
    setPs(updated);
    localStorage.setItem(PRINT_SETTINGS_KEY, JSON.stringify(updated));
  };

  if (isLoading) return <div className="p-8 text-center text-muted-foreground">Loading...</div>;
  if (!invoice) return <div className="p-8 text-center text-muted-foreground">Invoice not found</div>;

  return (
    <div className="space-y-4">
      {/* Action bar */}
      <div className="flex items-center justify-between gap-2 print:hidden">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => window.history.back()}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <span className={`text-xs font-semibold px-2.5 py-1 rounded-full border capitalize ${statusBadge(inv.status)}`}>
            {inv.status}
          </span>
        </div>
        <div className="flex gap-2 flex-wrap justify-end">
          <Link href={`/sales/invoices/${id}/edit`}>
            <Button variant="outline" size="sm" className="gap-1.5">
              <Edit className="h-4 w-4" /><span className="hidden sm:inline">Edit</span>
            </Button>
          </Link>
          <ShareButton
            title={`Sale Invoice #${inv.invoiceNumber}`}
            customText={formatSaleInvoiceShareText(inv, company)}
            url={typeof window !== "undefined" ? window.location.href : undefined}
            getPdfHtml={() => ({ html: buildPrintHtml(1), paperSize: paperType })}
            pdfFilename={`invoice-${inv.invoiceNumber || id}.pdf`}
          />
          <Button variant="outline" size="sm" onClick={() => { setCopies("2"); setPrintDialogOpen(true); }}>
            <Copy className="h-4 w-4 sm:mr-2" /><span className="hidden sm:inline">Print 2nd Copy</span>
          </Button>
          {acknowledgmentEnabled && (
            <Button variant="outline" size="sm" onClick={handlePrintAcknowledgment} className="gap-1.5 border-blue-300 text-blue-700 hover:bg-blue-50">
              <FileCheck className="h-4 w-4" /><span className="hidden sm:inline">Print Acknowledgment</span>
            </Button>
          )}
          <Button size="sm" onClick={handleDirectPrint} className="gap-1.5 bg-primary text-primary-foreground">
            <Printer className="h-4 w-4" />Print
          </Button>
        </div>
      </div>

      {/* Balance due banner */}
      {balanceDue > 0 && (
        <div className="flex items-center justify-between bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 print:hidden">
          <div>
            <p className="text-sm font-semibold text-amber-800">Payment Pending</p>
            <p className="text-xs text-amber-600">
              {formatCurrency(Number(inv.amountPaid))} received of {formatCurrency(inv.grandTotal)} —{" "}
              <span className="font-bold">{formatCurrency(balanceDue)} still due</span>
            </p>
          </div>
        </div>
      )}

      {/* Render the actual selected template on-screen and for Ctrl+P */}
      <div
        className={`bg-white border print:border-0 rounded-xl overflow-hidden w-full mx-auto shadow-sm print:shadow-none ${
          paperType === "thermal" ? "max-w-[80mm]" : paperType === "a5" ? "max-w-[148mm]" : "max-w-[210mm]"
        }`}
        id="invoice-print"
      >
        <style
          dangerouslySetInnerHTML={{
            __html:
              (PRINT_CSS[`${paperType}_${ps.layoutStyle || "1"}`] || PRINT_CSS["a4_1"])
                .replace(/body\s*\{/g, ".inv-template-wrapper{")
                .replace(/@page\s*\{[^}]*\}/g, "") + ON_SCREEN_MOBILE_CSS,
          }}
        />
        <div
          className={`inv-template-wrapper ${isBleedHeader ? "is-bleed-header" : ""}`}
          dangerouslySetInnerHTML={{ __html: buildInvoiceHtml(inv, company, ps, batches) }}
        />
      </div>

      {/* Hidden acknowledgment document — rendered offscreen for print */}
      {acknowledgmentEnabled && (
        <div className="hidden print:hidden" aria-hidden="true" style={{ position: "absolute", left: "-9999px", top: 0 }}>
          <AcknowledgmentDocument invoice={inv} company={company as any} />
        </div>
      )}

      {/* Print dialog */}
      <Dialog open={printDialogOpen} onOpenChange={setPrintDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Print Invoice</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1">
              <Label>Number of Copies</Label>
              <Select value={copies} onValueChange={setCopies}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">1 Copy (Original)</SelectItem>
                  <SelectItem value="2">2 Copies (Original + Duplicate)</SelectItem>
                  <SelectItem value="3">3 Copies (Original + Duplicate + Triplicate)</SelectItem>
                </SelectContent>
              </Select>
              {Number(copies) > 1 && (
                <p className="text-xs text-muted-foreground">Labels: {copyLabels.slice(0, Number(copies)).join(", ")}</p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPrintDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleOpenPreview}><Printer className="h-4 w-4 mr-2" />Preview & Print</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Print preview dialog */}
      <Dialog open={previewOpen} onOpenChange={v => { if (!v) handleClosePreview(); }}>
        <DialogContent className="max-w-5xl w-[96vw] sm:w-full h-[94vh] sm:h-[90vh] flex flex-col gap-3 p-3 sm:p-5">
          <DialogHeader className="pb-0">
            <DialogTitle className="flex items-center gap-2 text-base sm:text-lg">
              <Printer className="h-4 w-4 text-muted-foreground" />
              Print Preview — {inv?.invoiceNumber}
            </DialogTitle>
            <p className="text-xs text-muted-foreground">
              {paperType.toUpperCase()} · Layout {ps.layoutStyle || "1"} · {copies} {Number(copies) === 1 ? "copy" : "copies"}
            </p>
          </DialogHeader>
          <div
            ref={previewContainerRef}
            className="flex-1 overflow-y-auto overflow-x-hidden rounded-lg border bg-slate-200 dark:bg-slate-900 p-2 sm:p-4 min-h-0 flex items-start justify-center"
          >
            {previewHtml && (
              <div
                style={{
                  width: Math.round(paperWidthPx * previewScale),
                  height: Math.round(previewIframeHeight * previewScale),
                  flexShrink: 0,
                }}
                className="relative bg-white shadow-lg rounded overflow-hidden"
              >
                <iframe
                  ref={iframeRef}
                  srcDoc={previewHtml}
                  onLoad={() => {
                    try {
                      const docEl = iframeRef.current?.contentDocument?.documentElement;
                      const h = docEl ? Math.max(docEl.scrollHeight, docEl.offsetHeight) : 0;
                      if (h > 100) setPreviewIframeHeight(h + 16);
                    } catch {}
                  }}
                  style={{
                    width: `${paperWidthPx}px`,
                    height: `${previewIframeHeight}px`,
                    transform: `scale(${previewScale})`,
                    transformOrigin: "top left",
                    border: 0,
                    background: "#ffffff",
                  }}
                  title="Print Preview"
                />
              </div>
            )}
          </div>
          <div className="flex flex-wrap justify-between items-center gap-2 pt-1">
            <Button variant="outline" size="sm" onClick={handleClosePreview}>Cancel</Button>
            <div className="flex gap-2 ml-auto">
              <Button variant="outline" size="sm" onClick={() => { handleClosePreview(); setPrintDialogOpen(true); }}>
                Settings
              </Button>
              <Button size="sm" onClick={handlePrintFromPreview} className="gap-1.5 bg-primary text-primary-foreground">
                <Printer className="h-4 w-4" />Print / Share
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Record Payment dialog */}
      <Dialog open={payDialogOpen} onOpenChange={setPayDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <IndianRupee className="h-5 w-5 text-green-600" />
              Record Payment
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-1">
            <div className="bg-muted/50 rounded-lg px-3 py-2 text-sm space-y-1">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Invoice Total</span>
                <span className="font-medium">{formatCurrency(inv.grandTotal)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Already Paid</span>
                <span className="font-medium text-green-600">{formatCurrency(inv.amountPaid)}</span>
              </div>
              <div className="flex justify-between border-t pt-1 mt-1">
                <span className="font-semibold">Balance Due</span>
                <span className="font-bold text-red-600">{formatCurrency(balanceDue)}</span>
              </div>
            </div>

            <div className="space-y-1">
              <Label>Amount Received *</Label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">₹</span>
                <Input
                  className="pl-7 h-10 text-base font-semibold"
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  step="any"
                  value={payAmount}
                  onChange={e => { setPayAmount(e.target.value); setPayError(""); }}
                  autoFocus
                />
              </div>
              {payError && <p className="text-xs text-destructive">{payError}</p>}
            </div>

            <div className="space-y-1">
              <Label>Payment Mode</Label>
              <Select value={payMode} onValueChange={setPayMode}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {allPaymentModes.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label>Reference / Cheque No. <span className="text-muted-foreground text-xs">(optional)</span></Label>
              <Input
                placeholder="e.g. UTR number, cheque no."
                value={payRef}
                onChange={e => setPayRef(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleRecordPayment} disabled={isSavingPay} className="bg-green-600 hover:bg-green-700">
              <IndianRupee className="h-4 w-4 mr-1" />
              {isSavingPay ? "Saving..." : "Record Payment"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          #invoice-print, #invoice-print * { visibility: visible !important; }
          #invoice-print {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            width: 100% !important;
            max-width: none !important;
            margin: 0 !important;
            border: none !important;
            box-shadow: none !important;
          }
          .print\\:hidden { display: none !important; }
        }
      `}</style>
    </div>
  );
}

