import { jsPDF } from "jspdf";

/**
 * Shared inspection-report building blocks used by the in-app Export button
 * (InspectionDetail) and the public share-link page (SharedInspectionReport).
 *
 * Photos are attached to checklist nodes at any depth (in practice almost
 * always an item, not the top-level section), or to "general" for photo-only
 * inspections. The report groups them under their top-level section and labels
 * each photo with the item path below it.
 */

export const GENERAL_PHOTO_SECTION = "general";

export interface ReportNode {
  id: string;
  parentId: string | null;
  text: string;
}

export interface ReportPhotoInput {
  id: string;
  sectionNodeId: string;
  url: string;
  uploadedAt: string;
  note?: string | null;
  condition?: string | null;
}

export interface ReportPhoto extends ReportPhotoInput {
  /** Item path under the section, e.g. "Kitchen › Pantry". Empty when attached to the section itself. */
  subsection: string;
}

export interface ReportGroup {
  key: string;
  title: string;
  photos: ReportPhoto[];
}

export interface ReportMeta {
  propertyName: string;
  dueDate?: string | null;
  inspectorName?: string | null;
  completedAt?: string | null;
}

/** Flattens backend checklist_json ({sections:[{id,title,items:[{id,text,items}]}]}) into nodes. */
export function checklistJsonToNodes(checklistJson: unknown): ReportNode[] {
  const nodes: ReportNode[] = [];
  const sections = (checklistJson as { sections?: any[] } | null)?.sections ?? [];
  const walk = (items: any[] | undefined, parentId: string) => {
    items?.forEach((item) => {
      if (!item?.id) return;
      nodes.push({ id: String(item.id), parentId, text: String(item.text ?? "") });
      walk(item.items, String(item.id));
    });
  };
  sections.forEach((s) => {
    if (!s?.id) return;
    nodes.push({ id: String(s.id), parentId: null, text: String(s.title ?? s.text ?? "") });
    walk(s.items, String(s.id));
  });
  return nodes;
}

/** Groups photos by top-level checklist section, in checklist order. */
export function buildReportGroups(nodes: ReportNode[], photos: ReportPhotoInput[]): ReportGroup[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const sectionOrder = new Map<string, number>();
  nodes.forEach((n, i) => {
    if (n.parentId === null) sectionOrder.set(n.id, i);
  });

  const groups = new Map<string, ReportGroup>();
  const order = new Map<string, number>();
  photos.forEach((photo) => {
    let key: string;
    let title: string;
    let subsection = "";

    if (photo.sectionNodeId === GENERAL_PHOTO_SECTION) {
      key = GENERAL_PHOTO_SECTION;
      title = "General";
    } else {
      const node = byId.get(photo.sectionNodeId);
      if (!node) {
        key = "__unassigned";
        title = "Other photos";
      } else {
        // Walk up to the root, collecting the item path below the section.
        const path: string[] = [];
        let cur: ReportNode | undefined = node;
        const seen = new Set<string>();
        while (cur && cur.parentId !== null && !seen.has(cur.id)) {
          seen.add(cur.id);
          path.unshift(cur.text.trim());
          cur = byId.get(cur.parentId);
        }
        key = cur?.id ?? node.id;
        title = cur?.text.trim() || "Untitled section";
        subsection = path.filter(Boolean).join(" › ");
      }
    }

    if (!groups.has(key)) {
      groups.set(key, { key, title, photos: [] });
      order.set(
        key,
        key === GENERAL_PHOTO_SECTION ? -1 : sectionOrder.get(key) ?? Number.MAX_SAFE_INTEGER,
      );
    }
    groups.get(key)!.photos.push({ ...photo, subsection });
  });

  return Array.from(groups.values()).sort((a, b) => order.get(a.key)! - order.get(b.key)!);
}

export function formatPhotoTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

const CONDITION_COLORS: Record<string, [number, number, number]> = {
  good: [22, 128, 61],
  fair: [180, 108, 0],
  poor: [200, 30, 30],
};

export function conditionLabel(condition?: string | null): string {
  if (!condition) return "";
  return condition.charAt(0).toUpperCase() + condition.slice(1).toLowerCase();
}

// Photos are full-resolution phone images (~3 MB each). Each one is
// re-encoded as a small JPEG before embedding: the grid cell is ~1.7in wide,
// so 720px on the long side is still ~400dpi. Together with drawing text
// natively (instead of rasterising the whole report into one giant PNG, which
// is what made reports 20MB+), a 100+ photo report stays a few MB.
const PHOTO_MAX_PX = 720;
const PHOTO_JPEG_QUALITY = 0.7;

async function loadCompressedPhoto(url: string): Promise<{ data: string; w: number; h: number } | null> {
  try {
    // no-store: the page's <img> tags load the same URLs without CORS, and a
    // cached copy of that response (no Access-Control-Allow-Origin) makes a
    // cross-origin fetch() fail. Always go to the network.
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return null;
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    const ratio = Math.min(1, PHOTO_MAX_PX / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * ratio));
    const h = Math.max(1, Math.round(bitmap.height * ratio));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#ffffff"; // JPEG has no alpha
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    return { data: canvas.toDataURL("image/jpeg", PHOTO_JPEG_QUALITY), w, h };
  } catch (e) {
    console.error("Error loading inspection photo for PDF", e);
    return null;
  }
}

/** Builds the inspection report PDF and triggers a download. */
export async function downloadInspectionReportPdf(
  meta: ReportMeta,
  groups: ReportGroup[],
  filename = `inspection-${new Date().toISOString().split("T")[0]}.pdf`,
): Promise<void> {
  const allPhotos = groups.flatMap((g) => g.photos);

  // Load in small batches so 100+ full-size photos aren't all decoded at once.
  const compressed = new Map<string, { data: string; w: number; h: number } | null>();
  const BATCH = 6;
  for (let i = 0; i < allPhotos.length; i += BATCH) {
    const chunk = allPhotos.slice(i, i + BATCH);
    const results = await Promise.all(chunk.map((p) => loadCompressedPhoto(p.url)));
    chunk.forEach((p, j) => compressed.set(p.id, results[j]));
  }

  const pdf = new jsPDF({ orientation: "portrait", unit: "pt", format: "letter", compress: true });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const marginX = 54; // 0.75in
  const marginTop = 36; // 0.5in
  const marginBottom = 36;
  const contentW = pageW - marginX * 2;
  let y = marginTop;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageH - marginBottom) {
      pdf.addPage();
      y = marginTop;
    }
  };

  // Title
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(20);
  pdf.setTextColor(48, 48, 48);
  pdf.text("Inspection Report", marginX, y + 18);
  y += 30;

  // Summary box
  const infoRows: [string, string][] = [
    ["Property:", meta.propertyName || "Unknown"],
    ["Inspection Due Date:", meta.dueDate || "—"],
    ["Field Manager:", meta.inspectorName || "Unassigned"],
  ];
  if (meta.completedAt) infoRows.push(["Completed At:", meta.completedAt]);
  const infoLineH = 14;
  const infoBoxH = infoRows.length * infoLineH + 12;
  pdf.setFillColor(245, 245, 245);
  pdf.roundedRect(marginX, y, contentW, infoBoxH, 3, 3, "F");
  pdf.setFontSize(9);
  pdf.setTextColor(51, 51, 51);
  infoRows.forEach(([label, value], i) => {
    const rowY = y + 6 + infoLineH * (i + 1) - 4;
    pdf.setFont("helvetica", "bold");
    pdf.text(label, marginX + 10, rowY);
    const labelW = pdf.getTextWidth(label) + 4; // measured in bold, before switching fonts
    pdf.setFont("helvetica", "normal");
    const valueLines = pdf.splitTextToSize(value, contentW - 20 - labelW) as string[];
    pdf.text(valueLines[0] ?? "", marginX + 10 + labelW, rowY);
  });
  y += infoBoxH + 16;

  if (allPhotos.length === 0) {
    pdf.setFont("helvetica", "italic");
    pdf.setFontSize(9);
    pdf.setTextColor(153, 153, 153);
    pdf.text("No photos uploaded for this inspection.", marginX, y + 9);
  } else {
    ensureSpace(24);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(12);
    pdf.setTextColor(80, 80, 80);
    pdf.text(`Photos (${allPhotos.length})`, marginX, y + 12);
    y += 22;

    const COLS = 4;
    const GAP = 6;
    const cellW = (contentW - GAP * (COLS - 1)) / COLS;
    const cellPad = 4;
    const innerW = cellW - cellPad * 2;
    const imgBoxH = 100;
    const sectionHeaderH = 18;

    groups.forEach((group) => {
      // Pre-compute each cell's text so row heights are known up front.
      const cells = group.photos.map((photo) => {
        pdf.setFontSize(7);
        const sub = photo.subsection ? (pdf.splitTextToSize(photo.subsection, innerW) as string[]) : [];
        const stamp = formatPhotoTimestamp(photo.uploadedAt);
        pdf.setFontSize(8);
        const note = photo.note ? (pdf.splitTextToSize(photo.note, innerW) as string[]) : [];
        const h =
          cellPad + imgBoxH + 4 +
          (sub.length ? sub.length * 8 + 2 : 0) +
          10 +
          (photo.condition ? 10 : 0) +
          (note.length ? note.length * 9.5 + 4 : 0) +
          cellPad;
        return { photo, sub, stamp, note, h };
      });

      const rows: (typeof cells)[] = [];
      for (let i = 0; i < cells.length; i += COLS) rows.push(cells.slice(i, i + COLS));
      const rowHeight = (row: typeof cells) => row.reduce((m, c) => Math.max(m, c.h), 0);

      // Keep the header with at least the first row.
      ensureSpace(sectionHeaderH + 6 + (rows[0] ? rowHeight(rows[0]) : 0));
      pdf.setFillColor(240, 244, 255);
      pdf.roundedRect(marginX, y, contentW, sectionHeaderH, 2, 2, "F");
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(9);
      pdf.setTextColor(0, 102, 204);
      const label = pdf.splitTextToSize(`Section: ${group.title}`, contentW - 12) as string[];
      pdf.text(label[0], marginX + 6, y + 12);
      y += sectionHeaderH + 6;

      rows.forEach((row) => {
        const rowH = rowHeight(row);
        if (y + rowH > pageH - marginBottom) {
          pdf.addPage();
          y = marginTop;
        }
        row.forEach((cell, col) => {
          const x = marginX + col * (cellW + GAP);
          pdf.setFillColor(250, 250, 250);
          pdf.setDrawColor(221, 221, 221);
          pdf.roundedRect(x, y, cellW, rowH, 2, 2, "FD");

          let cy = y + cellPad;
          const img = compressed.get(cell.photo.id);
          if (img) {
            const scale = Math.min(innerW / img.w, imgBoxH / img.h);
            const dw = img.w * scale;
            const dh = img.h * scale;
            pdf.addImage(img.data, "JPEG", x + cellPad + (innerW - dw) / 2, cy + (imgBoxH - dh) / 2, dw, dh, undefined, "FAST");
          } else {
            pdf.setFont("helvetica", "normal");
            pdf.setFontSize(8);
            pdf.setTextColor(153, 153, 153);
            pdf.text("Image unavailable", x + cellW / 2, cy + imgBoxH / 2, { align: "center" });
          }
          cy += imgBoxH + 4;

          if (cell.sub.length) {
            pdf.setFont("helvetica", "bold");
            pdf.setFontSize(7);
            pdf.setTextColor(0, 102, 204);
            pdf.text(cell.sub, x + cellW / 2, cy + 6, { align: "center", lineHeightFactor: 1.15 });
            cy += cell.sub.length * 8 + 2;
          }

          pdf.setFont("helvetica", "normal");
          pdf.setFontSize(7);
          pdf.setTextColor(102, 102, 102);
          pdf.text(cell.stamp, x + cellW / 2, cy + 6, { align: "center" });
          cy += 10;

          if (cell.photo.condition) {
            const rgb = CONDITION_COLORS[cell.photo.condition.toLowerCase()] ?? [102, 102, 102];
            pdf.setFont("helvetica", "bold");
            pdf.setTextColor(rgb[0], rgb[1], rgb[2]);
            pdf.text(`Condition: ${conditionLabel(cell.photo.condition)}`, x + cellW / 2, cy + 6, { align: "center" });
            cy += 10;
          }

          if (cell.note.length) {
            pdf.setDrawColor(229, 231, 235);
            pdf.line(x + cellPad, cy, x + cellW - cellPad, cy);
            pdf.setFont("helvetica", "normal");
            pdf.setFontSize(8);
            pdf.setTextColor(51, 51, 51);
            pdf.text(cell.note, x + cellPad, cy + 9, { lineHeightFactor: 1.2 });
          }
        });
        y += rowH + GAP;
      });
      y += 10;
    });
  }

  pdf.save(filename);
}
