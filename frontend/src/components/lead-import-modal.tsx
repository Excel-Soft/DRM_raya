import { useState } from "react";
import { X, CheckCircle2, XCircle, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LeadSourceSelect } from "@/components/lead-source-select";
import { apiRequest, extractApiError, parseJsonResponse } from "@/lib/queryClient";

/**
 * Upload Excel → preview (file read + one batched duplicate check) → background
 * import job polled for progress → result summary with a reason for every row
 * that was not added. Shared by the Lead Manager and Lead Executive dashboards.
 */

type StepState = "pending" | "active" | "done" | "failed";
type SkippedRow = { rowNumber: number; companyName: string; reason: string; type: string };
type ImportSummary = {
  fileName: string;
  totalRows: number;
  inserted: number;
  duplicates: number;
  invalid: number;
  skipped: SkippedRow[];
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function describeDuplicate(row: any): string {
  if (row.withinFileDuplicate) return "Duplicate row within file";
  if (row.duplicateCheckFailed) return "Duplicate check failed; row not imported";
  const matches: any[] = row.duplicateMatches || [];
  if (!matches.length) return "Duplicate";
  const parts = matches.slice(0, 3).map((m) => {
    const what = m.recordType === "temp_contact" ? "temporary contact" : "customer";
    return `${m.matchType} matches existing ${what}${m.drmId ? ` ${m.drmId}` : ""}${m.name ? ` (${m.name})` : ""}`;
  });
  return `Duplicate: ${parts.join(", ")}`;
}

function downloadCsv(summary: ImportSummary) {
  const esc = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [["Row", "Company", "Type", "Reason"].map(esc).join(",")];
  summary.skipped.forEach((r) => lines.push([r.rowNumber, r.companyName, r.type, r.reason].map(esc).join(",")));
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `lead-import-report-${summary.fileName.replace(/\.[^.]+$/, "")}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function StepRow({ state, title, detail }: { state: StepState; title: string; detail?: string }) {
  return (
    <div className="flex items-start gap-3">
      <div className="mt-0.5 shrink-0">
        {state === "done" ? (
          <CheckCircle2 className="w-5 h-5 text-emerald-600" />
        ) : state === "failed" ? (
          <XCircle className="w-5 h-5 text-rose-600" />
        ) : state === "active" ? (
          <span className="block w-5 h-5 rounded-full bg-emerald-500/30 animate-pulse border-2 border-emerald-500" />
        ) : (
          <span className="block w-5 h-5 rounded-full border-2 border-slate-300 dark:border-zinc-700" />
        )}
      </div>
      <div className="min-w-0">
        <p className={`text-[13px] font-bold ${state === "pending" ? "text-slate-400" : "text-slate-800 dark:text-zinc-100"}`}>{title}</p>
        {detail && <p className="text-[12px] text-slate-500 dark:text-zinc-400">{detail}</p>}
      </div>
    </div>
  );
}

export function LeadImportModal({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported?: () => void;
}) {
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadSource, setUploadSource] = useState("");
  const [running, setRunning] = useState(false);
  const [checkStep, setCheckStep] = useState<StepState>("pending");
  const [checkDetail, setCheckDetail] = useState<string>("");
  const [insertStep, setInsertStep] = useState<StepState>("pending");
  const [progress, setProgress] = useState<{ processed: number; total: number }>({ processed: 0, total: 0 });
  const [errorText, setErrorText] = useState<string>("");
  const [summary, setSummary] = useState<ImportSummary | null>(null);

  const started = checkStep !== "pending";

  const reset = () => {
    setUploadFile(null);
    setUploadSource("");
    setCheckStep("pending");
    setCheckDetail("");
    setInsertStep("pending");
    setProgress({ processed: 0, total: 0 });
    setErrorText("");
    setSummary(null);
  };

  const handleClose = () => {
    if (running) return;
    reset();
    onClose();
  };

  const runImport = async () => {
    if (!uploadFile) {
      setErrorText("Please select an Excel file to upload.");
      return;
    }
    setRunning(true);
    setErrorText("");
    setSummary(null);
    setCheckStep("active");
    setCheckDetail(`Reading ${uploadFile.name} and checking every row against existing customers…`);
    setInsertStep("pending");
    try {
      // Step 1: read the file + batched duplicate check.
      const formData = new FormData();
      formData.append("file", uploadFile);
      const previewRes = await apiRequest("POST", "/api/leads/import/preview", formData);
      const preview = await parseJsonResponse<any>(previewRes);
      if (!previewRes.ok) throw Object.assign(new Error(extractApiError(preview, previewRes.status)), { step: "check" });

      const rows: any[] = preview.rows || [];
      const skipped: SkippedRow[] = [];
      rows.forEach((r) => {
        if (!r.valid) {
          skipped.push({ rowNumber: r.rowNumber, companyName: r.data?.companyName || "", reason: (r.errors || []).join("; ") || "Invalid row", type: "invalid" });
        } else if (r.duplicate) {
          skipped.push({ rowNumber: r.rowNumber, companyName: r.data?.companyName || "", reason: describeDuplicate(r), type: "duplicate" });
        }
      });
      const rowsToCommit = rows
        .filter((r) => r.valid && !r.duplicate)
        .map((r) => ({ rowNumber: r.rowNumber, ...r.data, source: r.data?.source || uploadSource || undefined }));
      const counts = preview.counts || {};
      setCheckStep("done");
      setCheckDetail(
        `${counts.total ?? rows.length} row(s) read — ${rowsToCommit.length} new, ${counts.duplicates || 0} duplicate, ${counts.invalid || 0} invalid`,
      );

      if (rowsToCommit.length === 0) {
        setInsertStep("done");
        setSummary({
          fileName: uploadFile.name,
          totalRows: rows.length,
          inserted: 0,
          duplicates: skipped.filter((s) => s.type === "duplicate").length,
          invalid: skipped.filter((s) => s.type !== "duplicate").length,
          skipped: skipped.sort((a, b) => a.rowNumber - b.rowNumber),
        });
        return;
      }

      // Step 2: background import job, polled for progress.
      setInsertStep("active");
      setProgress({ processed: 0, total: rowsToCommit.length });
      const commitRes = await apiRequest("POST", "/api/leads/import/commit", {
        fileName: uploadFile.name,
        rows: rowsToCommit,
        async: true,
      });
      const started = await parseJsonResponse<any>(commitRes);
      if (!commitRes.ok) throw Object.assign(new Error(extractApiError(started, commitRes.status)), { step: "insert" });

      let result: any = started.jobId ? null : started; // old servers answer synchronously
      let misses = 0;
      while (!result) {
        await sleep(1000);
        let job: any;
        try {
          const jobRes = await apiRequest("GET", `/api/leads/import/jobs/${started.jobId}`);
          job = await parseJsonResponse<any>(jobRes);
          if (!jobRes.ok) throw new Error(extractApiError(job, jobRes.status));
          misses = 0;
        } catch (pollErr) {
          // Tolerate brief network/server hiccups while the job keeps running.
          if (++misses >= 10) throw Object.assign(pollErr as Error, { step: "insert" });
          continue;
        }
        setProgress({ processed: job.processed || 0, total: job.total || rowsToCommit.length });
        if (job.status === "failed") throw Object.assign(new Error(job.error || "Import failed"), { step: "insert" });
        if (job.status === "done") result = job.result;
      }

      setInsertStep("done");
      const commitErrors: SkippedRow[] = (result.errors || []).filter((e: any) => e.type !== "override");
      const all = [...skipped, ...commitErrors].sort((a, b) => a.rowNumber - b.rowNumber);
      setSummary({
        fileName: uploadFile.name,
        totalRows: rows.length,
        inserted: result.inserted || 0,
        duplicates: all.filter((s) => s.type === "duplicate").length,
        invalid: all.filter((s) => s.type !== "duplicate").length,
        skipped: all,
      });
      onImported?.();
    } catch (err: any) {
      const msg = err?.message || "Failed to upload leads.";
      if (err?.step === "insert") setInsertStep("failed");
      else setCheckStep("failed");
      setErrorText(msg);
    } finally {
      setRunning(false);
    }
  };

  if (!open) return null;

  const pct = progress.total ? Math.round((progress.processed / progress.total) * 100) : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={handleClose}>
      <div
        className={`bg-white rounded-xl shadow-2xl w-full ${summary ? "max-w-3xl" : "max-w-md"} mx-4 overflow-hidden dark:bg-zinc-900`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b">
          <h2 className="text-[15px] font-bold text-slate-800 dark:text-zinc-100">
            {summary ? "Import Result" : "Upload Excel File"}
          </h2>
          <button
            type="button"
            onClick={handleClose}
            disabled={running}
            className="text-slate-400 hover:text-slate-700 transition-colors disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {summary ? (
          <div className="px-6 py-5 space-y-4 max-h-[75vh] overflow-y-auto">
            <p className="text-[13px] text-slate-600 dark:text-zinc-400">
              <span className="font-bold">{summary.fileName}</span> — {summary.totalRows} row(s) in file
            </p>
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-center dark:bg-emerald-950/30 dark:border-emerald-900">
                <p className="text-[24px] font-bold text-emerald-700">{summary.inserted}</p>
                <p className="text-[12px] font-bold text-emerald-800 dark:text-emerald-400">Leads added</p>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-center dark:bg-amber-950/30 dark:border-amber-900">
                <p className="text-[24px] font-bold text-amber-700">{summary.duplicates}</p>
                <p className="text-[12px] font-bold text-amber-800 dark:text-amber-400">Duplicates skipped</p>
              </div>
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-center dark:bg-rose-950/30 dark:border-rose-900">
                <p className="text-[24px] font-bold text-rose-700">{summary.invalid}</p>
                <p className="text-[12px] font-bold text-rose-800 dark:text-rose-400">Invalid / failed</p>
              </div>
            </div>
            {summary.skipped.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-[13px] font-bold text-slate-700 dark:text-zinc-300">Rows not added ({summary.skipped.length})</p>
                  <Button variant="outline" size="sm" onClick={() => downloadCsv(summary)} className="h-8 text-[12px] font-bold">
                    <Download className="w-3.5 h-3.5 mr-1" /> Download report
                  </Button>
                </div>
                <div className="border rounded-lg max-h-[40vh] overflow-y-auto dark:border-zinc-800">
                  <table className="w-full text-[12px]">
                    <thead className="bg-slate-50 sticky top-0 dark:bg-zinc-800">
                      <tr className="text-left text-slate-500 dark:text-zinc-400">
                        <th className="px-3 py-2 w-14">Row</th>
                        <th className="px-3 py-2">Company</th>
                        <th className="px-3 py-2">Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.skipped.map((r, i) => (
                        <tr key={`${r.rowNumber}-${i}`} className="border-t dark:border-zinc-800">
                          <td className="px-3 py-1.5 text-slate-500">{r.rowNumber}</td>
                          <td className="px-3 py-1.5 font-medium text-slate-800 dark:text-zinc-200">{r.companyName || "—"}</td>
                          <td className={`px-3 py-1.5 ${r.type === "duplicate" ? "text-amber-700 dark:text-amber-400" : "text-rose-700 dark:text-rose-400"}`}>
                            {r.reason}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <p className="text-[13px] font-bold text-emerald-700">All rows were added successfully.</p>
            )}
          </div>
        ) : (
          <div className="px-6 py-6 space-y-5">
            {!started && (
              <>
                <div className="space-y-2">
                  <label className="text-[13px] font-bold text-slate-700 dark:text-zinc-400">Source</label>
                  <LeadSourceSelect value={uploadSource} onChange={setUploadSource} />
                </div>
                <div className="space-y-2">
                  <label className="text-[13px] font-bold text-slate-700 dark:text-zinc-400">File</label>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                    className="block w-full text-sm text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded file:border file:border-slate-300 file:text-sm file:font-bold file:bg-white file:text-slate-700 hover:file:bg-slate-50 dark:file:bg-zinc-800 dark:file:text-zinc-300 border border-slate-200 rounded-lg cursor-pointer dark:text-zinc-400 dark:border-zinc-800"
                  />
                </div>
              </>
            )}
            {started && (
              <div className="space-y-4">
                <StepRow state={checkStep} title="1. Reading file & checking duplicates" detail={checkDetail} />
                <div className="space-y-2">
                  <StepRow
                    state={insertStep}
                    title="2. Adding leads"
                    detail={
                      insertStep === "active" || insertStep === "done" || insertStep === "failed"
                        ? `${progress.processed} of ${progress.total} processed`
                        : undefined
                    }
                  />
                  {(insertStep === "active" || insertStep === "failed") && (
                    <div className="ml-8 h-2 rounded-full bg-slate-100 overflow-hidden dark:bg-zinc-800">
                      <div className="h-full bg-emerald-500 transition-all duration-500" style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </div>
                {running && (
                  <p className="text-[12px] text-slate-500 dark:text-zinc-400">Please keep this window open until the import finishes.</p>
                )}
              </div>
            )}
            {errorText && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-700 dark:bg-rose-950/30 dark:border-rose-900 dark:text-rose-300">
                {errorText}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t bg-slate-50 dark:bg-zinc-900">
          {summary ? (
            <>
              <Button variant="outline" onClick={reset} className="h-10 px-6 font-bold text-slate-600 border-slate-300 dark:text-zinc-300 dark:border-zinc-800">
                Upload another file
              </Button>
              <Button onClick={handleClose} className="h-10 px-6 bg-[#008d4c] hover:bg-[#00733e] text-white font-bold border-none">
                Done
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="outline"
                onClick={handleClose}
                disabled={running}
                className="h-10 px-6 font-bold text-slate-600 border-slate-300 dark:text-zinc-300 dark:border-zinc-800"
              >
                Close
              </Button>
              {started && !running ? (
                <Button onClick={reset} className="h-10 px-6 bg-[#008d4c] hover:bg-[#00733e] text-white font-bold border-none">
                  Try again
                </Button>
              ) : (
                <Button onClick={runImport} disabled={running} className="h-10 px-6 bg-[#008d4c] hover:bg-[#00733e] text-white font-bold border-none">
                  {running ? "Importing…" : "Save"}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
