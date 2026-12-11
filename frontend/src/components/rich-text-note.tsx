import { useRef } from "react";

// Small rich-text editor (bold / italic / underline / lists) and a safe viewer for
// the HTML it produces. The viewer keeps only a whitelist of formatting tags and
// drops every attribute, so stored notes can never run script or load content.

const ALLOWED_TAGS = new Set(["B", "STRONG", "I", "EM", "U", "S", "STRIKE", "UL", "OL", "LI", "BR", "P", "DIV", "SPAN", "FONT"]);

export function sanitizeNoteHtml(html: string): string {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const clean = (node: Node, out: Node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        out.appendChild(document.createTextNode(child.textContent || ""));
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as Element;
        if (ALLOWED_TAGS.has(el.tagName)) {
          const copy = document.createElement(el.tagName === "FONT" ? "span" : el.tagName.toLowerCase());
          clean(el, copy);
          out.appendChild(copy);
        } else if (!["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED"].includes(el.tagName)) {
          clean(el, out);
        }
      }
    });
  };
  const root = document.createElement("div");
  clean(doc.body.firstChild || doc.body, root);
  return root.innerHTML;
}

export function noteHtmlToText(html: string): string {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(html, "text/html");
  return (doc.body.textContent || "").replace(/ /g, " ").trim();
}

export function RichTextNoteEditor({
  onChange,
  placeholder = "Type here...",
  minHeight = 180,
}: {
  onChange: (html: string) => void;
  placeholder?: string;
  minHeight?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cmd = (command: string) => {
    ref.current?.focus();
    document.execCommand(command, false, undefined);
    onChange(ref.current?.innerHTML || "");
  };
  const btn = "px-2 py-0.5 rounded hover:bg-slate-200 dark:hover:bg-zinc-700 select-none";
  return (
    <div className="rounded-md border border-slate-300 dark:border-zinc-700">
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-300 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-2 py-1.5 text-[13px] text-slate-600 dark:text-zinc-300">
        <button type="button" title="Bold" className={`${btn} font-bold`} onMouseDown={(e) => { e.preventDefault(); cmd("bold"); }}>B</button>
        <button type="button" title="Italic" className={`${btn} italic`} onMouseDown={(e) => { e.preventDefault(); cmd("italic"); }}>I</button>
        <button type="button" title="Underline" className={`${btn} underline`} onMouseDown={(e) => { e.preventDefault(); cmd("underline"); }}>U</button>
        <button type="button" title="Strikethrough" className={`${btn} line-through`} onMouseDown={(e) => { e.preventDefault(); cmd("strikeThrough"); }}>S</button>
        <span className="mx-1 h-4 w-px bg-slate-300 dark:bg-zinc-700" />
        <button type="button" title="Bullet list" className={btn} onMouseDown={(e) => { e.preventDefault(); cmd("insertUnorderedList"); }}>• List</button>
        <button type="button" title="Numbered list" className={btn} onMouseDown={(e) => { e.preventDefault(); cmd("insertOrderedList"); }}>1. List</button>
      </div>
      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder}
        className="w-full overflow-auto bg-white p-3 text-sm outline-none dark:bg-zinc-900 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 empty:before:content-[attr(data-placeholder)] empty:before:text-slate-400"
        style={{ minHeight, cursor: "text" }}
        onInput={(e) => onChange(e.currentTarget.innerHTML)}
      />
    </div>
  );
}

export function RichTextNoteView({ html, className = "" }: { html: string | null | undefined; className?: string }) {
  if (!html) return null;
  return (
    <div
      className={`text-sm text-slate-700 dark:text-zinc-200 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 ${className}`}
      dangerouslySetInnerHTML={{ __html: sanitizeNoteHtml(html) }}
    />
  );
}
