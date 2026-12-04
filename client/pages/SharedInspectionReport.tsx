import React, { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import {
  getPublicInspectionReport,
  inspectionPhotoUrl,
  ShareLinkUnavailableError,
  type PublicInspectionReport,
} from "@/api/inspections";
import {
  buildReportGroups,
  checklistJsonToNodes,
  conditionLabel,
  downloadInspectionReportPdf,
  formatPhotoTimestamp,
  type ReportPhoto,
} from "@/lib/inspectionReport";

const CONDITION_BADGE: Record<string, string> = {
  good: "bg-green-50 text-green-700 border-green-200",
  fair: "bg-amber-50 text-amber-700 border-amber-200",
  poor: "bg-red-50 text-red-700 border-red-200",
};

function formatDate(iso: string | null, withTime = false): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return withTime ? d.toLocaleString() : d.toLocaleDateString();
}

/**
 * Public, read-only inspection report opened from a share link
 * (/shared/inspection/:token). No login; the token is the credential.
 */
export default function SharedInspectionReport() {
  const { token = "" } = useParams();
  const [report, setReport] = useState<PublicInspectionReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPublicInspectionReport(token)
      .then((r) => !cancelled && setReport(r))
      .catch((e) => {
        if (cancelled) return;
        setError(
          e instanceof ShareLinkUnavailableError
            ? "This link is invalid, has expired, or was revoked. Ask the sender for a new link."
            : "We couldn't load this report. Please try again later.",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    const prev = document.title;
    document.title = "Inspection Report";
    return () => {
      document.title = prev;
    };
  }, []);

  const groups = useMemo(() => {
    if (!report) return [];
    return buildReportGroups(
      checklistJsonToNodes(report.checklist_json),
      report.photos.map((p) => ({
        id: String(p.id),
        sectionNodeId: p.section_id,
        url: inspectionPhotoUrl(p.storage_path),
        uploadedAt: p.created_at,
        note: p.comment,
        condition: p.condition,
      })),
    );
  }, [report]);
  const flatPhotos: ReportPhoto[] = useMemo(() => groups.flatMap((g) => g.photos), [groups]);

  // Keyboard navigation for the photo viewer
  useEffect(() => {
    if (viewerIndex === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setViewerIndex(null);
      if (e.key === "ArrowRight") setViewerIndex((i) => (i === null ? i : Math.min(flatPhotos.length - 1, i + 1)));
      if (e.key === "ArrowLeft") setViewerIndex((i) => (i === null ? i : Math.max(0, i - 1)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewerIndex, flatPhotos.length]);

  const propertyLabel = report?.property_address || report?.property_name || "Property";
  const dueDate = formatDate(report?.due_date ?? null);
  const completedAt = formatDate(report?.completed_at ?? null, true);

  const handleDownload = async () => {
    if (!report || downloading) return;
    setDownloading(true);
    try {
      await downloadInspectionReportPdf(
        {
          propertyName: propertyLabel,
          dueDate,
          inspectorName: report.inspector_name,
          completedAt,
        },
        groups,
        `inspection-report-${report.inspection_id}.pdf`,
      );
    } catch (e) {
      console.error("PDF download failed", e);
    } finally {
      setDownloading(false);
    }
  };

  if (error) {
    return (
      <div className="min-h-screen bg-[#f7f7f8] flex items-center justify-center p-6">
        <div className="bg-white rounded-xl border border-gray-200 p-8 max-w-md text-center">
          <h1 className="text-xl font-semibold text-[#303030] mb-2">Report unavailable</h1>
          <p className="text-[#717179]">{error}</p>
        </div>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="min-h-screen bg-[#f7f7f8] flex items-center justify-center text-[#717179]">
        Loading report…
      </div>
    );
  }

  const viewerPhoto = viewerIndex !== null ? flatPhotos[viewerIndex] : null;
  let runningIndex = 0;

  return (
    <div className="min-h-screen bg-[#f7f7f8]">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 flex flex-col gap-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-[#303030]">Inspection Report</h1>
            {report.checklist_name && <p className="text-[#717179] mt-1">{report.checklist_name}</p>}
          </div>
          <button
            onClick={handleDownload}
            disabled={downloading}
            className="self-start px-4 py-2 rounded-lg bg-[#0066cc] text-white text-sm font-medium flex items-center gap-2 hover:bg-[#0055aa] disabled:opacity-60"
          >
            <Download size={16} />
            {downloading ? "Preparing PDF…" : "Download PDF"}
          </button>
        </div>

        {/* Summary */}
        <div className="bg-white rounded-xl border border-gray-200 p-5 grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-3 text-sm">
          <SummaryRow label="Property" value={propertyLabel} />
          {report.location_name && <SummaryRow label="Location" value={report.location_name} />}
          <SummaryRow label="Inspection due date" value={dueDate || "—"} />
          <SummaryRow label="Field manager" value={report.inspector_name || "Unassigned"} />
          {completedAt && <SummaryRow label="Completed at" value={completedAt} />}
          <SummaryRow label="Photos" value={String(flatPhotos.length)} />
        </div>

        {/* Photos */}
        {flatPhotos.length === 0 ? (
          <p className="text-[#717179] italic">No photos uploaded for this inspection.</p>
        ) : (
          groups.map((group) => (
            <section key={group.key} className="flex flex-col gap-3">
              <h2 className="text-sm font-semibold text-[#0066cc] bg-[#f0f4ff] rounded-md px-3 py-2">
                {group.title} <span className="text-[#717179] font-normal">({group.photos.length})</span>
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {group.photos.map((photo) => {
                  const idx = runningIndex++;
                  return (
                    <figure key={photo.id} className="bg-white border border-gray-200 rounded-lg overflow-hidden flex flex-col">
                      <button
                        onClick={() => setViewerIndex(idx)}
                        className="aspect-[4/3] bg-gray-100 overflow-hidden"
                        title="View full size"
                      >
                        <img src={photo.url} alt={photo.subsection || group.title} loading="lazy" className="w-full h-full object-cover" />
                      </button>
                      <figcaption className="p-2 flex flex-col gap-1 text-xs">
                        {photo.subsection && <div className="font-semibold text-[#0066cc]">{photo.subsection}</div>}
                        <div className="flex items-center justify-between gap-2 text-[#717179]">
                          <span>{formatPhotoTimestamp(photo.uploadedAt)}</span>
                          {photo.condition && (
                            <span className={`border rounded px-1.5 py-0.5 ${CONDITION_BADGE[photo.condition.toLowerCase()] ?? ""}`}>
                              {conditionLabel(photo.condition)}
                            </span>
                          )}
                        </div>
                        {photo.note && <div className="text-[#303030] whitespace-pre-wrap break-words">{photo.note}</div>}
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
            </section>
          ))
        )}

        <p className="text-xs text-[#a0a0a8] text-center pt-4">
          Shared link · expires {formatDate(report.expires_at)}
        </p>
      </div>

      {/* Full-size viewer */}
      {viewerPhoto && viewerIndex !== null && (
        <div className="fixed inset-0 z-50 bg-black/90 flex flex-col" onClick={() => setViewerIndex(null)}>
          <div className="flex items-center justify-between p-3 text-white text-sm" onClick={(e) => e.stopPropagation()}>
            <span>
              {viewerIndex + 1} / {flatPhotos.length}
              {viewerPhoto.subsection ? ` · ${viewerPhoto.subsection}` : ""}
            </span>
            <button onClick={() => setViewerIndex(null)} className="p-2 hover:bg-white/10 rounded" title="Close">
              <X size={20} />
            </button>
          </div>
          <div className="flex-1 flex items-center justify-center gap-2 px-2 min-h-0" onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => setViewerIndex(Math.max(0, viewerIndex - 1))}
              disabled={viewerIndex === 0}
              className="p-2 text-white disabled:opacity-30"
              title="Previous"
            >
              <ChevronLeft size={32} />
            </button>
            <img src={viewerPhoto.url} alt="" className="max-h-full max-w-[85vw] object-contain" />
            <button
              onClick={() => setViewerIndex(Math.min(flatPhotos.length - 1, viewerIndex + 1))}
              disabled={viewerIndex === flatPhotos.length - 1}
              className="p-2 text-white disabled:opacity-30"
              title="Next"
            >
              <ChevronRight size={32} />
            </button>
          </div>
          {viewerPhoto.note && (
            <div className="p-4 text-white/90 text-sm text-center whitespace-pre-wrap" onClick={(e) => e.stopPropagation()}>
              {viewerPhoto.note}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-[#717179] text-xs">{label}</span>
      <span className="text-[#303030] font-medium">{value}</span>
    </div>
  );
}
