export type TerminalLineKind = "prompt" | "out" | "err" | "ok" | "dim" | "work";

export interface TerminalLine {
  kind: TerminalLineKind;
  text: string;
  detail?: string;
}

function textClass(kind: TerminalLineKind): string {
  switch (kind) {
    case "prompt":
      return "text-[color:var(--color-ink-50)]";
    case "err":
      return "text-[color:var(--color-signal-err,#f56868)]";
    case "ok":
      return "text-[color:var(--color-signal-ok,#6fe8a7)]";
    case "dim":
      return "text-[color:var(--color-ink-400)]";
    default:
      return "text-[color:var(--color-ink-100)]";
  }
}

/**
 * One rendered terminal line (gutter glyph + colored text + optional trailing
 * detail). Shared by HowItWorksTabs and StackREPL so both simulated terminals
 * style identical kinds identically.
 */
export default function TerminalLineRow({ line }: { line: TerminalLine }) {
  return (
    <div className="flex items-start gap-2">
      {line.kind === "prompt" && (
        <span className="text-[color:var(--color-blade-400)] select-none">›</span>
      )}
      {line.kind === "work" && (
        <span className="text-[color:var(--color-signal-ok,#6fe8a7)] select-none">✓</span>
      )}
      {line.kind === "err" && (
        <span className="text-[color:var(--color-signal-err,#f56868)] select-none">✕</span>
      )}
      {(line.kind === "out" || line.kind === "dim" || line.kind === "ok") && (
        <span className="select-none" style={{ opacity: 0 }}>
          ·
        </span>
      )}
      <div className="flex-1 min-w-0 break-words">
        <span className={textClass(line.kind)}>{line.text}</span>
        {line.detail && (
          <span className="ml-2 text-[color:var(--color-ink-500)] text-[11px]">{line.detail}</span>
        )}
      </div>
    </div>
  );
}
