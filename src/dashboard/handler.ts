// Top-level dashboard dispatcher. Gates every /dashboard page and API route
// request behind Cloudflare Access verification, then routes to HTML pages or
// the authenticated JSON API. Returns null for non-dashboard paths so the main
// Worker fetch handler can continue to its existing routes.

import { verifyAccessRequest } from "./auth";
import { authConfig, type DashboardEnv } from "./types";
import { handleDashboardApi, isDashboardApiPath } from "./api";
import { csrfCookie, csrfTokenForRequest } from "./csrf";
import {
  getOverview,
  getCompanies,
  getCompanyDetail,
  getJobs,
  parseJobsQuery,
  getContacts,
  getIncidents,
  getOutreach,
  getSettings,
  getEmployerDirectory,
  clampLimit,
  clampOffset,
} from "./queries";
import {
  esc,
  shell,
  renderOverview,
  renderCompanies,
  companiesScript,
} from "./render";
import {
  renderCompanyDetail,
  renderJobs,
  jobsScript,
  renderContacts,
  renderReliability,
  renderOutreach,
  outreachScript,
  renderSettings,
  renderNewCompany,
  catalogEditorScript,
  settingsScript,
  renderEmployerDirectory,
  employerDirectoryScript,
} from "./pages";
import { getCompanyDiscoveryCandidate } from "../company-discovery";

function htmlResponse(
  html: string,
  status = 200,
  csrfToken?: string,
): Response {
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  });
  if (csrfToken) {
    headers.set("set-cookie", csrfCookie(csrfToken));
  }
  return new Response(html, {
    status,
    headers,
  });
}

function forbidden(reason: string): Response {
  return htmlResponse(
    shell({
      title: "Access denied",
      active: "overview",
      body: `<div class="banner crit">Access denied: ${reason}. This dashboard is restricted.</div>`,
    }),
    403,
  );
}

export async function handleDashboardRequest(
  request: Request,
  env: DashboardEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!isDashboardPath(path)) {
    return null;
  }

  // Every dashboard surface requires a valid Access identity.
  const auth = await verifyAccessRequest(request, authConfig(env));
  if (!auth.ok) {
    if (isDashboardApiPath(path)) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 403,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
    return forbidden(auth.reason ?? "not authorised");
  }
  if (!auth.email) {
    return forbidden("authenticated identity is missing");
  }

  const apiResponse = await handleDashboardApi(request, env, auth.email);
  if (apiResponse) return apiResponse;

  // HTML pages
  try {
    const csrfToken = csrfTokenForRequest(request);
    const dashboardShell = (
      options: Parameters<typeof shell>[0],
    ): string => shell({ ...options, csrfToken });
    const pageResponse = (html: string, status = 200): Response =>
      htmlResponse(html, status, csrfToken);

    if (path === "/dashboard" || path === "/dashboard/") {
      const d = await getOverview(env);
      return pageResponse(
        dashboardShell({
          title: "Overview",
          active: "overview",
          eyebrow: "Operations",
          meta: `catalog ${d.catalogVersion}`,
          body: renderOverview(d),
        }),
      );
    }
    if (path === "/dashboard/companies") {
      const rows = await getCompanies(env);
      return pageResponse(
        dashboardShell({
          title: "Companies",
          active: "companies",
          eyebrow: "Monitoring",
          meta: `${rows.length} employers`,
          body: renderCompanies(rows),
          extraScript: companiesScript,
        }),
      );
    }
    if (path === "/dashboard/discover") {
      const data = await getEmployerDirectory(
        env,
        url.searchParams.get("sector"),
        url.searchParams.get("q") ?? "",
      );
      return pageResponse(
        dashboardShell({
          title: "Discover employers",
          active: "discover",
          eyebrow: "Directory",
          meta: `${data.rows.length} employers`,
          body: renderEmployerDirectory(data),
          extraScript: employerDirectoryScript,
        }),
      );
    }
    if (path === "/dashboard/companies/new") {
      const candidateId = Number.parseInt(url.searchParams.get("candidate") ?? "", 10);
      const candidate = Number.isSafeInteger(candidateId)
        ? await getCompanyDiscoveryCandidate(env, candidateId)
        : null;
      return pageResponse(
        dashboardShell({
          title: "Add employer",
          active: "companies",
          eyebrow: "Catalog",
          body: renderNewCompany(candidate ? {
            displayName: candidate.displayName,
            companyDomain: candidate.website,
            candidateId: candidate.id,
          } : undefined),
          extraScript: catalogEditorScript,
        }),
      );
    }
    if (path.startsWith("/dashboard/companies/")) {
      const name = decodeURIComponent(path.slice("/dashboard/companies/".length));
      const detail = await getCompanyDetail(env, name);
      if (!detail.base) {
        return pageResponse(
          dashboardShell({
            title: "Company not found",
            active: "companies",
            body: `<div class="banner warn">No employer named “${esc(name)}”.</div>`,
          }),
          404,
        );
      }
      return pageResponse(
        dashboardShell({
          title: detail.base.displayName,
          active: "companies",
          eyebrow: "Employer",
          meta: detail.base.kind === "watchlist" ? "watchlist employer" : `provider ${detail.base.provider ?? "—"}`,
          body: renderCompanyDetail(detail),
          extraScript: catalogEditorScript,
        }),
      );
    }
    if (path === "/dashboard/jobs") {
      const q = parseJobsQuery(url.searchParams);
      const data = await getJobs(env, q);
      return pageResponse(
        dashboardShell({
          title: "Jobs",
          active: "jobs",
          eyebrow: "Observations",
          meta: `${data.total} observations`,
          body: renderJobs(data, q, url),
          extraScript: jobsScript,
        }),
      );
    }
    if (path === "/dashboard/contacts") {
      const rows = await getContacts(env);
      return pageResponse(
        dashboardShell({
          title: "Contacts",
          active: "contacts",
          eyebrow: "Completeness",
          meta: `${rows.length} employers`,
          body: renderContacts(rows),
          extraScript: companiesScript,
        }),
      );
    }
    if (path === "/dashboard/reliability") {
      const data = await getIncidents(env);
      return pageResponse(
        dashboardShell({ title: "Reliability", active: "reliability", eyebrow: "Health", body: renderReliability(data) }),
      );
    }
    if (path === "/dashboard/outreach") {
      const data = await getOutreach(
        env,
        url.searchParams.get("status"),
        clampLimit(url.searchParams.get("limit")),
        clampOffset(url.searchParams.get("offset")),
      );
      return pageResponse(
        dashboardShell({
          title: "Outreach",
          active: "outreach",
          eyebrow: "Workflow",
          body: renderOutreach(data),
          extraScript: outreachScript,
        }),
      );
    }
    if (path === "/dashboard/settings") {
      const data = await getSettings(env);
      return pageResponse(
        dashboardShell({
          title: "Settings",
          active: "settings",
          eyebrow: "Configuration",
          body: renderSettings(data),
          extraScript: settingsScript,
        }),
      );
    }
    return pageResponse(
      dashboardShell({ title: "Not found", active: "overview", body: `<div class="banner warn">Page not found.</div>` }),
      404,
    );
  } catch {
    return htmlResponse(
      shell({
        title: "Error",
        active: "overview",
        body: `<div class="banner crit">Something went wrong loading this page.</div>`,
      }),
      500,
    );
  }
}

export function isDashboardPath(path: string): boolean {
  return path === "/dashboard" || path.startsWith("/dashboard/");
}
