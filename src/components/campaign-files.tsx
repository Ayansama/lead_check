"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { FileSpreadsheet, FileText } from "lucide-react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Notice } from "./common";
import { json, message, request } from "./request";

type Inputs = {
  id: string;
  name: string;
  importFilename: string | null;
  icpFilename: string | null;
  importStatus: string;
};
export function CampaignFiles({ campaign, onSaved }: { campaign?: Inputs; onSaved?: () => void }) {
  const router = useRouter();
  const [id, setId] = useState(campaign?.id);
  const [name, setName] = useState(campaign?.name ?? "");
  const [csv, setCsv] = useState<File | null>(null);
  const [pdf, setPdf] = useState<File | null>(null);
  const [csvName, setCsvName] = useState(
    campaign?.importStatus === "preprocessed" ? campaign.importFilename : null,
  );
  const [pdfName, setPdfName] = useState(campaign?.icpFilename);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    try {
      let target = id;
      if (!target) {
        setBusy("Creating campaign…");
        const result = await request<{ id: string }>("/api/campaigns", json("POST", { name }));
        target = result.id;
        setId(target);
      }
      for (const [path, file, mime] of [
        ["import", csv, "text/csv"],
        ["icp", pdf, "application/pdf"],
      ] as const) {
        if (!file || (path === "import" && csvName)) continue;
        setBusy(path === "import" ? "Importing and cleaning CSV…" : "Reading ICP PDF…");
        await request(`/api/campaigns/${target}/${path}`, {
          method: "POST",
          body: file,
          headers: { "Content-Type": mime, "X-Filename-UTF8": encodeURIComponent(file.name) },
        });
        if (path === "import") setCsvName(file.name);
        else {
          setPdfName(file.name);
          setPdf(null);
        }
      }
      if (onSaved) onSaved();
      else router.push(`/campaigns/${target}`);
      router.refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
    }
  }
  return (
    <form onSubmit={save} className="stack panel p-5 sm:p-7" aria-busy={!!busy}>
      {!campaign && (
        <div className="field">
          <label htmlFor="campaign-name">Campaign name</label>
          <Input
            required
            id="campaign-name"
            value={name}
            disabled={!!id || !!busy}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Market research firms"
          />
        </div>
      )}
      <div className="file-box">
        <label htmlFor="leads-csv" className="flex items-center gap-2">
          <FileSpreadsheet size={18} /> Leads CSV
        </label>
        {csvName ? (
          <p className="muted">{csvName} · Imported</p>
        ) : (
          <>
            <Input
              type="file"
              id="leads-csv"
              accept=".csv,text/csv"
              required
              disabled={!!busy}
              onChange={(e) => setCsv(e.target.files?.[0] ?? null)}
            />
            <p className="muted">Use the original lead list with its column headers.</p>
          </>
        )}
      </div>
      <div className="file-box">
        <label htmlFor="icp-pdf" className="flex items-center gap-2">
          <FileText size={18} /> Ideal customer profile (PDF)
        </label>
        {pdfName && <p className="muted">Current file · {pdfName}</p>}
        <Input
          type="file"
          id="icp-pdf"
          accept=".pdf,application/pdf"
          required={!pdfName}
          disabled={!!busy}
          onChange={(e) => setPdf(e.target.files?.[0] ?? null)}
        />
        <p className="muted">Upload a PDF with selectable text, up to 5 MiB.</p>
      </div>
      {error && (
        <Notice>
          {error}
          {id && <> Your campaign draft is saved. Correct the input and retry.</>}
        </Notice>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {!campaign && (
          <Button asChild variant="outline">
            <Link href="/">Back to campaigns</Link>
          </Button>
        )}
        <Button disabled={!!busy || (!id && !name.trim()) || (!!campaign && !pdf && !csv)}>
          {busy || (campaign ? "Save files" : id ? "Continue upload" : "Create campaign")}
        </Button>
      </div>
    </form>
  );
}
