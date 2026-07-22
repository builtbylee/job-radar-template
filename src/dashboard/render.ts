// HTML rendering for the dashboard. Server-rendered documents with inlined CSS
// and a small amount of progressive-enhancement JavaScript. No framework, no
// build step, no external assets — matching the existing Worker's htmlPage()
// pattern. Every dynamic value is HTML-escaped.

import type { OverviewData, CompanyListRow } from "./queries";

// ---------------------------------------------------------------------------
// Escaping and formatting
// ---------------------------------------------------------------------------

export function esc(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fmtTime(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  const d = new Date(ms);
  const now = Date.now();
  const diff = now - ms;
  const abs = Math.abs(diff);
  const mins = Math.round(abs / 60_000);
  const rel =
    mins < 1
      ? "just now"
      : mins < 60
        ? `${mins}m ${diff >= 0 ? "ago" : "ahead"}`
        : mins < 1440
          ? `${Math.round(mins / 60)}h ${diff >= 0 ? "ago" : "ahead"}`
          : `${Math.round(mins / 1440)}d ${diff >= 0 ? "ago" : "ahead"}`;
  return `<span title="${esc(d.toISOString())}">${esc(rel)}</span>`;
}

export function fmtDate(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  return esc(new Date(ms).toISOString().slice(0, 10));
}

// External URLs come from ATS feeds (semi-trusted). Only allow http(s) schemes
// through as clickable links, so a malicious feed cannot inject a javascript:
// URL. Returns an escaped, safe href, or "" if the URL is not http(s).
export function safeHref(url: string | null | undefined): string {
  if (!url) return "";
  const trimmed = String(url).trim();
  return /^https?:\/\//i.test(trimmed) ? esc(trimmed) : "";
}

// Render an external URL as a link when safe, otherwise as escaped plain text.
export function extLink(url: string | null | undefined, text?: string): string {
  const href = safeHref(url);
  const label = esc(text ?? url ?? "");
  return href ? `<a href="${href}" rel="noopener noreferrer">${label}</a>` : label;
}

// Email-status badge. The verified/inferred distinction is encoded by BOTH
// colour and text+icon, never colour alone.
export function emailBadge(status: string | null, hasEmail: boolean): string {
  if (!hasEmail) {
    return `<span class="badge badge-missing" title="No person-specific address">○ none</span>`;
  }
  switch (status) {
    case "user_verified":
      return `<span class="badge badge-verified" title="Directly confirmed by you">✓ user-verified</span>`;
    case "valid":
      return `<span class="badge badge-verified" title="Provider or SMTP verified">✓ verified</span>`;
    default:
      return `<span class="badge badge-inferred" title="Inferred / pattern-derived — NOT confirmed deliverable">~ inferred</span>`;
  }
}

export function coverageBadge(status: string): string {
  switch (status) {
    case "failing":
      return `<span class="badge badge-red" title="Recent consecutive failures">● failing</span>`;
    case "warning":
      return `<span class="badge badge-amber" title="Open coverage incident">▲ warning</span>`;
    default:
      return `<span class="badge badge-green" title="Healthy">● healthy</span>`;
  }
}

// ---------------------------------------------------------------------------
// Shell (nav + CSS)
// ---------------------------------------------------------------------------

export type NavKey =
  | "overview"
  | "companies"
  | "discover"
  | "contacts"
  | "jobs"
  | "reliability"
  | "outreach"
  | "settings";

const NAV: { key: NavKey; label: string; href: string; icon: string }[] = [
  { key: "overview", label: "Overview", href: "/dashboard", icon: "overview" },
  { key: "companies", label: "Companies", href: "/dashboard/companies", icon: "companies" },
  { key: "discover", label: "Discover", href: "/dashboard/discover", icon: "discover" },
  { key: "contacts", label: "Contacts", href: "/dashboard/contacts", icon: "contacts" },
  { key: "jobs", label: "Jobs", href: "/dashboard/jobs", icon: "jobs" },
  { key: "reliability", label: "Reliability", href: "/dashboard/reliability", icon: "reliability" },
  { key: "outreach", label: "Outreach", href: "/dashboard/outreach", icon: "outreach" },
  { key: "settings", label: "Settings", href: "/dashboard/settings", icon: "settings" },
];

// ---------------------------------------------------------------------------
// Inline SVG icons (no external assets). Feather-style, currentColor stroke.
// ---------------------------------------------------------------------------

const ICON_PATHS: Record<string, string> = {
  overview:
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>',
  companies:
    '<path d="M3 21h18"/><path d="M5 21V6l7-3 7 3v15"/><path d="M9 9.5h.01M12.5 9.5h.01M9 13h.01M12.5 13h.01"/>',
  discover:
    '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/><path d="M11 7v8M7 11h8"/>',
  contacts:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/>',
  jobs:
    '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  reliability: '<path d="M3 12h4l2.5 7 5-14L18 12h3"/>',
  outreach: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4 20-7Z"/>',
  settings:
    '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1.5" y1="14" x2="6.5" y2="14"/><line x1="9.5" y1="8" x2="14.5" y2="8"/><line x1="17.5" y1="16" x2="22.5" y2="16"/>',
  check: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m22 4-10 10.01-3-3"/>',
  warn:
    '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  crit:
    '<path d="M7.86 2h8.28L22 7.86v8.28L16.14 22H7.86L2 16.14V7.86L7.86 2Z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
  chevron: '<polyline points="9 18 15 12 9 6"/>',
  radar:
    '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 12 18.5 6.5"/>',
};

export function icon(name: string, size = 18): string {
  return `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] ?? ""}</svg>`;
}

const FAVICON_HREF = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#3a5bd9" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 12 18.5 6.5"/></svg>`,
)}`;

const CSS = `
:root {
  --bg: #f4f6f9; --surface: #ffffff; --surface-2: #eef1f6; --elevated: #ffffff;
  --ink: #10151d; --ink-soft: #303a48; --muted: #626d7d; --line: #e6e9f0; --line-soft: #eef1f5;
  --accent: #3a5bd9; --accent-soft: #eaeefc; --accent-ink: #ffffff;
  --green: #147a4a; --green-bg: #e6f4ec; --amber: #8a5a00; --amber-bg: #fbeecd; --red: #bf3131; --red-bg: #fbe7e7;
  --shadow-sm: 0 1px 2px rgba(16,21,29,.04), 0 1px 3px rgba(16,21,29,.06);
  --shadow-md: 0 2px 4px rgba(16,21,29,.05), 0 6px 16px rgba(16,21,29,.08);
  --radius: 10px; --radius-sm: 7px;
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
  --sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", Roboto, sans-serif;
  color-scheme: light;
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; font-family: var(--sans); color: var(--ink); background: var(--bg);
  font-size: 14px; line-height: 1.5; letter-spacing: -0.006em;
  -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
  font-feature-settings: "cv05" 1, "ss01" 1; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.ico { flex: none; vertical-align: middle; }
.layout { display: grid; grid-template-columns: 236px 1fr; min-height: 100vh; }

/* ---- Sidebar ---- */
nav.side { background: var(--surface); border-right: 1px solid var(--line); padding: 18px 14px;
  position: sticky; top: 0; height: 100vh; display: flex; flex-direction: column; gap: 2px; }
nav.side .brand { display: flex; align-items: center; gap: 9px; font-weight: 650; font-size: 15px;
  letter-spacing: -0.02em; padding: 4px 8px 16px; color: var(--ink); }
nav.side .brand .mark { color: var(--accent); display: inline-flex; }
nav.side .navlink { display: flex; align-items: center; gap: 11px; padding: 8px 10px; border-radius: var(--radius-sm);
  color: var(--muted); font-weight: 500; transition: background .14s ease, color .14s ease; }
nav.side .navlink .ico { color: var(--muted); transition: color .14s ease; }
nav.side .navlink:hover { background: var(--surface-2); color: var(--ink-soft); text-decoration: none; }
nav.side .navlink:hover .ico { color: var(--ink-soft); }
nav.side .navlink.active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
nav.side .navlink.active .ico { color: var(--accent); }

/* ---- Main + header ---- */
main { padding: 26px 32px 64px; min-width: 0; }
header.page { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px;
  margin-bottom: 24px; flex-wrap: wrap; }
header.page .eyebrow { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.09em;
  color: var(--muted); margin: 0 0 5px; }
header.page h1 { font-size: 23px; margin: 0; letter-spacing: -0.025em; font-weight: 640; }
header.page .meta { display: inline-flex; align-items: center; gap: 7px; color: var(--muted); font-size: 12px;
  font-family: var(--mono); background: var(--surface); border: 1px solid var(--line); border-radius: 999px;
  padding: 5px 11px; box-shadow: var(--shadow-sm); }

/* ---- Status strip ---- */
.status-strip { display: flex; align-items: center; gap: 12px; padding: 14px 18px; border-radius: var(--radius);
  margin-bottom: 22px; font-weight: 550; border: 1px solid transparent; box-shadow: var(--shadow-sm); }
.status-strip .ico { flex: none; }
.status-strip.ok { background: var(--green-bg); color: var(--green); border-color: color-mix(in srgb, var(--green) 22%, transparent); }
.status-strip.warn { background: var(--amber-bg); color: var(--amber); border-color: color-mix(in srgb, var(--amber) 22%, transparent); }
.status-strip.crit { background: var(--red-bg); color: var(--red); border-color: color-mix(in srgb, var(--red) 22%, transparent); }
.status-strip .sub { margin-left: auto; font-weight: 500; font-size: 12.5px; opacity: .85; display: flex; align-items: center; gap: 7px; }
.pulse { width: 8px; height: 8px; border-radius: 50%; background: currentColor; position: relative; }
.pulse::after { content: ""; position: absolute; inset: -4px; border-radius: 50%; border: 1px solid currentColor;
  opacity: .5; animation: pulsering 2.4s ease-out infinite; }
@keyframes pulsering { 0% { transform: scale(.6); opacity: .6; } 100% { transform: scale(1.5); opacity: 0; } }

/* ---- Banner (shared by other pages) ---- */
.banner { display: flex; align-items: center; gap: 10px; padding: 13px 17px; border-radius: var(--radius);
  margin-bottom: 20px; font-weight: 550; border: 1px solid transparent; box-shadow: var(--shadow-sm); }
.banner.ok { background: var(--green-bg); color: var(--green); border-color: color-mix(in srgb, var(--green) 22%, transparent); }
.banner.warn { background: var(--amber-bg); color: var(--amber); border-color: color-mix(in srgb, var(--amber) 22%, transparent); }
.banner.crit { background: var(--red-bg); color: var(--red); border-color: color-mix(in srgb, var(--red) 22%, transparent); }

/* ---- Section titles ---- */
.section-title { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.07em;
  color: var(--muted); margin: 0 0 12px; }

/* ---- Stat tiles ---- */
.stat-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 14px; margin-bottom: 26px; }
.stat { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 16px 18px;
  box-shadow: var(--shadow-sm); display: flex; flex-direction: column; gap: 3px; transition: box-shadow .16s ease, transform .16s ease, border-color .16s ease; }
.stat:hover { box-shadow: var(--shadow-md); transform: translateY(-1px); border-color: color-mix(in srgb, var(--accent) 28%, var(--line)); }
.stat .stat-l { font-size: 11.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
.stat .stat-n { font-size: 30px; font-weight: 660; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; line-height: 1.05; color: var(--ink); }
.stat .stat-sub { font-size: 12px; color: var(--muted); }
.stat.accent .stat-n { color: var(--accent); }

/* ---- Attention list ---- */
.panel { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); overflow: hidden; }
.panel-head { padding: 15px 18px 13px; border-bottom: 1px solid var(--line-soft); }
.panel-head h2 { margin: 0; font-size: 13px; font-weight: 600; letter-spacing: -0.01em; }
.attn-row { display: flex; align-items: center; gap: 13px; padding: 13px 18px; border-bottom: 1px solid var(--line-soft);
  color: var(--ink); transition: background .13s ease; }
.attn-row:last-child { border-bottom: none; }
.attn-row:hover { background: var(--surface-2); text-decoration: none; }
.attn-row .sevicon { display: inline-flex; }
.attn-row.crit .sevicon { color: var(--red); }
.attn-row.warn .sevicon { color: var(--amber); }
.attn-row .lbl { font-weight: 500; }
.attn-row .cnt { margin-left: auto; font-weight: 660; font-variant-numeric: tabular-nums; font-size: 15px; }
.attn-row .chev { color: var(--muted); display: inline-flex; transition: transform .14s ease; }
.attn-row:hover .chev { transform: translateX(2px); color: var(--ink-soft); }
.attn-empty { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 40px 18px; color: var(--green); text-align: center; }
.attn-empty .ico { color: var(--green); }
.attn-empty .t { font-weight: 600; }
.attn-empty .s { color: var(--muted); font-weight: 400; font-size: 13px; }

/* ---- Cards / generic ---- */
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 18px 20px; box-shadow: var(--shadow-sm); }
.card h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); font-weight: 600; margin: 0 0 14px; }
.empty-good { display: inline-flex; align-items: center; gap: 8px; color: var(--green); font-weight: 600; padding: 6px 0; }

/* ---- Tables ---- */
table { width: 100%; border-collapse: collapse; font-size: 13px; }
.tablewrap { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-sm); }
th { text-align: left; padding: 11px 14px; background: var(--surface-2); color: var(--muted); font-weight: 600;
  position: sticky; top: 0; white-space: nowrap; border-bottom: 1px solid var(--line); font-size: 11.5px;
  text-transform: uppercase; letter-spacing: 0.04em; }
td { padding: 11px 14px; border-bottom: 1px solid var(--line-soft); vertical-align: middle; }
tr:last-child td { border-bottom: none; }
tbody tr { transition: background .12s ease; }
tbody tr:hover { background: var(--surface-2); }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }

/* ---- Badges ---- */
.badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: 999px; font-size: 11.5px; font-weight: 600; white-space: nowrap; border: 1px solid transparent; }
.badge-verified, .badge-green { background: var(--green-bg); color: var(--green); border-color: color-mix(in srgb, var(--green) 18%, transparent); }
.badge-inferred, .badge-amber { background: var(--amber-bg); color: var(--amber); border-color: color-mix(in srgb, var(--amber) 18%, transparent); }
.badge-red { background: var(--red-bg); color: var(--red); border-color: color-mix(in srgb, var(--red) 18%, transparent); }
.badge-missing { background: var(--surface-2); color: var(--muted); border-color: var(--line); }

/* ---- Controls ---- */
.controls { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; align-items: center; }
.controls input[type=search] { padding: 8px 12px; border: 1px solid var(--line); border-radius: var(--radius-sm);
  background: var(--surface); color: var(--ink); min-width: 220px; font-size: 13px; box-shadow: var(--shadow-sm); transition: border-color .14s ease, box-shadow .14s ease; }
.controls input[type=search]:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
.discovery-search-card h2, .discovery-provider strong { margin: 0; }
.discovery-autocomplete { position: relative; margin-top: 14px; }
.discovery-autocomplete > input { width: 100%; padding: 11px 13px; border: 1px solid var(--line); border-radius: var(--radius-sm); color: var(--ink); background: var(--surface); font: inherit; }
.discovery-autocomplete > input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.discovery-suggestions { position: absolute; z-index: 20; inset: calc(100% + 6px) 0 auto; max-height: 360px; overflow-y: auto; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow-md); padding: 6px; }
.discovery-result { display: flex; align-items: center; gap: 14px; padding: 10px 11px; border-bottom: 1px solid var(--line-soft); }
.discovery-result:last-child { border-bottom: 0; }
.discovery-result-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 3px; }
.discovery-result-copy strong { font-size: 13.5px; }
.discovery-result-copy span, .discovery-status, .discovery-cost { font-size: 12px; color: var(--muted); }
.discovery-status { min-height: 18px; margin-top: 7px; }
.discovery-provider { display: flex; align-items: center; justify-content: space-between; gap: 18px; }
.discovery-provider p { margin: 5px 0 0; max-width: 720px; }
.discovery-results { margin-top: 14px; }
.discovery-results:not(:empty) { border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 6px; }
.discovery-empty { margin: 8px; }
@media (max-width: 620px) {
  .discovery-provider, .discovery-result { align-items: stretch; flex-direction: column; }
  .discovery-result .btn { width: 100%; }
}
.chip { padding: 6px 12px; border: 1px solid var(--line); border-radius: 999px; background: var(--surface);
  color: var(--muted); cursor: pointer; font-size: 12px; font-weight: 500; user-select: none; transition: background .13s ease, color .13s ease, border-color .13s ease; }
.chip:hover { border-color: color-mix(in srgb, var(--accent) 35%, var(--line)); color: var(--ink-soft); }
.chip[aria-pressed=true] { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.chip[disabled] { opacity: 0.45; cursor: not-allowed; }
.muted { color: var(--muted); }
.run-details { margin: 0; padding: 0 18px 18px; }
.mono { font-family: var(--mono); font-size: 12px; }
.disabled-note { display: flex; gap: 9px; align-items: flex-start; background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--radius-sm);
  padding: 12px 15px; color: var(--muted); font-size: 13px; margin: 12px 0; }
.pager { display: flex; gap: 10px; align-items: center; margin-top: 16px; }
.btn { padding: 7px 13px; border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--surface); color: var(--ink); cursor: pointer; font-weight: 500; box-shadow: var(--shadow-sm); transition: background .13s ease, border-color .13s ease; }
.btn:hover { background: var(--surface-2); text-decoration: none; }
.btn[aria-disabled=true] { opacity: 0.4; pointer-events: none; }
.btn.primary { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.btn.primary:hover { background: color-mix(in srgb, var(--accent) 88%, black); }
.btn:active { transform: translateY(1px); }
.btn.danger { color: var(--red); border-color: color-mix(in srgb, var(--red) 30%, var(--line)); }
.page-actions { display: flex; gap: 8px; margin-left: auto; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 18px; }
.field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.field.full { grid-column: 1 / -1; }
.field label { color: var(--ink-soft); font-size: 12px; font-weight: 600; }
.field input, .field select { width: 100%; padding: 9px 11px; border: 1px solid var(--line); border-radius: var(--radius-sm);
  background: var(--surface); color: var(--ink); font: inherit; box-shadow: var(--shadow-sm); }
.field input:focus, .field select:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.field .help { color: var(--muted); font-size: 11.5px; }
[hidden] { display: none !important; }
.check-field { display: flex; gap: 9px; align-items: flex-start; color: var(--ink-soft); }
.check-field input { margin-top: 3px; }
.form-actions { display: flex; gap: 9px; align-items: center; flex-wrap: wrap; margin-top: 16px; }
.form-status { min-height: 20px; color: var(--muted); font-size: 12px; }
.form-status.error { color: var(--red); }
.form-status.success { color: var(--green); }
.archived-strip { margin-bottom: 18px; padding: 11px 14px; border-radius: var(--radius-sm); background: var(--surface-2); color: var(--muted); border: 1px solid var(--line); }
.subtle-divider { height: 1px; background: var(--line-soft); margin: 18px 0; }
.audit-list { display: grid; gap: 8px; }
.audit-row { display: flex; justify-content: space-between; gap: 12px; padding: 9px 0; border-bottom: 1px solid var(--line-soft); }
.audit-row:last-child { border-bottom: none; }
.skip { position: absolute; left: -999px; }
.skip:focus { left: 8px; top: 8px; background: var(--accent); color: var(--accent-ink); padding: 8px 12px; border-radius: var(--radius-sm); z-index: 10; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
.detail-grid { display: grid; grid-template-columns: minmax(0, 210px) 1fr; gap: 9px 18px; font-size: 13px; }
.detail-grid dt { color: var(--muted); min-width: 0; overflow-wrap: anywhere; }
.detail-grid dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.detail-grid dt.config-key { overflow-wrap: normal; word-break: normal; hyphens: none; }

/* ---- Responsive ---- */
@media (max-width: 1024px) {
  .layout { grid-template-columns: 1fr; }
  nav.side { position: static; height: auto; flex-direction: row; flex-wrap: wrap; align-items: center; padding: 10px 12px; gap: 4px; }
  nav.side .brand { padding: 4px 8px; }
  nav.side .navlink { padding: 7px 11px; }
  nav.side .navlink span.txt { display: inline; }
  .cols { grid-template-columns: 1fr; }
  .form-grid { grid-template-columns: 1fr; }
}
@media (max-width: 620px) {
  main { padding: 18px 15px 52px; }
  header.page h1 { font-size: 21px; }
  nav.side .navlink span.txt { display: none; }
  nav.side .navlink { padding: 8px; }
  table, thead, tbody, th, td, tr { display: block; }
  thead { position: absolute; left: -9999px; }
  .tablewrap { box-shadow: none; border: none; background: transparent; }
  tr { border: 1px solid var(--line); border-radius: var(--radius-sm); margin-bottom: 10px; padding: 6px 4px; background: var(--surface); box-shadow: var(--shadow-sm); }
  td { border: none; border-bottom: 1px solid var(--line-soft); padding: 7px 12px; display: flex; justify-content: space-between; gap: 12px; text-align: right; }
  tr td:last-child { border-bottom: none; }
  td::before { content: attr(data-label); color: var(--muted); font-weight: 600; text-align: left; }
  .status-strip .sub { display: none; }
}
@media (prefers-reduced-motion: reduce) { *, *::after { transition: none !important; animation: none !important; } }
`;

export function shell(opts: {
  title: string;
  active: NavKey;
  meta?: string;
  eyebrow?: string;
  body: string;
  extraScript?: string;
  csrfToken?: string;
}): string {
  const nav = NAV.map(
    (n) =>
      `<a class="navlink${n.key === opts.active ? " active" : ""}" href="${n.href}"${n.key === opts.active ? ' aria-current="page"' : ""}>${icon(n.icon)}<span class="txt">${esc(n.label)}</span></a>`,
  ).join("");
  const meta = opts.meta
    ? `<div class="meta">${icon("radar", 13)}${esc(opts.meta)}</div>`
    : "";
  const eyebrow = opts.eyebrow ? `<p class="eyebrow">${esc(opts.eyebrow)}</p>` : "";
  const csrfMeta = opts.csrfToken
    ? `<meta name="job-radar-csrf" content="${esc(opts.csrfToken)}">`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="robots" content="noindex, nofollow">
${csrfMeta}
<title>${esc(opts.title)} · Job Radar</title>
<link rel="icon" href="${FAVICON_HREF}">
<style>${CSS}</style></head>
<body>
<a href="#main" class="skip">Skip to content</a>
<div class="layout">
<nav class="side" aria-label="Sections">
  <div class="brand"><span class="mark">${icon("radar", 20)}</span> Job Radar</div>
  ${nav}
</nav>
<main id="main">
<header class="page">
  <div>${eyebrow}<h1>${esc(opts.title)}</h1></div>
  ${meta}
</header>
${opts.body}
</main>
</div>${opts.extraScript ? `\n<script>${opts.extraScript}</script>` : ""}
</body></html>`;
}

// ---------------------------------------------------------------------------
// Reference page 1: Overview
// ---------------------------------------------------------------------------

export function renderOverview(d: OverviewData): string {
  const problems: { label: string; n: number; href: string; sev: "crit" | "warn" }[] = [
    { label: "Feed failures", n: d.failingFeeds, href: "/dashboard/reliability", sev: d.failingFeeds > 5 ? "crit" : "warn" },
    { label: "Failing watchlist pages", n: d.failingWatchlistPages, href: "/dashboard/reliability", sev: "warn" },
    { label: "Open coverage incidents", n: d.openCoverageIncidents, href: "/dashboard/reliability", sev: "warn" },
    { label: "Pending alerts", n: d.pendingAlerts, href: "/dashboard/reliability", sev: "warn" },
    { label: "Dead-letter alerts", n: d.deadLetterAlerts, href: "/dashboard/reliability", sev: "crit" },
    { label: "Employers missing a leader", n: d.contacts.missingLeader, href: "/dashboard/contacts", sev: "warn" },
    { label: "Contacts missing an email", n: d.contacts.missingEmail, href: "/dashboard/contacts", sev: "warn" },
    { label: "Unverified emails", n: d.contacts.unverified, href: "/dashboard/contacts", sev: "warn" },
  ];
  const active = problems.filter((p) => p.n > 0);
  const critical = d.deadLetterAlerts > 0 || d.failingFeeds > 5;
  const stripClass = active.length === 0 ? "ok" : critical ? "crit" : "warn";
  const stripIcon = active.length === 0 ? "check" : critical ? "crit" : "warn";
  const stripText =
    active.length === 0
      ? "All systems healthy — nothing needs attention."
      : critical
        ? "Needs attention — one or more problems require action."
        : "Mostly healthy — a few items to review.";

  const stat = (n: number | string, l: string, accent = false, sub?: string) =>
    `<div class="stat${accent ? " accent" : ""}"><span class="stat-l">${esc(l)}</span><span class="stat-n">${esc(n)}</span>${sub ? `<span class="stat-sub">${sub}</span>` : ""}</div>`;

  const coverage = d.coverageCycle;
  const coveragePercent =
    coverage.activeFeeds === 0
      ? 100
      : Math.min(
          100,
          Math.round((coverage.checkedInWindow / coverage.activeFeeds) * 100),
        );
  const coverageWindowLabel = `${coverage.targetWindowMinutes}m`;
  const nextDueTime = coverage.nextDue ? fmtTime(coverage.nextDue.at) : "—";
  const nextDueName = coverage.nextDue
    ? esc(coverage.nextDue.name)
    : "No enabled feed";

  const stats = `
    <div class="stat-grid">
      ${stat(d.activeFeeds, "Active feeds")}
      ${stat(d.watchlistEmployers, "Watchlist")}
      ${stat(`${coverage.checkedInWindow}/${coverage.activeFeeds}`, `Checked · ${coverageWindowLabel}`, coveragePercent < 95, `${coveragePercent}% of active feeds`)}
      ${stat(d.observationsRecent, "Jobs seen · 7d")}
      ${stat(d.relevantJobsRecent, "Relevant · 7d", true)}
      ${stat(d.contacts.verified, "Verified contacts")}
    </div>`;
  const latestRun = d.latestRun;
  const runStatus =
    latestRun?.status === "succeeded"
      ? "Completed"
      : latestRun?.status === "partial_failure"
        ? "Completed with failures"
        : latestRun?.status === "failed"
          ? "Failed"
          : latestRun?.status === "running"
            ? "Running"
            : "No run recorded";
  const duration =
    latestRun?.durationMs === null || latestRun?.durationMs === undefined
      ? "—"
      : latestRun.durationMs < 1_000
        ? `${latestRun.durationMs} ms`
        : `${(latestRun.durationMs / 1_000).toFixed(1)} s`;
  const coveragePanel = `
    <div class="panel">
      <div class="panel-head"><h2>Rolling coverage cycle</h2><span class="muted">Target: every employer every ${coverageWindowLabel}</span></div>
      <div class="stat-grid">
        ${stat(`${coverage.checkedInWindow}/${coverage.activeFeeds}`, "Checked in target window", coveragePercent < 95, `${coveragePercent}% covered`)}
        ${stat(coverage.dueNow, "Due now")}
        ${stat(coverage.behindSchedule, "Behind schedule", coverage.behindSchedule > 0, "More than 5m overdue")}
        ${stat(`${coverage.maxPerInvocation}/min`, "Current batch size", false, `${coverage.hourlyCapacity}/hour capacity`)}
        ${stat(`${coverage.estimatedCycleMinutes}m`, "Estimated full cycle")}
        ${stat(nextDueTime, "Next due employer", false, nextDueName)}
      </div>
      <p class="muted run-details">Job Radar checks a small batch every minute to spread load across ATS providers; this panel shows whether the full employer list is being covered over the rolling target window.</p>
    </div>`;

  const latestRunPanel = `
    <div class="panel">
      <div class="panel-head"><h2>Latest one-minute run</h2><span class="muted">${latestRun ? fmtTime(latestRun.startedAt) : "—"}</span></div>
      ${
        latestRun
          ? `<div class="stat-grid">
              ${stat(runStatus, "Status")}
              ${stat(latestRun.companiesChecked, "Employers checked in this slice")}
              ${stat(latestRun.jobsObserved, "Jobs observed")}
              ${stat(latestRun.titleMatches, "Title matches")}
              ${stat(latestRun.locationMatches, "Location matches")}
              ${stat(latestRun.alertsQueued, "Alerts queued", latestRun.alertsQueued > 0)}
            </div>
            <p class="muted run-details">Watchlist pages checked: ${latestRun.watchlistPagesChecked} · Alerts delivered: ${latestRun.alertsDelivered} · Failures: ${latestRun.failures} · Duration: ${duration}</p>`
          : `<p class="muted run-details">Run history will appear after the next scheduled invocation.</p>`
      }
    </div>`;

  const attnBody =
    active.length === 0
      ? `<div class="attn-empty">${icon("check", 30)}<span class="t">Nothing needs attention</span><span class="s">Every monitored surface is healthy.</span></div>`
      : active
          .map(
            (p) =>
              `<a class="attn-row ${p.sev}" href="${p.href}"><span class="sevicon">${icon(p.sev, 17)}</span><span class="lbl">${esc(p.label)}</span><span class="cnt">${p.n}</span><span class="chev">${icon("chevron", 16)}</span></a>`,
          )
          .join("");

  return `
    <div class="status-strip ${stripClass}">${icon(stripIcon, 20)}<span>${esc(stripText)}</span>
      <span class="sub"><span class="pulse"></span> Last scheduled run ${fmtTime(latestRun?.startedAt ?? null)}</span>
    </div>
    <p class="section-title">System</p>
    ${stats}
    ${coveragePanel}
    ${latestRunPanel}
    <div class="panel">
      <div class="panel-head"><h2>Needs attention</h2></div>
      ${attnBody}
    </div>`;
}

// ---------------------------------------------------------------------------
// Reference page 2: Companies
// ---------------------------------------------------------------------------

const COMPANIES_FILTER_JS = `
(function(){
  var search=document.getElementById('q');
  var chips=[].slice.call(document.querySelectorAll('.chip[data-filter]'));
  var rows=[].slice.call(document.querySelectorAll('tbody tr'));
  var active={};
  function apply(){
    var term=(search.value||'').toLowerCase();
    rows.forEach(function(r){
      var name=(r.getAttribute('data-name')||'').toLowerCase();
      var okTerm=!term||name.indexOf(term)>=0;
      var okFilters=Object.keys(active).every(function(f){
        return !active[f]|| r.getAttribute('data-'+f)==='1';
      });
      r.style.display=(okTerm&&okFilters)?'':'none';
    });
    var shown=rows.filter(function(r){return r.style.display!=='none';}).length;
    var c=document.getElementById('count'); if(c) c.textContent=shown+' shown';
  }
  if(search) search.addEventListener('input',apply);
  chips.forEach(function(chip){
    chip.addEventListener('click',function(){
      var f=chip.getAttribute('data-filter');
      active[f]=!active[f];
      chip.setAttribute('aria-pressed',active[f]?'true':'false');
      apply();
    });
  });
})();
`;

export function renderCompanies(rows: CompanyListRow[]): string {
  const chip = (f: string, label: string) =>
    `<button class="chip" data-filter="${f}" aria-pressed="false">${esc(label)}</button>`;

  const body = rows
    .map((c) => {
      const hasEmail = Boolean(c.contactEmail);
      const verified = c.contactEmailStatus === "valid" || c.contactEmailStatus === "user_verified";
      return `<tr data-name="${esc(c.name)}"
        data-active="${c.archivedAt === null ? 1 : 0}"
        data-archived="${c.archivedAt === null ? 0 : 1}"
        data-feed="${c.kind === "feed" ? 1 : 0}"
        data-watchlist="${c.kind === "watchlist" ? 1 : 0}"
        data-healthy="${c.coverageStatus === "healthy" ? 1 : 0}"
        data-failing="${c.coverageStatus === "failing" ? 1 : 0}"
        data-warning="${c.coverageStatus === "warning" ? 1 : 0}"
        data-missingleader="${c.contactName ? 0 : 1}"
        data-missingemail="${c.contactName && !hasEmail ? 1 : 0}"
        data-unverified="${hasEmail && !verified ? 1 : 0}"
        data-verified="${verified ? 1 : 0}">
        <td data-label="Company"><a href="/dashboard/companies/${encodeURIComponent(c.key)}">${esc(c.displayName)}</a></td>
        <td data-label="Type">${c.kind === "watchlist" ? "watchlist" : esc(c.provider ?? "—")}</td>
        <td data-label="Status">${c.archivedAt === null ? coverageBadge(c.coverageStatus) : '<span class="badge badge-missing">archived</span>'}</td>
        <td class="num" data-label="Fails">${c.consecutiveFailures || ""}</td>
        <td data-label="Last success">${fmtTime(c.lastSuccessAt)}</td>
        <td class="num" data-label="Jobs">${c.jobsObserved || ""}</td>
        <td class="num" data-label="Relevant">${c.relevantJobs || ""}</td>
        <td data-label="Contact">${c.contactName ? esc(c.contactName) : '<span class="muted">— none</span>'}${c.isExecutiveFallback ? ' <span class="badge badge-missing">fallback</span>' : ""}</td>
        <td data-label="Email">${emailBadge(c.contactEmailStatus, hasEmail)}</td>
        <td data-label="Action"><a class="btn" href="/dashboard/companies/${encodeURIComponent(c.key)}">Edit</a></td>
      </tr>`;
    })
    .join("");

  return `
    <div class="controls">
      <input type="search" id="q" placeholder="Search company…" aria-label="Search company">
      ${chip("active", "Active")}${chip("archived", "Archived")}
      ${chip("feed", "Active feed")}${chip("watchlist", "Watchlist")}
      ${chip("healthy", "Healthy")}${chip("failing", "Failing")}${chip("warning", "Coverage warning")}
      ${chip("missingleader", "Missing leader")}${chip("missingemail", "Missing email")}
      ${chip("unverified", "Unverified email")}${chip("verified", "Verified email")}
      <span class="muted mono" id="count">${rows.length} shown</span>
      <span class="page-actions"><a class="btn primary" href="/dashboard/companies/new">Add employer</a></span>
    </div>
    <div class="tablewrap"><table>
      <thead><tr><th>Company</th><th>Provider / type</th><th>Status</th><th class="num">Fails</th>
      <th>Last success</th><th class="num">Jobs</th><th class="num">Relevant</th><th>Contact</th><th>Email</th><th>Action</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>`;
}

export const companiesScript = COMPANIES_FILTER_JS;
