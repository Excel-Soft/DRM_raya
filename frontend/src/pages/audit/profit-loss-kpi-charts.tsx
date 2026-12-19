import { useMemo } from "react";
import { Bar, BarChart, CartesianGrid, Cell, Legend, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/** Minimal shape the charts need from a report row. */
type Row = {
  name: string; department: string; kind: string;
  cost: { salary: number; commission: number; expensesShare: number; deptExpenses: number; extraDiscount: number; total: number };
  income: { total: number };
  profit: number;
  sales: { nc: number };
  targets: { nc: number };
  achievement: { nc: number | null };
};

// Chart colours by role (light / dark steps of the validated reference palette).
const VIZ_CSS = `
.pl-viz { --pl-series-1:#257de0; --pl-series-2:#f47230; --pl-pos:#257de0; --pl-neg:#ec4647;
  --pl-grid:#e5e7eb; --pl-axis:#666666; --pl-ref:#9ca3af; }
.dark .pl-viz { --pl-series-1:#338ced; --pl-series-2:#e76624; --pl-pos:#338ced; --pl-neg:#eb6263;
  --pl-grid:#2e2e2e; --pl-axis:#9c9c9c; --pl-ref:#6b7280; }
`;

const compact = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e7 ? `${(a / 1e7).toFixed(1)} Cr` : a >= 1e5 ? `${(a / 1e5).toFixed(1)} L` : a >= 1e3 ? `${Math.round(a / 1e3)}k` : `${Math.round(a)}`;
  return n < 0 ? `-${s}` : s;
};
const full = (n: number) => Math.round(n).toLocaleString("en-US");
const axisTick = { fill: "var(--pl-axis)", fontSize: 11 };
const shortName = (s: string) => (s.length > 22 ? `${s.slice(0, 21)}…` : s);

function Tip({ active, payload, label, pct }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <div className="font-semibold mb-1">{payload[0]?.payload?.full || label}</div>
      {payload.map((p: any) => (
        <div key={p.dataKey} className="flex items-center gap-2">
          <span className="inline-block h-2 w-2 rounded-sm" style={{ background: p.color || p.payload?.fill }} />
          <span className="text-muted-foreground">{p.name}</span>
          <span className="ml-auto font-medium">{pct ? `${Math.round(p.value)}%` : full(p.value)}</span>
        </div>
      ))}
      {payload[0]?.payload?.note && <div className="text-muted-foreground mt-1">{payload[0].payload.note}</div>}
    </div>
  );
}

export function PlCharts({ rows }: { rows: Row[] }) {
  const depts = useMemo(() => {
    const m = new Map<string, { name: string; cost: number; income: number; profit: number; people: number }>();
    for (const r of rows) {
      const d = m.get(r.department) || { name: r.department, cost: 0, income: 0, profit: 0, people: 0 };
      d.cost += r.cost.total; d.income += r.income.total; d.profit += r.profit; d.people += 1;
      m.set(r.department, d);
    }
    return Array.from(m.values()).map((d) => ({ ...d, short: shortName(d.name), full: `${d.name} (${d.people})` }));
  }, [rows]);
  const byProfit = useMemo(() => [...depts].sort((a, b) => b.profit - a.profit), [depts]);
  const byCost = useMemo(() => [...depts].sort((a, b) => b.cost - a.cost), [depts]);
  const costParts = useMemo(() => {
    const s = (k: keyof Row["cost"]) => rows.reduce((t, r) => t + (r.cost[k] || 0), 0);
    return [
      { name: "Salary", value: s("salary") }, { name: "Commission", value: s("commission") },
      { name: "Expenses share", value: s("expensesShare") }, { name: "Dept. expenses", value: s("deptExpenses") },
      { name: "Extra discount", value: s("extraDiscount") },
    ].filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  }, [rows]);
  const costTotal = costParts.reduce((t, x) => t + x.value, 0);
  const nc = useMemo(() => rows.filter((r) => r.kind === "sales" && r.targets.nc > 0)
    .map((r) => ({
      name: r.name, short: shortName(r.name), full: r.name,
      value: Math.round((r.achievement.nc || 0) * 100),
      note: `${r.sales.nc} of ${Math.round(r.targets.nc)} NC`,
    }))
    .sort((a, b) => b.value - a.value), [rows]);

  if (!rows.length) return null;
  const barH = (n: number) => Math.max(160, n * 26 + 40);

  return (
    <div className="pl-viz grid lg:grid-cols-2 gap-4">
      <style>{VIZ_CSS}</style>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Profit / Loss by Department</CardTitle>
          <p className="text-xs text-muted-foreground">Income − cost. <span style={{ color: "var(--pl-pos)" }}>■</span> profit · <span style={{ color: "var(--pl-neg)" }}>■</span> loss</p></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={barH(byProfit.length)}>
            <BarChart data={byProfit} layout="vertical" margin={{ left: 8, right: 16 }} barCategoryGap={4}>
              <CartesianGrid horizontal={false} stroke="var(--pl-grid)" />
              <XAxis type="number" tickFormatter={compact} tick={axisTick} axisLine={false} tickLine={false} />
              <YAxis type="category" dataKey="short" width={150} tick={axisTick} axisLine={false} tickLine={false} />
              <ReferenceLine x={0} stroke="var(--pl-ref)" />
              <Tooltip content={<Tip />} cursor={{ fill: "var(--pl-grid)", opacity: 0.4 }} />
              <Bar dataKey="profit" name="Profit / Loss" radius={4} maxBarSize={18}>
                {byProfit.map((d) => <Cell key={d.name} fill={d.profit >= 0 ? "var(--pl-pos)" : "var(--pl-neg)"} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Cost vs Income by Department</CardTitle>
          <p className="text-xs text-muted-foreground">Sorted by cost.</p></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={barH(byCost.length)}>
            <BarChart data={byCost} layout="vertical" margin={{ left: 8, right: 16 }} barCategoryGap={4} barGap={2}>
              <CartesianGrid horizontal={false} stroke="var(--pl-grid)" />
              <XAxis type="number" tickFormatter={compact} tick={axisTick} axisLine={false} tickLine={false} />
              <YAxis type="category" dataKey="short" width={150} tick={axisTick} axisLine={false} tickLine={false} />
              <Tooltip content={<Tip />} cursor={{ fill: "var(--pl-grid)", opacity: 0.4 }} />
              <Legend verticalAlign="top" height={24} iconType="square" wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="cost" name="Cost" fill="var(--pl-series-1)" radius={[0, 4, 4, 0]} maxBarSize={9} />
              <Bar dataKey="income" name="Income" fill="var(--pl-series-2)" radius={[0, 4, 4, 0]} maxBarSize={9} />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Where the Cost Goes</CardTitle>
          <p className="text-xs text-muted-foreground">Total {full(costTotal)} for the people shown.</p></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={barH(costParts.length)}>
            <BarChart data={costParts.map((x) => ({ ...x, full: `${x.name} · ${costTotal > 0 ? Math.round((x.value / costTotal) * 100) : 0}% of cost` }))}
              layout="vertical" margin={{ left: 8, right: 48 }} barCategoryGap={6}>
              <CartesianGrid horizontal={false} stroke="var(--pl-grid)" />
              <XAxis type="number" tickFormatter={compact} tick={axisTick} axisLine={false} tickLine={false} />
              <YAxis type="category" dataKey="name" width={110} tick={axisTick} axisLine={false} tickLine={false} />
              <Tooltip content={<Tip />} cursor={{ fill: "var(--pl-grid)", opacity: 0.4 }} />
              <Bar dataKey="value" name="Amount" fill="var(--pl-series-1)" radius={[0, 4, 4, 0]} maxBarSize={18}
                label={{ position: "right", fill: "var(--pl-axis)", fontSize: 11, formatter: (v: number) => `${costTotal > 0 ? Math.round((v / costTotal) * 100) : 0}%` }} />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">NC Target Achievement (Sales)</CardTitle>
          <p className="text-xs text-muted-foreground">Lines at 60% (on track) and 100% (met). {nc.length} people with an NC target.</p></CardHeader>
        <CardContent>
          {nc.length === 0 ? <p className="text-sm text-muted-foreground py-8 text-center">No sales targets for the people shown.</p> : (
            <div className="max-h-[520px] overflow-y-auto">
              <ResponsiveContainer width="100%" height={barH(nc.length)}>
                <BarChart data={nc} layout="vertical" margin={{ left: 8, right: 40 }} barCategoryGap={4}>
                  <CartesianGrid horizontal={false} stroke="var(--pl-grid)" />
                  <XAxis type="number" domain={[0, (max: number) => Math.max(120, Math.ceil(max / 20) * 20)]} tickFormatter={(v) => `${v}%`} tick={axisTick} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="short" width={150} tick={axisTick} axisLine={false} tickLine={false} />
                  <ReferenceLine x={60} stroke="var(--pl-ref)" strokeDasharray="4 3" />
                  <ReferenceLine x={100} stroke="var(--pl-ref)" />
                  <Tooltip content={<Tip pct />} cursor={{ fill: "var(--pl-grid)", opacity: 0.4 }} />
                  <Bar dataKey="value" name="NC achieved" fill="var(--pl-series-1)" radius={[0, 4, 4, 0]} maxBarSize={16}
                    label={{ position: "right", fill: "var(--pl-axis)", fontSize: 11, formatter: (v: number) => `${v}%` }} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
