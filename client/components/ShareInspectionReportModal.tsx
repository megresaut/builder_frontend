import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Copy, Link2, Trash2 } from "lucide-react";
import { ModalTemplate } from "@/components/ui/ModalTemplate";
import {
  createInspectionShareLink,
  inspectionShareUrl,
  listInspectionShareLinks,
  revokeInspectionShareLink,
  type InspectionShareLink,
} from "@/api/inspections";

const EXPIRY_OPTIONS = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
];

async function copyToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Link copied to clipboard");
  } catch {
    toast.error("Couldn't copy automatically — select the link and copy it.");
  }
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

interface ShareInspectionReportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  inspectionId: number;
}

/**
 * Creates / lists / revokes read-only share links for an inspection report.
 * Anyone with the link can view the report (photos + notes) and download the
 * PDF without logging in — the fix for reports too large to email.
 */
export default function ShareInspectionReportModal({
  open,
  onOpenChange,
  inspectionId,
}: ShareInspectionReportModalProps) {
  const [links, setLinks] = useState<InspectionShareLink[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<number | null>(null);
  const [expiryDays, setExpiryDays] = useState(30);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setLinks(await listInspectionShareLinks(inspectionId));
    } catch (e: any) {
      setError(e?.message || "Failed to load share links");
    } finally {
      setLoading(false);
    }
  }, [inspectionId]);

  useEffect(() => {
    if (open) {
      load();
    } else {
      setLinks([]);
      setExpiryDays(30);
      setError(null);
    }
  }, [open, load]);

  const handleCreate = async () => {
    setCreating(true);
    setError(null);
    try {
      const link = await createInspectionShareLink(inspectionId, expiryDays);
      setLinks((prev) => [link, ...prev]);
      await copyToClipboard(inspectionShareUrl(link.token));
    } catch (e: any) {
      setError(e?.message || "Failed to create share link");
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (link: InspectionShareLink) => {
    setRevokingId(link.id);
    setError(null);
    try {
      await revokeInspectionShareLink(inspectionId, link.id);
      setLinks((prev) => prev.filter((l) => l.id !== link.id));
      toast.success("Link revoked — it no longer opens the report");
    } catch (e: any) {
      setError(e?.message || "Failed to revoke link");
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <ModalTemplate open={open} onOpenChange={onOpenChange} title="Share inspection report" size="md">
      <div className="flex flex-col gap-5 text-sm text-[#303030]">
        <p className="text-[#717179]">
          Anyone with the link can view this report's photos and notes and download the PDF — no login
          needed. Use this instead of emailing large PDFs. You can revoke a link at any time.
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2">
            <span className="text-[#717179]">Expires after</span>
            <select
              value={expiryDays}
              onChange={(e) => setExpiryDays(Number(e.target.value))}
              className="border border-gray-300 rounded-md px-2 py-1.5 bg-white"
              disabled={creating}
            >
              {EXPIRY_OPTIONS.map((o) => (
                <option key={o.days} value={o.days}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <button
            onClick={handleCreate}
            disabled={creating}
            className="px-4 py-2 rounded-lg bg-[#0066cc] text-white font-medium flex items-center gap-2 hover:bg-[#0055aa] disabled:opacity-60"
          >
            <Link2 size={16} />
            {creating ? "Creating…" : "Create & copy link"}
          </button>
        </div>

        {error && <div className="text-red-600">{error}</div>}

        <div className="flex flex-col gap-2">
          <div className="font-medium">Active links</div>
          {loading ? (
            <div className="text-[#717179]">Loading…</div>
          ) : links.length === 0 ? (
            <div className="text-[#717179] italic">No active links for this inspection.</div>
          ) : (
            links.map((link) => {
              const url = inspectionShareUrl(link.token);
              return (
                <div key={link.id} className="border border-gray-200 rounded-lg p-3 flex flex-col gap-2">
                  <div className="flex items-center gap-2">
                    <input
                      readOnly
                      value={url}
                      onFocus={(e) => e.currentTarget.select()}
                      className="flex-1 min-w-0 border border-gray-200 rounded-md px-2 py-1.5 text-xs bg-gray-50 font-mono"
                    />
                    <button
                      onClick={() => copyToClipboard(url)}
                      className="p-2 border border-gray-300 rounded-md hover:bg-gray-50"
                      title="Copy link"
                    >
                      <Copy size={14} />
                    </button>
                    <button
                      onClick={() => handleRevoke(link)}
                      disabled={revokingId === link.id}
                      className="p-2 border border-gray-300 rounded-md text-red-600 hover:bg-red-50 disabled:opacity-60"
                      title="Revoke link"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <div className="text-xs text-[#717179]">
                    Expires {formatDate(link.expires_at)}
                    {link.created_by_name ? ` · created by ${link.created_by_name}` : ""}
                    {` · viewed ${link.view_count} ${link.view_count === 1 ? "time" : "times"}`}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </ModalTemplate>
  );
}
