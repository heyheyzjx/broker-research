import { SITE } from "../site.ts";

export function Wordmark({ size = 24, className = "", title = SITE.name }: { size?: number; className?: string; title?: string }) {
  return (
    <span className={`inline-flex items-center gap-[0.36em] font-black leading-none tracking-[-0.03em] ${className}`} style={{ fontSize: Math.round(size * 0.92) }} aria-label={title} role="img">
      <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true" focusable="false">
        <rect width="64" height="64" rx="17" fill="#0F675B"/>
        <path d="M13 16a3 3 0 0 1 3-3h27a3 3 0 0 1 3 3v30a5 5 0 0 0 5 5H21a8 8 0 0 1-8-8Z" fill="#FFFDF4"/>
        <path d="M50 23h4v22a2 2 0 0 1-4 0Z" fill="#85DEBE"/>
        <path d="M21 23h17M21 31h17M21 39h10" stroke="#0F675B" strokeWidth="3.5" strokeLinecap="round"/>
      </svg>
      <span aria-hidden="true">{SITE.name}</span>
    </span>
  );
}

export function RingMark({ className = "", spinning = false }: { className?: string; spinning?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={`${className} ${spinning ? "motion-safe:animate-spin" : ""}`} aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" opacity=".22" strokeWidth="2" />
      <path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" fill="none" />
    </svg>
  );
}
