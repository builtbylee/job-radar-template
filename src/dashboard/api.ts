// Authenticated JSON API for the dashboard. Every handler assumes the request
// has already passed Access verification in handler.ts. Mutations additionally
// require same-origin JSON requests and a double-submit CSRF token.

import type { DashboardEnv } from "./types";
import { mutationRequestError } from "./csrf";
import {
  archiveSecondaryContact,
  CatalogMutationError,
  createCatalogSource,
  createSecondaryContact,
  exportCatalog,
  setCatalogSourceArchived,
  updateCatalogSource,
  updateSecondaryContact,
  validateCatalogSource,
  replaceTargetLocations,
  addEmployerFromDirectory,
  markJobContactedManually,
} from "./mutations";
import {
  acceptContactEnrichment,
  ContactEnrichmentError,
  enqueueContactEnrichment,
  rejectContactEnrichment,
} from "../contact-enrichment";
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
  clampLimit,
  clampOffset,
  getEmployerDirectory,
  getEmployerAutocomplete,
} from "./queries";
import {
  autocompleteCompanies,
  companyDiscoveryJsonBody,
  CompanyDiscoveryError,
  searchCompaniesBySector,
  selectCompanyDiscoveryResult,
} from "../company-discovery";
import {
  approveAndSendFollowUp,
  getFollowUpDraftView,
  rejectFollowUp,
  updateFollowUpDraft,
  type OutreachEnv,
} from "../outreach";

function outreachEnv(env: DashboardEnv): OutreachEnv {
  return env as unknown as OutreachEnv;
}

function json(
  data: unknown,
  status = 200,
  extraHeaders?: HeadersInit,
): Response {
  const headers = new Headers(extraHeaders);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  return new Response(JSON.stringify(data), {
    status,
    // Personal contact data must never be cached by shared caches.
    headers,
  });
}

/**
 * Handle a `/dashboard/api/*` request. Returns a Response, or null if the path
 * is not an API path (so the caller can try HTML routes).
 */
export function isDashboardApiPath(path: string): boolean {
  return path.startsWith("/dashboard/api/");
}

export async function handleDashboardApi(
  request: Request,
  env: DashboardEnv,
  actor: string,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!isDashboardApiPath(path)) {
    return null;
  }
  const mutating = request.method !== "GET";
  if (mutating) {
    const requestError = mutationRequestError(request);
    if (requestError) {
      return json({ error: requestError }, 403);
    }
  }

  try {
    if (
      path === "/dashboard/api/catalog/validate" &&
      request.method === "POST"
    ) {
      return json(await validateCatalogSource(request, env));
    }
    if (path === "/dashboard/api/catalog/export" && request.method === "GET") {
      return json(await exportCatalog(env), 200, {
        "content-disposition":
          'attachment; filename="job-radar-catalog.json"',
      });
    }
    if (path === "/dashboard/api/overview") {
      if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
      return json(await getOverview(env));
    }
    if (path === "/dashboard/api/companies") {
      if (request.method === "POST") {
        return json(await createCatalogSource(request, env, actor), 201);
      }
      if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
      return json({ rows: await getCompanies(env) });
    }
    if (path.startsWith("/dashboard/api/companies/")) {
      const suffix = path.slice("/dashboard/api/companies/".length);
      const segments = suffix.split("/").map((segment) => decodeURIComponent(segment));
      const key = segments[0] ?? "";
      if (!key) return json({ error: "missing company" }, 400);

      if (segments.length === 1) {
        if (request.method === "PUT") {
          return json(await updateCatalogSource(request, env, actor, key));
        }
        if (request.method !== "GET") {
          return json({ error: "method not allowed" }, 405);
        }
        const detail = await getCompanyDetail(env, key);
        if (!detail.base) return json({ error: "company not found" }, 404);
        return json(detail);
      }

      if (
        segments.length === 2 &&
        segments[1] === "enrichment" &&
        request.method === "POST"
      ) {
        return json(
          await enqueueContactEnrichment(request, env, key),
          201,
        );
      }
      if (
        segments.length === 2 &&
        segments[1] === "archive" &&
        request.method === "POST"
      ) {
        return json(
          await setCatalogSourceArchived(request, env, actor, key, true),
        );
      }
      if (
        segments.length === 2 &&
        segments[1] === "restore" &&
        request.method === "POST"
      ) {
        return json(
          await setCatalogSourceArchived(request, env, actor, key, false),
        );
      }
      if (
        segments.length === 2 &&
        segments[1] === "secondary-contacts" &&
        request.method === "POST"
      ) {
        return json(
          await createSecondaryContact(request, env, actor, key),
          201,
        );
      }
      if (
        segments.length === 3 &&
        segments[1] === "secondary-contacts"
      ) {
        const id = Number.parseInt(segments[2] ?? "", 10);
        if (!Number.isSafeInteger(id) || id < 1) {
          return json({ error: "invalid contact" }, 400);
        }
        if (request.method === "PUT") {
          return json(
            await updateSecondaryContact(request, env, actor, key, id),
          );
        }
        if (request.method === "DELETE") {
          return json(
            await archiveSecondaryContact(request, env, actor, key, id),
          );
        }
      }
      return json({ error: "not found" }, 404);
    }
    if (path === "/dashboard/api/directory") {
      if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
      return json(
        await getEmployerDirectory(
          env,
          url.searchParams.get("sector"),
          url.searchParams.get("q") ?? "",
        ),
      );
    }
    if (path === "/dashboard/api/discovery/autocomplete") {
      if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
      const query = url.searchParams.get("q") ?? "";
      const localRows = await getEmployerAutocomplete(env, query);
      let externalRows: Awaited<ReturnType<typeof autocompleteCompanies>>["rows"] = [];
      let externalConfigured = false;
      let providerError: string | null = null;
      try {
        const external = await autocompleteCompanies(env, query);
        externalConfigured = external.configured;
        const localNames = new Set(
          localRows.map((row) => row.displayName.toLocaleLowerCase("en-GB")),
        );
        externalRows = external.rows.filter(
          (row) => !localNames.has(row.displayName.toLocaleLowerCase("en-GB")),
        );
      } catch (error) {
        if (error instanceof CompanyDiscoveryError) {
          providerError = error.message;
        } else {
          throw error;
        }
      }
      return json({
        localRows,
        externalRows,
        externalConfigured,
        providerError,
      });
    }
    if (path === "/dashboard/api/discovery/sector-search") {
      if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
      const body = await companyDiscoveryJsonBody(request);
      return json(await searchCompaniesBySector(env, body.sector, body.maxCredits));
    }
    if (path === "/dashboard/api/discovery/select") {
      if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
      const body = await companyDiscoveryJsonBody(request);
      const selected = await selectCompanyDiscoveryResult(
        env,
        actor,
        body.cacheKey,
        body.providerCompanyId,
      );
      if (selected.kind === "directory") {
        return json({
          kind: "monitoring",
          ...(await addEmployerFromDirectory(env, actor, selected.directoryKey)),
        }, 201);
      }
      return json(selected, 201);
    }
    if (path.startsWith("/dashboard/api/directory/")) {
      const suffix = path.slice("/dashboard/api/directory/".length);
      const segments = suffix.split("/").map((segment) => decodeURIComponent(segment));
      if (segments.length === 2 && segments[1] === "add" && request.method === "POST") {
        return json(await addEmployerFromDirectory(env, actor, segments[0] ?? ""), 201);
      }
      return json({ error: "not found" }, 404);
    }
    if (path.startsWith("/dashboard/api/enrichment/")) {
      const suffix = path.slice("/dashboard/api/enrichment/".length);
      const segments = suffix.split("/").map((segment) => decodeURIComponent(segment));
      const id = Number.parseInt(segments[0] ?? "", 10);
      if (!Number.isSafeInteger(id) || id < 1) {
        return json({ error: "invalid enrichment request" }, 400);
      }
      if (segments.length === 2 && segments[1] === "accept" && request.method === "POST") {
        return json(await acceptContactEnrichment(env, id, actor));
      }
      if (segments.length === 2 && segments[1] === "reject" && request.method === "POST") {
        return json(await rejectContactEnrichment(env, id, actor));
      }
      return json({ error: "not found" }, 404);
    }
    if (path === "/dashboard/api/jobs") {
      if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
      return json(await getJobs(env, parseJobsQuery(url.searchParams)));
    }
    if (
      path === "/dashboard/api/jobs/manual-contact" &&
      request.method === "POST"
    ) {
      return json(await markJobContactedManually(request, env, actor));
    }
    if (path === "/dashboard/api/contacts") {
      if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
      return json({ rows: await getContacts(env) });
    }
    if (path === "/dashboard/api/incidents") {
      if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
      return json(await getIncidents(env));
    }
    if (path === "/dashboard/api/outreach") {
      if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
      return json(
        await getOutreach(
          env,
          url.searchParams.get("status"),
          clampLimit(url.searchParams.get("limit")),
          clampOffset(url.searchParams.get("offset")),
        ),
      );
    }
    if (path.startsWith("/dashboard/api/outreach/follow-ups/")) {
      const suffix = path.slice(
        "/dashboard/api/outreach/follow-ups/".length,
      );
      const [idRaw, action] = suffix.split("/");
      const id = Number.parseInt(idRaw ?? "", 10);
      if (!Number.isSafeInteger(id) || id < 1) {
        return json({ error: "invalid follow-up" }, 400);
      }
      if (action === "draft" && request.method === "GET") {
        const view = await getFollowUpDraftView(outreachEnv(env), id);
        return view ? json(view) : json({ error: "follow-up not found" }, 404);
      }
      const body = (await request.json().catch(() => null)) as
        | Record<string, unknown>
        | null;
      if (!body || Array.isArray(body)) {
        return json({ error: "request body must be an object" }, 400);
      }
      if (action === "draft" && request.method === "PUT") {
        const subject = typeof body.subject === "string" ? body.subject : "";
        const text = typeof body.text === "string" ? body.text : "";
        const view = await updateFollowUpDraft(
          outreachEnv(env),
          id,
          subject,
          text,
          actor,
          Date.now(),
        );
        return view ? json(view) : json({ error: "follow-up is no longer editable" }, 409);
      }
      const revision = Number(body.revision);
      if (!Number.isSafeInteger(revision) || revision < 1) {
        return json({ error: "invalid draft revision" }, 400);
      }
      if (action === "approve" && request.method === "POST") {
        const result = await approveAndSendFollowUp(outreachEnv(env), {
          caseId: id,
          expectedRevision: revision,
          actor,
          channel: "dashboard",
          now: Date.now(),
        });
        return json(result, result.ok ? 200 : 409);
      }
      if (action === "reject" && request.method === "POST") {
        const result = await rejectFollowUp(outreachEnv(env), {
          caseId: id,
          expectedRevision: revision,
          actor,
          channel: "dashboard",
          now: Date.now(),
        });
        return json(result, result.ok ? 200 : 409);
      }
      return json({ error: "not found" }, 404);
    }
    if (path === "/dashboard/api/settings") {
      if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
      return json(await getSettings(env));
    }
    if (
      path === "/dashboard/api/settings/locations" &&
      request.method === "PUT"
    ) {
      return json(await replaceTargetLocations(request, env, actor));
    }
    return json({ error: "not found" }, 404);
  } catch (error) {
    if (error instanceof CatalogMutationError) {
      return json({ error: error.message }, error.status);
    }
    if (error instanceof ContactEnrichmentError) {
      return json({ error: error.message }, error.status);
    }
    if (error instanceof CompanyDiscoveryError) {
      return json({ error: error.message }, error.status);
    }
    console.error(
      JSON.stringify({
        event: "dashboard_api_error",
        path,
        method: request.method,
      }),
    );
    return json({ error: "internal error" }, 500);
  }
}
