import { spawn } from "child_process";
import { existsSync, promises as fs } from "fs";
import os from "os";
import path from "path";
import { randomUUID } from "crypto";

// Add Expense -> Auto Fetch Mode. Reads a photographed Web Excels cash voucher
// (Voucher No, Dated, DEBIT narration, Rs. / Total Amount) with a FREE, offline OCR:
// PaddleOCR models through RapidOCR + onnxruntime (backend/ocr/voucher_ocr.py, venv made
// by backend/ocr/setup.sh). No paid API. The Python script returns text boxes; the field
// picking below uses the printed labels as anchors.

export interface VoucherReadResult {
  voucherNumber: string | null;
  date: string | null; // YYYY-MM-DD
  amount: number | null;
  detail: string | null;
  confidence: "high" | "medium" | "low";
  notes: string | null;
}

export class VoucherOcrError extends Error {
  constructor(message: string, public status = 500) {
    super(message);
  }
}

interface OcrLine {
  text: string;
  score: number;
  box: [number, number, number, number]; // x1, y1, x2, y2
}
interface OcrRead {
  text: string;
  score: number;
}
interface OcrOutput {
  width: number;
  height: number;
  rotation: number;
  lines: OcrLine[];
  reads?: { date?: OcrRead[]; voucher?: OcrRead[]; amount?: OcrRead[] };
  error?: string;
}

function ocrDir(): string {
  const candidates = [
    process.env.VOUCHER_OCR_DIR,
    path.resolve(process.cwd(), "ocr"),
    path.resolve(process.cwd(), "backend", "ocr"),
  ].filter(Boolean) as string[];
  return candidates.find((d) => existsSync(path.join(d, ".venv", "bin", "python"))) || candidates[1];
}

export function voucherOcrConfigured(): boolean {
  return existsSync(path.join(ocrDir(), ".venv", "bin", "python"));
}

// The OCR uses all CPU cores for ~8s; run at most 2 at a time.
let running = 0;
const waiting: Array<() => void> = [];
async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

function runOcr(file: string): Promise<OcrOutput> {
  const dir = ocrDir();
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(dir, ".venv", "bin", "python"), [path.join(dir, "voucher_ocr.py"), file], {
      env: { ...process.env, OMP_NUM_THREADS: "4" },
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new VoucherOcrError("Reading the voucher took too long. Please fill it manually.", 504));
    }, 90_000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const json = JSON.parse(out.trim().split("\n").pop() || "");
        if (json.error) return reject(new VoucherOcrError(json.error, 422));
        resolve(json);
      } catch {
        console.error("[voucher-ocr] bad output", err.slice(-800));
        reject(new VoucherOcrError("Could not read the voucher. Please fill it manually.", 502));
      }
    });
  });
}

// ---------------------------------------------------------------- field picking

const cx = (l: OcrLine) => (l.box[0] + l.box[2]) / 2;
const cy = (l: OcrLine) => (l.box[1] + l.box[3]) / 2;
const hgt = (l: OcrLine) => l.box[3] - l.box[1];
const wid = (l: OcrLine) => l.box[2] - l.box[0];
const isVertical = (l: OcrLine) => hgt(l) > wid(l) * 1.5 && l.text.length > 3;
const sameRow = (a: OcrLine, b: OcrLine) =>
  Math.min(a.box[3], b.box[3]) - Math.max(a.box[1], b.box[1]) > Math.min(hgt(a), hgt(b)) * 0.3;
const find = (lines: OcrLine[], re: RegExp) => lines.find((l) => re.test(l.text));

const LABEL_RE =
  /^(debit|credit|rs\.?|ps\.?|dated|voucher\s*no|total\s*amount|received the sum.*|on account of|by cheque.*|signature|cashier|accountant|proprietor.*)[-:.\s]*$/i;

function parseAmount(text: string): number | null {
  const t = text.replace(/\/-?$/, "").replace(/[,\s]/g, "").replace(/[oO]/g, "0");
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

function pickVoucherNumber(lines: OcrLine[]): string | null {
  const anchor = find(lines, /voucher\s*n[o0]/i);
  if (anchor) {
    const inline = anchor.text.replace(/.*voucher\s*n[o0]\.?/i, "").replace(/\D/g, "");
    if (inline.length >= 2) return inline;
  }
  const cands = lines.filter((l) => /^[\s#:.]*\d{2,10}[\s.]*$/.test(l.text) && !/\+|-/.test(l.text));
  if (!cands.length) return null;
  if (!anchor) return null;
  // nearest digit box to the right of / just above the "Voucher No" label
  const ax = anchor.box[2];
  const ay = cy(anchor);
  const best = cands
    .filter((l) => cx(l) > anchor.box[0] && Math.abs(cy(l) - ay) < hgt(anchor) * 4)
    .sort((a, b) => Math.hypot(a.box[0] - ax, cy(a) - ay) - Math.hypot(b.box[0] - ax, cy(b) - ay))[0];
  return best ? best.text.replace(/\D/g, "") : null;
}

const DATE_RE = /(\d{1,2})\s*[-/.,]\s*(\d{1,2})(?:\s*[-/.,]\s*(\d{2,4}))?/;

function toIsoDate(d: number, m: number, y: number | null): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const today = new Date();
  let year = y == null ? today.getFullYear() : y < 100 ? 2000 + y : y;
  const mk = (yy: number) => new Date(Date.UTC(yy, m - 1, d));
  // No (or unreadable) year: the latest year that is not in the future.
  if (y == null && mk(year).getTime() > today.getTime() + 86_400_000) year -= 1;
  const dt = mk(year);
  if (dt.getUTCDate() !== d) return null;
  if (year < 2000 || year > today.getFullYear() + 1) return null;
  return dt.toISOString().slice(0, 10);
}

// Handwritten digits often come back as look-alike letters ("1l", "3O").
function normalizeDigits(t: string): string {
  return t
    .replace(/dated/gi, "")
    .replace(/[lI|!\]\[ijJ]/g, "1")
    .replace(/[oODQ]/g, "0")
    .replace(/[sS]/g, "5")
    .replace(/[zZ]/g, "2")
    .replace(/—|–|_|~/g, "-");
}

interface DateParts { d: number | null; m: number | null; y: number | null }
function parseDateParts(text: string): DateParts | null {
  const t = normalizeDigits(text);
  if (/\+92|\d{3,}-\d{3,}/.test(t)) return null;
  const m = /(\d{1,2})?\s*[-/.,]\s*(\d{1,2})\s*(?:[-/.,]\s*(\d{1,4})?)?/.exec(t);
  if (!m) return null;
  const d = m[1] ? Number(m[1]) : null;
  const mo = Number(m[2]);
  const y = m[3] ? Number(m[3]) : null;
  if (mo < 1 || mo > 12) return null;
  if (d != null && (d < 1 || d > 31)) return { d: null, m: mo, y };
  return { d, m: mo, y };
}

// Weighted vote; a shorter value that is the start of a longer one ("1" vs "11", "3" vs "30")
// is treated as a cut-off read of it.
function vote(values: Array<{ v: number; w: number; digits: number }>): { value: number | null; share: number } {
  if (!values.length) return { value: null, share: 0 };
  const tally = new Map<number, number>();
  for (const x of values) tally.set(x.v, (tally.get(x.v) || 0) + x.w);
  for (const x of values) {
    const longer = Array.from(tally.keys()).filter((k) => String(k).length > String(x.v).length && String(k).startsWith(String(x.v)));
    if (longer.length === 1) {
      tally.set(longer[0], (tally.get(longer[0]) || 0) + x.w);
      tally.set(x.v, (tally.get(x.v) || 0) - x.w);
    }
  }
  const total = values.reduce((s, x) => s + x.w, 0);
  const [value, w] = Array.from(tally.entries()).sort((a, b) => b[1] - a[1])[0];
  return { value, share: total ? w / total : 0 };
}

function pickDate(lines: OcrLine[], reads: OcrRead[]): { date: string | null; note: string | null } {
  const cands: Array<DateParts & { w: number; text: string }> = [];
  for (const r of reads) {
    const p = parseDateParts(r.text);
    if (p) cands.push({ ...p, w: r.score, text: r.text });
  }
  const anchor = find(lines, /dated/i);
  if (anchor) {
    const near = lines
      .filter((l) => l !== anchor || /\d/.test(l.text))
      .filter((l) => Math.abs(cy(l) - cy(anchor)) < hgt(anchor) * 2.5 && l.box[0] >= anchor.box[0] - 5 && l.box[0] - anchor.box[2] < wid(anchor) * 3);
    for (const l of near) {
      const p = parseDateParts(l.text);
      if (!p) continue;
      if (p.y == null) {
        // "30-11-" with the year in the next box on the same row ("26")
        const next = lines
          .filter((o) => o !== l && sameRow(o, l) && o.box[0] >= l.box[2] - 5 && o.box[0] - l.box[2] < hgt(l) * 3)
          .sort((a, b) => a.box[0] - b.box[0])[0];
        if (next && /^\s*\d{2,4}\s*$/.test(normalizeDigits(next.text))) p.y = Number(normalizeDigits(next.text).trim());
      }
      cands.push({ ...p, w: l.score * 0.9, text: l.text });
    }
  }
  if (!cands.length) {
    // no "Dated" label found: any full date anywhere
    for (const l of lines) {
      const p = parseDateParts(l.text);
      if (p && p.d != null && p.y != null) cands.push({ ...p, w: l.score, text: l.text });
    }
  }
  const pick = (k: "d" | "m" | "y") =>
    vote(cands.filter((c) => c[k] != null).map((c) => ({ v: c[k] as number, w: c.w, digits: String(c[k]).length })));
  const d = pick("d");
  const m = pick("m");
  const y = pick("y");
  const year = y.value != null && y.value < 100 && String(y.value).length === 1 ? null : y.value; // "2" = cut-off year
  if (d.value == null || m.value == null) {
    return { date: null, note: cands.length ? "Could not read the date clearly, please enter it." : null };
  }
  const iso = toIsoDate(d.value, m.value, year);
  if (!iso) return { date: null, note: "Could not read the date clearly, please enter it." };
  const doubtful = d.share < 0.6 || m.share < 0.6 || (year != null && y.share < 0.6) || year == null;
  const ageDays = (Date.now() - Date.parse(iso)) / 86_400_000;
  const old = ageDays > 120;
  return {
    date: iso,
    note: doubtful || old ? `Please check the date (read as ${iso.split("-").reverse().join("-")}).` : null,
  };
}

function parseAmountLoose(text: string): number | null {
  // "2744/-", "2744/=", "2,744.00"
  const t = normalizeDigits(text).replace(/\s*\/\s*[-=]*\s*$/, "").replace(/[-=]+$/, "");
  return parseAmount(t);
}

function pickAmount(
  lines: OcrLine[],
  voucherNo: string | null,
  reads: OcrRead[],
): { amount: number | null; note: string | null } {
  const totals = lines.filter((l) => /total\s*amount/i.test(l.text)).sort((a, b) => a.box[1] - b.box[1]);
  const totalVals: Array<{ v: number; w: number; digits: number }> = [];
  for (const r of reads) {
    const n = parseAmountLoose(r.text);
    if (n) totalVals.push({ v: n, w: r.score, digits: 0 });
  }
  const t = totals[0];
  if (t) {
    const inline = parseAmountLoose(t.text.replace(/.*total\s*amount[:\s]*/i, ""));
    if (inline) totalVals.push({ v: inline, w: t.score, digits: 0 });
    const right = lines
      .filter((l) => l !== t && sameRow(l, t) && l.box[0] >= t.box[2] - 10)
      .sort((a, b) => a.box[0] - b.box[0]);
    for (const r of right) {
      const n = parseAmountLoose(r.text);
      if (n) {
        totalVals.push({ v: n, w: r.score, digits: 0 });
        break;
      }
    }
  }
  const total = vote(totalVals).value;

  // The line amounts under "Rs." (above Total Amount), added up.
  let colSum: number | null = null;
  const rs = find(lines, /^rs\.?$/i);
  if (rs) {
    const col = lines.filter(
      (l) =>
        l.box[1] > rs.box[3] &&
        (!t || cy(l) < t.box[1]) &&
        Math.abs(cx(l) - cx(rs)) < wid(rs) * 3 &&
        parseAmountLoose(l.text) != null &&
        l.text.replace(/\D/g, "") !== voucherNo,
    );
    if (col.length) colSum = col.reduce((s, l) => s + (parseAmountLoose(l.text) || 0), 0);
  }

  // A trailing "/-" is often read as an extra digit (2744/- -> 2749); if any read of the total
  // matches the Rs. lines, there is no real conflict.
  const anyMatch = colSum != null && totalVals.some((x) => Math.abs(x.v - colSum!) < 0.001);
  if (colSum != null && total != null && Math.abs(colSum - total) > 0.001 && !anyMatch) {
    return {
      amount: colSum,
      note: `Total Amount looks like ${total} but the Rs. lines add up to ${colSum}; ${colSum} is filled, please check.`,
    };
  }
  return { amount: colSum ?? total, note: null };
}

function pickDetail(lines: OcrLine[], amount: number | null): string | null {
  const debit = find(lines, /^debit/i);
  if (!debit) return null;
  const total = lines.filter((l) => /total\s*amount/i.test(l.text)).sort((a, b) => a.box[1] - b.box[1])[0];
  const credit = find(lines, /^credit/i);
  const bottom = Math.min(total?.box[1] ?? Infinity, credit?.box[1] ?? Infinity);
  const rs = find(lines, /^rs\.?$/i);
  const rightEdge = rs ? rs.box[0] - 10 : Infinity;
  const top = debit.box[1] - hgt(debit) * 2;
  const body = lines.filter(
    (l) =>
      !isVertical(l) &&
      cy(l) > top &&
      cy(l) < bottom &&
      l.box[0] >= debit.box[0] - 20 &&
      cx(l) < rightEdge &&
      !LABEL_RE.test(l.text.trim()) &&
      !(amount != null && parseAmount(l.text) === amount),
  );
  if (!body.length) return null;
  // group into rows, then left-to-right
  body.sort((a, b) => cy(a) - cy(b));
  const rows: OcrLine[][] = [];
  for (const l of body) {
    const row = rows.find((r) => sameRow(r[0], l));
    if (row) row.push(l);
    else rows.push([l]);
  }
  const text = rows
    .map((r) => r.sort((a, b) => a.box[0] - b.box[0]).map((l) => l.text.replace(/^debit[-:\s]*/i, "")).join(" "))
    .join(" ")
    .replace(/[三一]/g, "E")
    .replace(/\s+/g, " ")
    .trim();
  return text || null;
}

export function extractVoucherFields(out: OcrOutput): VoucherReadResult {
  const lines = out.lines.filter((l) => l.text.trim());
  const reads = out.reads || {};
  // Voucher no: the zoomed re-reads vote, the plain read is the fallback.
  const vReads = (reads.voucher || [])
    .map((r) => ({ v: Number(normalizeDigits(r.text).replace(/\D/g, "")), w: r.score, digits: 0, raw: normalizeDigits(r.text).replace(/\D/g, "") }))
    .filter((r) => r.raw.length >= 3 && r.raw.length <= 10);
  const plainNo = pickVoucherNumber(lines);
  if (plainNo) vReads.push({ v: Number(plainNo), w: 0.9, digits: 0, raw: plainNo });
  const vWin = vote(vReads).value;
  const voucherNumber = vWin != null ? vReads.find((r) => r.v === vWin)!.raw : null; // keeps leading zeros
  const { date, note: dateNote } = pickDate(lines, reads.date || []);
  const { amount, note: amountNote } = pickAmount(lines, voucherNumber, reads.amount || []);
  const detail = pickDetail(lines, amount);
  const found = [voucherNumber, date, amount, detail].filter((v) => v != null).length;
  const notes: string[] = [];
  if (dateNote) notes.push(dateNote);
  if (amountNote) notes.push(amountNote);
  if (!find(lines, /voucher|dated|total/i)) notes.push("This does not look like a voucher photo, or it is too blurred.");
  if (detail) notes.push("Detail is read from handwriting, please correct spelling.");
  return {
    voucherNumber,
    date,
    amount,
    detail,
    confidence: found === 4 ? "high" : found >= 2 ? "medium" : "low",
    notes: notes.join(" ") || null,
  };
}

export async function readVoucher(dataUrl: string): Promise<VoucherReadResult> {
  if (!voucherOcrConfigured()) {
    throw new VoucherOcrError("Voucher reading is not set up on the server (run backend/ocr/setup.sh). Please use Simple Mode.", 503);
  }
  const m = /^data:([^;,]+);base64,([\s\S]+)$/.exec(dataUrl || "");
  if (!m) throw new VoucherOcrError("Upload the voucher as an image.", 400);
  const mime = m[1].toLowerCase();
  const ext = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/bmp": ".bmp" }[mime];
  if (!ext) throw new VoucherOcrError("Voucher must be a JPG, PNG, WEBP or BMP photo.", 400);
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > 12 * 1024 * 1024) throw new VoucherOcrError("Voucher photo is too large.", 400);

  const file = path.join(os.tmpdir(), `voucher-${randomUUID()}${ext}`);
  await fs.writeFile(file, buf);
  try {
    const out = await withSlot(() => runOcr(file));
    return extractVoucherFields(out);
  } finally {
    fs.unlink(file).catch(() => {});
  }
}
