import { Capacitor } from "@capacitor/core";
import { Share } from "@capacitor/share";
import { Filesystem, Directory } from "@capacitor/filesystem";

export type PaperSize = "a4" | "a5" | "thermal";

function sanitizePdfFilename(filename: string): string {
  const cleaned = (filename || "document.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
  return cleaned.toLowerCase().endsWith(".pdf") ? cleaned : `${cleaned}.pdf`;
}

function getJsPdfFormat(paperSize: PaperSize): string | [number, number] {
  if (paperSize === "a5") return "a5";
  if (paperSize === "thermal") return [80, 297];
  return "a4";
}

function stripUnsupportedCssColors(clonedDoc: Document, keepOnlyPdfStyles: boolean) {
  if (keepOnlyPdfStyles) {
    clonedDoc
      .querySelectorAll('link[rel="stylesheet"], style:not([data-pdf-style="true"])')
      .forEach((el) => el.remove());
  } else {
    clonedDoc.querySelectorAll("style").forEach((styleEl) => {
      const txt = styleEl.textContent || "";
      if (txt.includes("oklch") || txt.includes("oklab") || txt.includes("color-mix")) {
        // Strip rules/declarations containing modern color functions unsupported by html2canvas 1.x
        styleEl.textContent = txt
          .replace(/[^;{}]*?(?:oklch|oklab|color-mix)\([^;{}]*\)[;]?/gi, "")
          .replace(/--[\w-]+\s*:\s*(?:oklch|oklab|color-mix)\([^;{}]*\)\s*;?/gi, "");
      }
    });
    clonedDoc.querySelectorAll('link[rel="stylesheet"]').forEach((linkEl) => {
      linkEl.remove();
    });
  }

  clonedDoc.documentElement.style.background = "#ffffff";
  clonedDoc.body.style.background = "#ffffff";
  clonedDoc.body.style.color = "#000000";
  clonedDoc.body.style.margin = "0";
  clonedDoc.body.style.padding = "0";
}

/**
 * Generate a PDF blob from a self-contained HTML string (recommended for invoices/vouchers).
 * Isolates PDF styling from Tailwind v4 oklch() stylesheets so html2canvas renders crisply at exact A4/A5/Thermal width.
 */
export async function generatePdfBlobFromHtml(
  html: string,
  filename = "document.pdf",
  paperSize: PaperSize = "a4"
): Promise<Blob> {
  const html2pdf = (await import("html2pdf.js")).default;
  const safeFilename = sanitizePdfFilename(filename);

  const parser = new DOMParser();
  const parsed = parser.parseFromString(html, "text/html");

  const cssText = Array.from(parsed.querySelectorAll("style"))
    .map((s) => s.textContent || "")
    .join("\n")
    .replace(/body\s*\{/g, ".inv-pdf-root{")
    .replace(/@page\s*\{[^}]*\}/g, "");

  const widthCss = paperSize === "a5" ? "148mm" : paperSize === "thermal" ? "80mm" : "210mm";

  const wrapper = document.createElement("div");
  wrapper.className = "inv-pdf-root";
  wrapper.style.width = widthCss;
  wrapper.style.maxWidth = widthCss;
  wrapper.style.margin = "0";
  wrapper.style.background = "#ffffff";
  wrapper.style.color = "#000000";

  const styleEl = document.createElement("style");
  styleEl.setAttribute("data-pdf-style", "true");
  styleEl.textContent = cssText;
  wrapper.appendChild(styleEl);

  const contentEl = document.createElement("div");
  contentEl.innerHTML = parsed.body.innerHTML;
  wrapper.appendChild(contentEl);

  const opt: any = {
    margin: [0, 0, 0, 0],
    filename: safeFilename,
    image: { type: "jpeg", quality: 0.98 },
    html2canvas: {
      scale: 2,
      useCORS: true,
      logging: false,
      backgroundColor: "#ffffff",
      scrollX: 0,
      scrollY: 0,
      onclone: (clonedDoc: Document) => stripUnsupportedCssColors(clonedDoc, true),
    },
    jsPDF: { unit: "mm", format: getJsPdfFormat(paperSize), orientation: "portrait" },
  };

  return await html2pdf().set(opt).from(wrapper).outputPdf("blob");
}

/**
 * Generate a PDF blob from an existing DOM element.
 */
export async function generatePdfBlob(
  element: HTMLElement,
  filename = "document.pdf",
  paperSize: PaperSize = "a4"
): Promise<Blob> {
  const html2pdf = (await import("html2pdf.js")).default;
  const safeFilename = sanitizePdfFilename(filename);

  const opt: any = {
    margin: [4, 4, 4, 4],
    filename: safeFilename,
    image: { type: "jpeg", quality: 0.98 },
    html2canvas: {
      scale: 2,
      useCORS: true,
      logging: false,
      backgroundColor: "#ffffff",
      scrollX: 0,
      scrollY: 0,
      onclone: (clonedDoc: Document) => stripUnsupportedCssColors(clonedDoc, false),
    },
    jsPDF: { unit: "mm", format: getJsPdfFormat(paperSize), orientation: "portrait" },
  };

  return await html2pdf().set(opt).from(element).outputPdf("blob");
}

/**
 * Share a PDF file via native Android share sheet (Capacitor) or Web Share API.
 * Uses native Filesystem to write to Cache directory with a sanitized filename so WhatsApp and Printer apps receive a real file URI.
 */
export async function sharePdfFile({
  blob,
  filename,
  title,
}: {
  blob: Blob;
  filename: string;
  title: string;
}): Promise<{ ok: boolean; method: "native" | "webshare" | "download" | "cancelled" | "failed" }> {
  const safeFilename = sanitizePdfFilename(filename);

  // 1. If running natively in Capacitor (Android / iOS)
  if (Capacitor.isNativePlatform()) {
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const res = reader.result as string;
          const base64 = res.includes(",") ? res.split(",")[1] : res;
          resolve(base64);
        };
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });

      const savedFile = await Filesystem.writeFile({
        path: safeFilename,
        data: base64Data,
        directory: Directory.Cache,
      });

      await Share.share({
        title,
        files: [savedFile.uri],
        dialogTitle: title,
      });
      return { ok: true, method: "native" };
    } catch (err: any) {
      const msg = String(err?.message || err || "");
      if (msg.toLowerCase().includes("cancel")) {
        return { ok: true, method: "cancelled" };
      }
      console.error("Native Filesystem + Share failed:", err);
      return { ok: false, method: "failed" };
    }
  }

  // 2. Web Share API with files support (mobile browsers)
  const file = new File([blob], safeFilename, { type: "application/pdf" });
  if (typeof navigator !== "undefined" && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        files: [file],
        title,
      });
      return { ok: true, method: "webshare" };
    } catch (err: any) {
      if (err?.name === "AbortError") {
        return { ok: true, method: "cancelled" };
      }
    }
  }

  // 3. Fallback: Download PDF file on desktop browsers
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeFilename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      document.body.removeChild(a);
    } catch {}
    URL.revokeObjectURL(url);
  }, 2000);
  return { ok: true, method: "download" };
}

/**
 * Trigger print on mobile or desktop browser.
 * On native Android (Capacitor), generates a crisp A4/A5/Thermal PDF from `html` and opens the system share sheet so user can select a printer or print service.
 */
export async function printOrShareDocument({
  element,
  html,
  filename = "invoice.pdf",
  title = "Invoice",
  paperSize = "a4",
}: {
  element?: HTMLElement | null;
  html?: string;
  filename?: string;
  title?: string;
  paperSize?: PaperSize;
}): Promise<boolean> {
  if (Capacitor.isNativePlatform()) {
    try {
      const blob = html
        ? await generatePdfBlobFromHtml(html, filename, paperSize)
        : element
        ? await generatePdfBlob(element, filename, paperSize)
        : null;

      if (blob) {
        const res = await sharePdfFile({ blob, filename, title });
        if (res.ok) return true;
      }
    } catch (err) {
      console.error("Native PDF generation/share for print failed:", err);
      return false;
    }
    return false;
  }

  // Desktop or mobile web browser print
  if (html) {
    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "none";
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (doc) {
      doc.open();
      doc.write(html);
      doc.close();
      iframe.contentWindow?.focus();
      setTimeout(() => {
        try {
          iframe.contentWindow?.print();
        } catch {}
        setTimeout(() => {
          try {
            document.body.removeChild(iframe);
          } catch {}
        }, 1500);
      }, 350);
      return true;
    }
  }

  window.print();
  return true;
}
