// Small, safe template engine for Scheduled Jobs emails (no code runs from templates).
//   {{name}} / {{employee.name}}      value, HTML-escaped
//   {{#each rows}} … {{/each}}        loop; inside, {{company}} reads the row, {{@index}} = 1-based number,
//                                     {{@root.report.date}} reads the top-level data
//   {{#if total}} … {{else}} … {{/if}} truthy check (empty arrays are false)
//   {{#unless x}} … {{/unless}}
// Unknown variables render as "" and are reported in `missing` so the UI can warn.

type Scope = { data: any; root: any; index?: number };

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function escapeHtml(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
}

function lookup(path: string, scope: Scope, missing: Set<string>): any {
  const p = path.trim();
  if (p === "this" || p === ".") return scope.data;
  if (p === "@index") return (scope.index ?? 0) + 1;
  let base = scope.data;
  let parts = p.split(".");
  if (parts[0] === "@root") { base = scope.root; parts = parts.slice(1); }
  else if (parts[0] === "this") parts = parts.slice(1);
  const walk = (obj: any) => parts.reduce((o, k) => (o == null ? undefined : o[k]), obj);
  let v = walk(base);
  if (v === undefined && base !== scope.root) v = walk(scope.root); // fall back to top-level data
  if (v === undefined) missing.add(p);
  return v;
}

function truthy(v: any): boolean {
  return Array.isArray(v) ? v.length > 0 : !!v;
}

type Node =
  | { t: "text"; v: string }
  | { t: "var"; path: string }
  | { t: "block"; kind: "each" | "if" | "unless"; path: string; body: Node[]; alt: Node[] };

const TOKEN = /\{\{\s*([#/]?)(each|if|unless|else)?\s*([^}]*?)\s*\}\}/g;

function parse(src: string): Node[] {
  const root: Node[] = [];
  const stack: { node: Extract<Node, { t: "block" }>; inAlt: boolean }[] = [];
  const out = () => (stack.length ? (stack[stack.length - 1].inAlt ? stack[stack.length - 1].node.alt : stack[stack.length - 1].node.body) : root);
  let last = 0;
  let m: RegExpExecArray | null;
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(src))) {
    if (m.index > last) out().push({ t: "text", v: src.slice(last, m.index) });
    last = TOKEN.lastIndex;
    const [, sigil, kw, rest] = m;
    if (sigil === "#" && kw && kw !== "else") {
      const node = { t: "block" as const, kind: kw as "each" | "if" | "unless", path: rest, body: [], alt: [] };
      out().push(node);
      stack.push({ node, inAlt: false });
    } else if (sigil === "/" && kw) {
      if (!stack.length || stack[stack.length - 1].node.kind !== kw) throw new Error(`Unexpected {{/${kw}}}`);
      stack.pop();
    } else if (!sigil && kw === "else" && !rest) {
      if (!stack.length) throw new Error("{{else}} outside a block");
      stack[stack.length - 1].inAlt = true;
    } else {
      out().push({ t: "var", path: (kw ? `${kw} ${rest}` : rest).trim() });
    }
  }
  if (last < src.length) out().push({ t: "text", v: src.slice(last) });
  if (stack.length) throw new Error(`Missing {{/${stack[stack.length - 1].node.kind}}}`);
  return root;
}

function renderNodes(nodes: Node[], scope: Scope, missing: Set<string>, escape: boolean): string {
  let s = "";
  for (const n of nodes) {
    if (n.t === "text") s += n.v;
    else if (n.t === "var") {
      const v = lookup(n.path, scope, missing);
      const str = v == null ? "" : typeof v === "number" ? v.toLocaleString("en-US") : String(v);
      s += escape ? escapeHtml(str) : str;
    } else if (n.kind === "each") {
      const list = lookup(n.path, scope, missing);
      if (Array.isArray(list) && list.length) {
        list.forEach((item, i) => { s += renderNodes(n.body, { data: item, root: scope.root, index: i }, missing, escape); });
      } else s += renderNodes(n.alt, scope, missing, escape);
    } else {
      const ok = truthy(lookup(n.path, scope, missing));
      s += renderNodes((n.kind === "if" ? ok : !ok) ? n.body : n.alt, scope, missing, escape);
    }
  }
  return s;
}

export function renderTemplate(src: string, data: any, opts: { escape?: boolean } = {}): { output: string; missing: string[] } {
  const missing = new Set<string>();
  const output = renderNodes(parse(src || ""), { data, root: data }, missing, opts.escape !== false);
  return { output, missing: Array.from(missing) };
}

/** Throws a readable error if the template has broken blocks. */
export function validateTemplate(src: string): void {
  parse(src || "");
}
