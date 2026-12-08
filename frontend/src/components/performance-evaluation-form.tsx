import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, Download, Loader2 } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequestJson } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

/** Old DRM "Performance Evalution Form" (performance-evalution page), with "Add Other Data". */
type Form = {
  employee: { id: string; name: string; designation: string | null; department: string | null; joinDate: string | null; basicSalary: number; experienceYears: number | null };
  period: { startDate: string; endDate: string; months: number };
  inputs: {
    totalLeaves: number; allowedLeaves: number; extraLeaves: number;
    totalLateMin: number; allowedRelaxMin: number; incrementMin: number; lateHours: number;
    notices: number; basis: "sales" | "service" | "tasks"; target: number; achieved: number; pending: number; running: number; achievedPct: number | null;
  };
  marks: {
    leaves: number; attendance: number; performance: number; performanceIsManual: boolean;
    skills: number; skillsIsSet: boolean; disciplinary: number; disciplinaryIsManual: boolean; total: number;
  };
  increment: { percent: number; amount: number };
  feedback: string | null;
  canEdit: boolean;
};

const CRITERIA = [
  ["Leaves", "If 3 Leaves or above then Marks will be given zero", "If 2 Leaves", "If 1 Leave", "If No Leave"],
  ["Attendance", "If late 12 Hours> then Marks will be given zero", "If Late 5-8 Hours", "If Late 0-4 Hours", "On Time"],
  ["Job Performance/Target Achievement", "If Achieved ≤30%", "31% - 60% Achieved", "61% - 90% Achieved", "91% - 100% Achieved"],
  ["Skills", "Trainee", "Not properly understanding to work", "Well Understanding but Tasks are Not Completing on time", "All Tasks are well understanding and complating on time with quality Work"],
  ["Disciplinary Actions warning Notice/ show cause", "If 3 or Above then Marks will be given zero", "2", "1", "If No any one"],
];

const BANDS: Array<[string, string, number]> = [
  ["91 - 100", "20%", 20],
  ["81 - 90", "15%", 15],
  ["71 - 80", "13%", 13],
  ["61 - 70", "10%", 10],
  ["51 - 60", "8%", 8],
  ["50 <= Below", "NO Recommend", 0],
];

function fmtDay(v: string | null) {
  if (!v) return "—";
  const d = new Date(v);
  return isNaN(d.getTime()) ? v : d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

const th = "border border-gray-200 px-2 py-1.5 text-left text-[12px] font-semibold dark:border-zinc-700";
const td = "border border-gray-200 px-2 py-1.5 text-[12px] dark:border-zinc-700";

export function PerformanceEvaluationForm({ employeeId, startDate, endDate }: { employeeId: string; startDate: string; endDate: string }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const printRef = useRef<HTMLDivElement>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [vals, setVals] = useState({ targetAchievement: "", skills: "", disciplinary: "", feedback: "" });

  const key = ["/api/drm/increment/performance-form", employeeId, startDate, endDate];
  const { data, isLoading, isError, error } = useQuery<Form>({
    queryKey: key,
    queryFn: () =>
      apiRequestJson("GET", `/api/drm/increment/performance-form/${employeeId}?startDate=${startDate}&endDate=${endDate}`),
  });

  const save = useMutation({
    mutationFn: () => apiRequestJson("POST", `/api/drm/increment/performance-form/${employeeId}`, vals),
    onSuccess: () => {
      toast({ title: "Performance data saved" });
      setVals({ targetAchievement: "", skills: "", disciplinary: "", feedback: "" });
      setShowAdd(false);
      queryClient.invalidateQueries({ queryKey: ["/api/drm/increment/performance-form", employeeId] });
    },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });

  // Renders the form (heading → signatures) to an A4 PDF, splitting across pages.
  const downloadPdf = async () => {
    const node = printRef.current;
    if (!node || !data) return;
    setPdfBusy(true);
    try {
      const [{ default: html2canvas }, { default: jsPDF }] = await Promise.all([import("html2canvas"), import("jspdf")]);
      const canvas = await html2canvas(node, {
        scale: 2,
        backgroundColor: "#ffffff",
        useCORS: true,
        // Always print the light theme, whatever the screen theme is.
        onclone: (doc) => {
          doc.documentElement.classList.remove("dark");
          const el = doc.querySelector("[data-pdf-root]") as HTMLElement | null;
          if (el) { el.style.color = "#212529"; el.style.background = "#ffffff"; el.style.padding = "16px"; }
        },
      });
      const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const margin = 8;
      const imgW = pageW - margin * 2;
      const pxPerMm = canvas.width / imgW;
      const sliceHpx = Math.floor((pageH - margin * 2) * pxPerMm);
      for (let y = 0, page = 0; y < canvas.height; y += sliceHpx, page++) {
        const h = Math.min(sliceHpx, canvas.height - y);
        const slice = document.createElement("canvas");
        slice.width = canvas.width;
        slice.height = h;
        slice.getContext("2d")!.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
        if (page > 0) pdf.addPage();
        pdf.addImage(slice.toDataURL("image/jpeg", 0.92), "JPEG", margin, margin, imgW, h / pxPerMm);
      }
      const safe = (t: string) => String(t || "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
      pdf.save(`Performance-Evaluation-${safe(data.employee.name)}-${data.period.startDate}-to-${data.period.endDate}.pdf`);
    } catch (e: any) {
      toast({ title: "Could not create the PDF", description: e?.message, variant: "destructive" });
    } finally {
      setPdfBusy(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-6 w-64 mx-auto" />
        {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-7 w-full" />)}
      </div>
    );
  }
  if (isError || !data) {
    return <div className="py-8 text-center text-[13px] text-red-600">Could not load the performance form. {(error as Error)?.message}</div>;
  }

  const { employee: emp, inputs: inp, marks: m } = data;
  const targetText =
    inp.basis === "tasks"
      ? `Total Task ${inp.target} / Pending ${inp.pending} / Running ${inp.running} / Complete ${inp.achieved}`
      : `Total Target ${inp.target} / Achieved ${inp.achieved}`;
  const markRows: Array<[string, string, number | string, string?]> = [
    ["Leaves", "0 - 5", m.leaves, `Leaves ${inp.totalLeaves} − allowed ${inp.allowedLeaves} = ${inp.extraLeaves} extra`],
    ["Attendance", "0 - 5", m.attendance, `Late ${inp.totalLateMin} min − relaxation ${inp.allowedRelaxMin} = ${inp.incrementMin} min (${inp.lateHours} h)`],
    ["Job Performance/Target Achievment", "5", m.performance, m.performanceIsManual ? "Added by manager" : `${targetText}${inp.achievedPct !== null ? ` (${inp.achievedPct}%)` : ""}`],
    ["Skills", "0 - 5", m.skillsIsSet ? m.skills : "", m.skillsIsSet ? "Added by manager" : "Add with Add Other Data"],
    ["Disciplinary Actions", "0 - 5", m.disciplinary, m.disciplinaryIsManual ? "Added by manager" : `${inp.notices} notice(s)`],
  ];

  return (
    <div className="space-y-5 text-[13px] text-[#495057] dark:text-zinc-300">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={downloadPdf}
          disabled={pdfBusy}
          className="inline-flex items-center gap-1.5 rounded border border-[#018b4d] px-3 py-1.5 text-[12px] font-semibold text-[#018b4d] hover:bg-[#018b4d] hover:text-white disabled:opacity-50"
        >
          {pdfBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          {pdfBusy ? "Preparing PDF..." : "Download PDF"}
        </button>
      </div>
      {data.canEdit && (
        <div>
          <button type="button" className="font-semibold text-[#018b4d] hover:underline" onClick={() => setShowAdd((v) => !v)}>
            Performance Form / Add Other Data
          </button>
          {showAdd && (
            <div className="mt-3 rounded-md border p-4 dark:border-zinc-700">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                {([
                  ["targetAchievement", "Job Performance/Target Achievment"],
                  ["skills", "Skills"],
                  ["disciplinary", "Disciplinary Actions warning Notice/ show cause"],
                ] as const).map(([k, label]) => (
                  <label key={k} className="space-y-1">
                    <span className="block text-[12px] font-medium">{label}</span>
                    <input
                      type="number" min={0} max={20} placeholder="0.00"
                      value={vals[k]}
                      onChange={(e) => setVals((v) => ({ ...v, [k]: e.target.value }))}
                      className="w-full rounded border px-3 py-2 text-[13px] bg-background dark:border-zinc-700"
                    />
                  </label>
                ))}
                <label className="space-y-1">
                  <span className="block text-[12px] font-medium">Remarks / Feedback</span>
                  <textarea
                    rows={1} placeholder="add feedback"
                    value={vals.feedback}
                    onChange={(e) => setVals((v) => ({ ...v, feedback: e.target.value }))}
                    className="w-full rounded border px-3 py-2 text-[13px] bg-background dark:border-zinc-700"
                  />
                </label>
              </div>
              <button
                type="button"
                disabled={save.isPending}
                onClick={() => save.mutate()}
                className="mt-3 px-6 py-2 rounded font-semibold text-white bg-[#00a65a] hover:bg-[#008d4c] disabled:opacity-50"
              >
                {save.isPending ? "Saving..." : "Submit"}
              </button>
            </div>
          )}
        </div>
      )}

      <div ref={printRef} data-pdf-root className="space-y-5">
      <h2 className="text-center text-[18px] font-bold text-foreground">Performance Evalution Form</h2>
      <div className="flex flex-wrap justify-between gap-2">
        <span>Empolyee Name: <b>{emp.name}</b></span>
        <span>Designation: <b>{emp.designation || "—"}</b></span>
        <span>Department: <b>{emp.department || "—"}</b></span>
      </div>

      <div>
        <h6 className="font-semibold mb-1.5">Marking Criteria:</h6>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-muted/40">{["Sr.No", "Parameters", "0-5 Marks", "10 Marks", "15 Marks", "20 Marks"].map((h) => <th key={h} className={th}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {CRITERIA.map((r, i) => (
                <tr key={r[0]}><td className={td}>{i + 1}</td>{r.map((c, j) => <td key={j} className={td}>{c}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h6 className="font-semibold mb-1.5">Performance Marks:</h6>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-muted/40">{["Sr.No", "Parameters", "Average", "Good", "Very Good", "Excellent", "Marks", "Based On"].map((h) => <th key={h} className={th}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {markRows.map(([name, avg, mark, basis], i) => (
                <tr key={name}>
                  <td className={td}>{i + 1}</td>
                  <td className={td}>{name}</td>
                  <td className={td}>{avg}</td>
                  <td className={td}>10</td>
                  <td className={td}>15</td>
                  <td className={td}>20</td>
                  <td className={`${td} font-bold text-red-600`}>{mark}</td>
                  <td className={`${td} text-muted-foreground`}>{basis}</td>
                </tr>
              ))}
              <tr>
                <td className={td} />
                <td className={`${td} font-semibold`}>Total</td>
                <td className={td} colSpan={4} />
                <td className={`${td} font-bold`}>{m.total}</td>
                <td className={td} />
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h6 className="font-semibold mb-1.5">Increment Criteria:</h6>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-muted/40">{["Obtained Marks Out of 100", "Purposed Increment", "Remarks / Feedback"].map((h) => <th key={h} className={th}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {BANDS.map(([range, label, pct], i) => (
                <tr key={range}>
                  <td className={td}>{range}</td>
                  <td className={td}>
                    <div className="flex items-center justify-between">
                      {label}
                      {data.increment.percent === pct && <BadgeCheck className="h-4 w-4 text-emerald-600" />}
                    </div>
                  </td>
                  {i === 0 && (
                    <td className={`${td} text-center align-middle w-[40%]`} rowSpan={BANDS.length}>
                      <div className="text-[16px] font-bold text-foreground">{data.increment.amount.toLocaleString()}</div>
                      {data.feedback && <p className="mt-1">{data.feedback}</p>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <b>Note:</b>
        <ul className="list-disc ml-5">
          <li>Increment will be calculating on basic salary ({emp.basicSalary.toLocaleString()})</li>
          <li>Your Performance will be Evaluate after every three mouth and this report will be effect on annual Increment.</li>
        </ul>
      </div>
      <div className="flex flex-wrap justify-between gap-2">
        <span>Joining Date: <b>{emp.joinDate || "—"}</b></span>
        <span>Evalution Period <b>{fmtDay(data.period.startDate)}</b> To <b>{fmtDay(data.period.endDate)}</b></span>
        <span>Experience: <b>Year {emp.experienceYears ?? "—"}</b></span>
      </div>
      <div className="flex flex-wrap justify-between gap-4 pt-4">
        {[
          ["Evaluated by:", "Kashif Majeed", "HR Manager / HOD"],
          ["Reviewed / Approved by:", "M. Shahbaz", "Director / C.E.O"],
          ["Employee Name:", emp.name, "Employee"],
        ].map(([label, sign, role]) => (
          <div key={label} className="text-center">
            <div className="italic text-[16px] text-foreground" style={{ fontFamily: "cursive" }}>{sign}</div>
            <div>{label} ______________________</div>
            <sub>{role}</sub>
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}
