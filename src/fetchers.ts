import type { CompanyDefinition } from "./companies";

export interface Job {
  id: string;
  title: string;
  url: string;
  location?: string;
}

const REQUEST_TIMEOUT_MS = 12_000;
const REQUEST_HEADERS = {
  "User-Agent": "JobRadar/2.0 (+Cloudflare Workers)",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function stringValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return String(value);
  }
  return "";
}

function nestedRecord(
  value: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const nested = value[key];
  return isRecord(nested) ? nested : {};
}

function locationText(...values: unknown[]): string {
  const parts: string[] = [];

  function add(value: unknown): void {
    if (typeof value === "string") {
      const normalized = value.replace(/\s+/g, " ").trim();
      if (normalized) {
        parts.push(normalized);
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(add);
      return;
    }
    if (isRecord(value)) {
      for (const key of ["name", "location", "city", "region", "country"]) {
        add(value[key]);
      }
    }
  }

  values.forEach(add);
  return [...new Set(parts)].join(" · ");
}

function optionalLocation(location: string): { location?: string } {
  return location ? { location } : {};
}

async function checkedFetch(
  input: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  for (const [key, value] of Object.entries(REQUEST_HEADERS)) {
    if (!headers.has(key)) {
      headers.set(key, value);
    }
  }

  const response = await fetch(input, {
    ...init,
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status} from ${new URL(input).hostname}`);
  }
  return response;
}

async function fetchJson(
  input: string,
  init: RequestInit = {},
): Promise<unknown> {
  const response = await checkedFetch(input, init);
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("json")) {
    await response.body?.cancel();
    if (response.url.includes("community.workday.com/maintenance-page")) {
      throw new Error("Workday is undergoing maintenance");
    }
    throw new Error(
      `Expected JSON from ${new URL(input).hostname}, received ${contentType || "unknown content type"}`,
    );
  }
  return response.json();
}

async function fetchGreenhouse(identifier: string): Promise<Job[]> {
  const data = await fetchJson(
    `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(identifier)}/jobs`,
  );
  if (!isRecord(data)) {
    throw new Error("Invalid Greenhouse response");
  }
  return recordArray(data.jobs).map((job) => ({
    id: stringValue(job.id),
    title: stringValue(job.title),
    url: stringValue(job.absolute_url),
    ...optionalLocation(locationText(job.location)),
  }));
}

async function fetchLever(identifier: string): Promise<Job[]> {
  const [regionOrSlug, regionalSlug] = identifier.split("|");
  const region = regionalSlug ? regionOrSlug : "";
  const slug = regionalSlug || regionOrSlug;
  if (!slug) {
    throw new Error("Invalid Lever identifier");
  }
  const host = region === "eu" ? "api.eu.lever.co" : "api.lever.co";
  const data = await fetchJson(
    `https://${host}/v0/postings/${encodeURIComponent(slug)}?mode=json`,
  );
  return recordArray(data).map((job) => {
    const categories = nestedRecord(job, "categories");
    return {
      id: stringValue(job.id),
      title: stringValue(job.text),
      url: stringValue(job.hostedUrl),
      ...optionalLocation(
        locationText(categories.location, job.workplaceType),
      ),
    };
  });
}

export function parseMiroJobs(html: string): Job[] {
  const match = html.match(
    /<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!match?.[1]) {
    throw new Error("Miro page did not contain job data");
  }
  const parsed: unknown = JSON.parse(match[1]);
  if (!isRecord(parsed)) {
    throw new Error("Invalid Miro job data");
  }
  const props = nestedRecord(parsed, "props");
  const pageProps = nestedRecord(props, "pageProps");
  return recordArray(pageProps.jobs).map((job) => {
    const id = stringValue(job.id);
    return {
      id,
      title: stringValue(job.title),
      url: `https://miro.com/careers/vacancy/${encodeURIComponent(id)}?gh_jid=${encodeURIComponent(id)}`,
      ...optionalLocation(locationText(job.location)),
    };
  });
}

async function fetchMiro(identifier: string): Promise<Job[]> {
  const response = await checkedFetch(
    `https://${identifier}/careers/open-positions/`,
  );
  return parseMiroJobs(await response.text());
}

async function fetchGem(identifier: string): Promise<Job[]> {
  const data = await fetchJson("https://jobs.gem.com/api/public/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: `query JobBoardList($boardId: String!) {
        oatsExternalJobPostings(boardId: $boardId) {
          jobPostings {
            id
            extId
            title
            locations {
              name
              city
              isoCountry
              isRemote
            }
          }
        }
      }`,
      variables: { boardId: identifier },
    }),
  });
  if (!isRecord(data)) {
    throw new Error("Invalid Gem response");
  }
  const responseData = nestedRecord(data, "data");
  const postings = nestedRecord(
    responseData,
    "oatsExternalJobPostings",
  );
  return recordArray(postings.jobPostings).map((job) => {
    const externalId = stringValue(job.extId);
    return {
      id: externalId || stringValue(job.id),
      title: stringValue(job.title),
      url: `https://jobs.gem.com/${encodeURIComponent(identifier)}/${encodeURIComponent(externalId)}`,
      ...optionalLocation(locationText(job.locations)),
    };
  });
}

async function fetchAshby(identifier: string): Promise<Job[]> {
  const data = await fetchJson(
    `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(identifier)}`,
  );
  if (!isRecord(data)) {
    throw new Error("Invalid Ashby response");
  }
  return recordArray(data.jobs).map((job) => ({
    id: stringValue(job.id),
    title: stringValue(job.title),
    url: stringValue(job.jobUrl),
    ...optionalLocation(
      locationText(
        job.location,
        job.secondaryLocations,
        job.workplaceType,
        job.isRemote === true ? "Remote" : "",
      ),
    ),
  }));
}

async function fetchSmartRecruiters(identifier: string): Promise<Job[]> {
  const jobs: Job[] = [];
  const limit = 100;
  let offset = 0;

  for (;;) {
    const url = new URL(
      `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(identifier)}/postings`,
    );
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("offset", String(offset));
    const data = await fetchJson(url.toString());
    if (!isRecord(data)) {
      throw new Error("Invalid SmartRecruiters response");
    }
    const postings = recordArray(data.content);

    for (const posting of postings) {
      const id = stringValue(posting.id);
      const title = stringValue(posting.name);
      const titleSlug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      jobs.push({
        id,
        title,
        url: `https://jobs.smartrecruiters.com/${encodeURIComponent(identifier)}/${id}-${titleSlug}`,
        ...optionalLocation(locationText(posting.location)),
      });
    }

    offset += postings.length;
    const total = Number(data.totalFound ?? 0);
    if (postings.length === 0 || offset >= total) {
      return jobs;
    }
  }
}

async function fetchWorkable(identifier: string): Promise<Job[]> {
  const data = await fetchJson(
    `https://apply.workable.com/api/v3/accounts/${encodeURIComponent(identifier)}/jobs`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "",
        location: [],
        department: [],
        worktype: [],
        remote: [],
      }),
    },
  );
  if (!isRecord(data)) {
    throw new Error("Invalid Workable response");
  }
  return recordArray(data.results).map((job) => {
    const shortcode = stringValue(job.shortcode);
    return {
      id: shortcode || stringValue(job.id),
      title: stringValue(job.title),
      url: `https://apply.workable.com/${encodeURIComponent(identifier)}/j/${encodeURIComponent(shortcode)}/`,
      ...optionalLocation(
        locationText(
          job.location,
          job.locations,
          job.workplace,
          job.remote === true ? "Remote" : "",
        ),
      ),
    };
  });
}

async function fetchWorkday(identifier: string): Promise<Job[]> {
  const [host, tenant, site] = identifier.split("|");
  if (!host || !tenant || !site) {
    throw new Error("Invalid Workday identifier");
  }

  const jobs: Job[] = [];
  const limit = 20;
  let offset = 0;
  const apiUrl = `https://${host}/wday/cxs/${tenant}/${site}/jobs`;

  for (;;) {
    const data = await fetchJson(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        appliedFacets: {},
        limit,
        offset,
        searchText: "",
      }),
    });
    if (!isRecord(data)) {
      throw new Error("Invalid Workday response");
    }
    const postings = recordArray(data.jobPostings);

    for (const posting of postings) {
      const externalPath = stringValue(posting.externalPath);
      const bulletFields = Array.isArray(posting.bulletFields)
        ? posting.bulletFields
        : [];
      jobs.push({
        id: externalPath || stringValue(bulletFields[0]),
        title: stringValue(posting.title),
        url: `https://${host}/en-US/${site}${externalPath}`,
        ...optionalLocation(
          locationText(posting.locationsText, bulletFields),
        ),
      });
    }

    offset += postings.length;
    const total = Number(data.total ?? 0);
    if (postings.length === 0 || offset >= total) {
      return jobs;
    }
  }
}

async function fetchSnyk(): Promise<Job[]> {
  const data = await fetchJson("https://snyk.io/api/next/jobs/");
  if (!isRecord(data)) {
    throw new Error("Invalid Snyk response");
  }
  return recordArray(data.data).map((job) => ({
    id:
      stringValue(job.jobRequisitionId) ||
      stringValue(job.jobPostingID),
    title: stringValue(job.title),
    url: stringValue(job.url),
    ...optionalLocation(locationText(job.location, job.locations)),
  }));
}

async function fetchRecruitee(identifier: string): Promise<Job[]> {
  const data = await fetchJson(
    `https://${identifier}.recruitee.com/api/offers/`,
  );
  if (!isRecord(data)) {
    throw new Error("Invalid Recruitee response");
  }
  return recordArray(data.offers).map((job) => ({
    id: stringValue(job.id),
    title: stringValue(job.title),
    url: stringValue(job.careers_url),
    ...optionalLocation(
      locationText(
        job.location,
        job.city,
        job.country,
        job.remote === true ? "Remote" : "",
      ),
    ),
  }));
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&middot;/g, "·")
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&#(\d+);/g, (_match, code: string) =>
      String.fromCodePoint(Number(code)),
    );
}

function stripTags(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function parseScreenloopJobs(
  html: string,
  baseUrl: string,
): Job[] {
  const match = html.match(/data-react-props=["']([^"']+)["']/i);
  if (!match?.[1]) {
    throw new Error("Screenloop page did not contain job data");
  }
  const parsed: unknown = JSON.parse(decodeHtml(match[1]));
  if (!isRecord(parsed)) {
    throw new Error("Invalid Screenloop job data");
  }
  return recordArray(parsed.jobPosts).map((posting) => {
    const id = stringValue(posting.id);
    const job = nestedRecord(posting, "job");
    return {
      id,
      title: stringValue(posting.name) || stringValue(job.name),
      url: `${baseUrl}/job_posts/${encodeURIComponent(id)}`,
      ...optionalLocation(locationText(posting.location)),
    };
  });
}

async function fetchScreenloop(identifier: string): Promise<Job[]> {
  const baseUrl = `https://app.screenloop.com/careers/${encodeURIComponent(identifier)}`;
  const response = await checkedFetch(`${baseUrl}/`);
  return parseScreenloopJobs(await response.text(), baseUrl);
}

export function parseComeetJobs(html: string): Job[] {
  const match = html.match(/POSITIONS_DATA\s*=\s*(\[[\s\S]*?\]);/);
  if (!match?.[1]) {
    throw new Error("Comeet page did not contain position data");
  }
  const parsed: unknown = JSON.parse(match[1]);
  return recordArray(parsed).map((job) => ({
    id: stringValue(job.uid),
    title: stringValue(job.name),
    url:
      stringValue(job.url_active_page) ||
      stringValue(job.url_comeet_hosted_page) ||
      stringValue(job.url_recruit_hosted_page),
    ...optionalLocation(
      locationText(job.location, job.workplace_type),
    ),
  }));
}

async function fetchComeet(identifier: string): Promise<Job[]> {
  const [slug, companyUid] = identifier.split("|");
  if (!slug || !companyUid) {
    throw new Error("Invalid Comeet identifier");
  }
  const url = `https://www.comeet.com/jobs/${encodeURIComponent(slug)}/${encodeURIComponent(companyUid)}`;
  const response = await checkedFetch(url);
  return parseComeetJobs(await response.text());
}

export function parseSuccessFactorsJobs(
  html: string,
  baseUrl: string,
): Job[] {
  const jobs = new Map<string, Job>();
  const pattern =
    /data-url=["']([^"']*\/(\d+)\/)["'][\s\S]*?<a\b[^>]*class=["'][^"']*jobTitle-link[^"']*["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?<div\b[^>]*id=["']job-\2-desktop-section-location-value["'][^>]*>([\s\S]*?)<\/div>/gi;

  for (const match of html.matchAll(pattern)) {
    const href = match[1];
    const id = match[2];
    const title = stripTags(match[3] ?? "");
    const location = stripTags(match[4] ?? "");
    if (href && id && title) {
      jobs.set(id, {
        id,
        title,
        url: new URL(decodeHtml(href), baseUrl).toString(),
        ...optionalLocation(location),
      });
    }
  }
  return [...jobs.values()];
}

async function fetchSuccessFactors(identifier: string): Promise<Job[]> {
  const baseUrl = `https://${identifier}`;
  const jobs = new Map<string, Job>();
  const pageSize = 25;
  let total = pageSize;

  for (let startRow = 0; startRow < total && startRow < 500; startRow += pageSize) {
    const url = new URL("/search/", baseUrl);
    url.searchParams.set("q", "");
    url.searchParams.set("sortColumn", "referencedate");
    url.searchParams.set("sortDirection", "desc");
    url.searchParams.set("startrow", String(startRow));
    const response = await checkedFetch(url.toString());
    const html = await response.text();
    const pageJobs = parseSuccessFactorsJobs(html, baseUrl);
    for (const job of pageJobs) {
      jobs.set(job.id, job);
    }
    const totalMatch = html.match(/of\s+([\d,]+)\s+Jobs/i);
    total = totalMatch?.[1]
      ? Number(totalMatch[1].replace(/,/g, ""))
      : pageJobs.length < pageSize
        ? startRow + pageJobs.length
        : startRow + pageSize * 2;
    if (pageJobs.length === 0) {
      break;
    }
  }
  return [...jobs.values()];
}

export function parseRadancyJobs(
  html: string,
  baseUrl: string,
): { jobs: Job[]; totalPages: number } {
  const jobs = new Map<string, Job>();
  const anchorPattern =
    /<a\b([^>]*\bdata-job-id=["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi;

  for (const match of html.matchAll(anchorPattern)) {
    const attributes = match[1] ?? "";
    const id = match[2] ?? "";
    const body = match[3] ?? "";
    const href = attributes.match(/\bhref=["']([^"']+)["']/i)?.[1];
    const title = body.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1];
    const location = body.match(
      /<span\b[^>]*class=["'][^"']*\bjob-location\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i,
    )?.[1];
    if (!href || !id || !title) {
      continue;
    }
    const normalizedLocation = location ? stripTags(location) : "";
    jobs.set(id, {
      id,
      title: stripTags(title),
      url: new URL(decodeHtml(href), baseUrl).toString(),
      ...optionalLocation(normalizedLocation),
    });
  }

  const totalPagesMatch = html.match(/\bdata-total-pages=["'](\d+)["']/i);
  return {
    jobs: [...jobs.values()],
    totalPages: Math.max(1, Number(totalPagesMatch?.[1] ?? 1)),
  };
}

async function fetchRadancy(identifier: string): Promise<Job[]> {
  const baseUrl = `https://${identifier}`;
  const jobs = new Map<string, Job>();
  let totalPages = 1;

  for (let page = 1; page <= totalPages && page <= 100; page += 1) {
    const url = new URL("/search-jobs", baseUrl);
    url.searchParams.set("p", String(page));
    const response = await checkedFetch(url.toString());
    const parsed = parseRadancyJobs(await response.text(), baseUrl);
    for (const job of parsed.jobs) {
      jobs.set(job.id, job);
    }
    totalPages = parsed.totalPages;
  }
  return [...jobs.values()];
}

async function fetchOracle(identifier: string): Promise<Job[]> {
  const [vanityHost, apiHost, siteNumber] = identifier.split("|");
  if (!vanityHost || !apiHost || !siteNumber) {
    throw new Error("Invalid Oracle Recruiting identifier");
  }
  const jobs: Job[] = [];
  const limit = 100;
  let offset = 0;
  let total = limit;

  while (offset < total && offset < 5_000) {
    const url = new URL(
      `https://${apiHost}/hcmRestApi/resources/latest/recruitingCEJobRequisitions`,
    );
    url.searchParams.set("onlyData", "true");
    url.searchParams.set("expand", "requisitionList");
    url.searchParams.set(
      "finder",
      `findReqs;siteNumber=${siteNumber},limit=${limit},offset=${offset}`,
    );
    const data = await fetchJson(url.toString(), {
      headers: {
        Accept: "application/json",
        "REST-Framework-Version": "4",
      },
    });
    if (!isRecord(data)) {
      throw new Error("Invalid Oracle Recruiting response");
    }
    const search = recordArray(data.items)[0];
    if (!search) {
      return jobs;
    }
    const requisitionList = nestedRecord(search, "requisitionList");
    const postings = recordArray(requisitionList.items);
    total = Number(search.TotalJobsCount ?? offset + postings.length);
    for (const job of postings) {
      const id = stringValue(job.Id);
      jobs.push({
        id,
        title: stringValue(job.Title),
        url: `https://${vanityHost}/en/sites/${encodeURIComponent(siteNumber)}/job/${encodeURIComponent(id)}`,
        ...optionalLocation(
          locationText(
            job.PrimaryLocation,
            job.PrimaryLocationCountry,
            job.WorkplaceType,
          ),
        ),
      });
    }
    if (postings.length === 0) {
      break;
    }
    offset += postings.length;
  }
  return jobs;
}

async function fetchPhenom(identifier: string): Promise<Job[]> {
  const [host, refNum, brand] = identifier.split("|");
  if (!host || !refNum || !brand) {
    throw new Error("Invalid Phenom identifier");
  }
  const includeAllBrands = brand === "*";
  const jobs = new Map<string, Job>();
  const size = 100;
  let offset = 0;
  let total = size;

  while (offset < total && offset < 5_000) {
    const data = await fetchJson(`https://${host}/widgets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lang: "en_global",
        deviceType: "desktop",
        country: "global",
        pageName: "search-results",
        size,
        from: offset,
        jobs: true,
        counts: true,
        all_fields: ["category", "country", "city", "type"],
        clearAll: false,
        jdsource: "facets",
        isSliderEnable: false,
        pageId: "page4",
        siteType: "external",
        keywords: includeAllBrands ? "" : brand,
        global: true,
        selected_fields: {},
        sort: { order: "desc", field: "postedDate" },
        locationData: {},
        refNum,
        ddoKey: "refineSearch",
      }),
    });
    if (!isRecord(data)) {
      throw new Error("Invalid Phenom response");
    }
    const search = nestedRecord(data, "refineSearch");
    const searchData = nestedRecord(search, "data");
    const postings = recordArray(searchData.jobs);
    total = Number(search.totalHits ?? offset + postings.length);
    for (const job of postings) {
      const searchable = locationText(
        job.title,
        job.descriptionTeaser,
        job.department,
        job.category,
        job.multi_category,
      );
      if (
        !includeAllBrands &&
        !searchable.toLowerCase().includes(brand.toLowerCase())
      ) {
        continue;
      }
      const id =
        stringValue(job.reqId) ||
        stringValue(job.jobId) ||
        stringValue(job.jobSeqNo);
      const jobSeqNo = stringValue(job.jobSeqNo);
      jobs.set(id, {
        id,
        title: stringValue(job.title),
        url: `https://${host}/global/en/job/${encodeURIComponent(jobSeqNo || id)}`,
        ...optionalLocation(
          locationText(
            job.location,
            job.multi_location,
            job.RemoteType,
          ),
        ),
      });
    }
    if (postings.length === 0) {
      break;
    }
    offset += postings.length;
  }
  return [...jobs.values()];
}

export function parseIslandJobs(html: string, baseUrl: string): Job[] {
  const jobs: Job[] = [];
  const pattern =
    /<div\b[^>]*data-location=["']([^"']*)["'][^>]*class=["'][^"']*job-item[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']*\/positions\/position-([^"']+))["'][^>]*>[\s\S]*?<p\b[^>]*class=["'][^"']*body-1[^"']*["'][^>]*>([\s\S]*?)<\/p>/gi;

  for (const match of html.matchAll(pattern)) {
    const location = decodeHtml(match[1] ?? "").trim();
    const href = match[2];
    const id = match[3];
    const title = stripTags(match[4] ?? "");
    if (href && id && title) {
      jobs.push({
        id,
        title,
        url: new URL(decodeHtml(href), baseUrl).toString(),
        ...optionalLocation(location),
      });
    }
  }
  return jobs;
}

async function fetchIsland(identifier: string): Promise<Job[]> {
  const baseUrl = `https://${identifier}`;
  const response = await checkedFetch(`${baseUrl}/careers`);
  return parseIslandJobs(await response.text(), baseUrl);
}

export function parseJobviteJobs(html: string, baseUrl: string): Job[] {
  const jobs: Job[] = [];
  const pattern =
    /<a\b[^>]*href=["']([^"']*\/job\/([^"']+))["'][^>]*class=["'][^"']*flex-row[^"']*["'][^>]*>[\s\S]*?<div\b[^>]*class=["'][^"']*jv-job-list-name[^"']*["'][^>]*>([\s\S]*?)<\/div>[\s\S]*?<div\b[^>]*class=["'][^"']*jv-job-list-location[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;

  for (const match of html.matchAll(pattern)) {
    const href = match[1];
    const id = match[2];
    const title = stripTags(match[3] ?? "");
    const location = stripTags(match[4] ?? "");
    if (href && id && title) {
      jobs.push({
        id,
        title,
        url: new URL(decodeHtml(href), baseUrl).toString(),
        ...optionalLocation(location),
      });
    }
  }
  return jobs;
}

async function fetchJobvite(identifier: string): Promise<Job[]> {
  const baseUrl = `https://jobs.jobvite.com/${encodeURIComponent(identifier)}/`;
  const url = `${baseUrl}?fr=false&nl=1`;
  const response = await checkedFetch(url);
  return parseJobviteJobs(await response.text(), baseUrl);
}

// These read-only search credentials are published in Rippling's browser
// bundle. They cannot access Job Radar or Rippling account data.
const RIPPLING_ALGOLIA_APPLICATION_ID = "6FNAX3TBEF";
const RIPPLING_ALGOLIA_PUBLIC_SEARCH_KEY =
  "416caa4690f002ff6fe4a2097623640b";

async function fetchRipplingCareers(identifier: string): Promise<Job[]> {
  const jobs = new Map<string, Job>();
  const pageSize = 100;
  let page = 0;
  let total = pageSize;

  while (page * pageSize < total && page < 20) {
    const data = await fetchJson(
      `https://${RIPPLING_ALGOLIA_APPLICATION_ID}-dsn.algolia.net/1/indexes/${encodeURIComponent(identifier)}/query`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Algolia-Application-Id": RIPPLING_ALGOLIA_APPLICATION_ID,
          "X-Algolia-API-Key": RIPPLING_ALGOLIA_PUBLIC_SEARCH_KEY,
        },
        body: JSON.stringify({
          query: "",
          hitsPerPage: pageSize,
          page,
        }),
      },
    );
    if (!isRecord(data)) {
      throw new Error("Invalid Rippling careers response");
    }
    const postings = recordArray(data.hits);
    total = Number(data.nbHits ?? page * pageSize + postings.length);
    for (const job of postings) {
      const url = stringValue(job.url);
      const pathId = url.match(/\/jobs\/([^/?#]+)/)?.[1];
      const objectId = stringValue(job.objectID);
      const id = pathId || objectId.split("__")[0] || objectId;
      if (!id) {
        continue;
      }
      const existing = jobs.get(id);
      const location = locationText(job.locationNames, job.locations);
      jobs.set(id, {
        id,
        title: stringValue(job.name),
        url,
        ...optionalLocation(
          locationText(existing?.location, location),
        ),
      });
    }
    if (postings.length === 0) {
      break;
    }
    page += 1;
  }
  return [...jobs.values()];
}

export function parseTeamtailorJobs(
  html: string,
  baseUrl: string,
): Job[] {
  const jobs = new Map<string, Job>();
  const anchorPattern =
    /<a\b[^>]*href=["']([^"']*\/jobs\/(\d+)-[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;

  for (const match of html.matchAll(anchorPattern)) {
    const href = match[1];
    const id = match[2];
    const content = match[3];
    if (!href || !id || !content) {
      continue;
    }
    const titleAttribute = content.match(/\btitle=["']([^"']+)["']/i)?.[1];
    const title = titleAttribute
      ? decodeHtml(titleAttribute).trim()
      : stripTags(content);
    const metadata = content.match(
      /<div\b[^>]*class=["'][^"']*\bmt-1\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
    )?.[1];
    if (title) {
      jobs.set(id, {
        id,
        title,
        url: new URL(decodeHtml(href), baseUrl).toString(),
        ...optionalLocation(metadata ? stripTags(metadata) : ""),
      });
    }
  }
  return [...jobs.values()];
}

async function fetchTeamtailor(identifier: string): Promise<Job[]> {
  const baseUrl = `https://${identifier}`;
  const jobs = new Map<string, Job>();

  for (let page = 1; page <= 10; page += 1) {
    const path = page === 1 ? "/jobs" : `/jobs/show_more?page=${page}`;
    const response = await checkedFetch(`${baseUrl}${path}`);
    const pageJobs = parseTeamtailorJobs(await response.text(), baseUrl);
    for (const job of pageJobs) {
      jobs.set(job.id, job);
    }
    if (pageJobs.length === 0) {
      break;
    }
  }
  return [...jobs.values()];
}

export function parseIcimsJobs(html: string, baseUrl: string): Job[] {
  const jobs = new Map<string, Job>();
  const anchorPattern =
    /<a\b[^>]*href=["']([^"']*\/jobs\/(\d+)\/[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;

  for (const match of html.matchAll(anchorPattern)) {
    const href = match[1];
    const id = match[2];
    const content = match[3];
    if (!href || !id || !content) {
      continue;
    }
    const title = stripTags(content).replace(/^Title\s+/i, "");
    if (title) {
      jobs.set(id, {
        id,
        title,
        url: new URL(decodeHtml(href), baseUrl).toString(),
      });
    }
  }
  return [...jobs.values()];
}

async function fetchIcims(identifier: string): Promise<Job[]> {
  const jobs = new Map<string, Job>();

  for (const host of identifier.split(",")) {
    const url = `https://${host}/jobs/search?ss=1&in_iframe=1`;
    const response = await checkedFetch(url);
    for (const job of parseIcimsJobs(await response.text(), url)) {
      jobs.set(`${host}:${job.id}`, {
        ...job,
        id: `${host}:${job.id}`,
      });
    }
  }
  return [...jobs.values()];
}

export function parseJazzHrJobs(html: string, baseUrl: string): Job[] {
  const jobs: Job[] = [];
  const pattern =
    /<li class=["']list-group-item["'][^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']*\/apply\/([^\/"']+)\/[^"']*)["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?<i class=["']fa fa-map-marker["']><\/i>([\s\S]*?)<\/li>/gi;

  for (const match of html.matchAll(pattern)) {
    const href = match[1];
    const id = match[2];
    const title = stripTags(match[3] ?? "");
    const location = stripTags(match[4] ?? "");
    if (href && id && title) {
      jobs.push({
        id,
        title,
        url: new URL(decodeHtml(href), baseUrl).toString(),
        ...optionalLocation(location),
      });
    }
  }
  return jobs;
}

async function fetchJazzHr(identifier: string): Promise<Job[]> {
  const baseUrl = `https://${identifier}.applytojob.com/`;
  const response = await checkedFetch(baseUrl);
  return parseJazzHrJobs(await response.text(), baseUrl);
}

export function parseKulaJobs(
  html: string,
  identifier: string,
): Job[] {
  const jobs: Job[] = [];
  const pattern =
    /<p class="chakra-text css-f8zk62">([\s\S]*?)<\/p>[\s\S]*?<p class="chakra-text css-de2tee">([\s\S]*?)<\/p>[\s\S]*?<a class="chakra-link[^>]*href="([^"]*\/(\d+)\/\?jobs=true)"/g;

  for (const match of html.matchAll(pattern)) {
    const title = stripTags(match[1] ?? "");
    const location = stripTags(match[2] ?? "");
    const href = match[3];
    const id = match[4];
    if (href && id && title) {
      jobs.push({
        id,
        title,
        url: new URL(
          decodeHtml(href),
          `https://careers.kula.ai/${identifier}`,
        ).toString(),
        ...optionalLocation(location),
      });
    }
  }
  return jobs;
}

async function fetchKula(identifier: string): Promise<Job[]> {
  const url = `https://careers.kula.ai/${encodeURIComponent(identifier)}?jobs=true`;
  const response = await checkedFetch(url);
  return parseKulaJobs(await response.text(), identifier);
}

function findRipplingData(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) {
    return null;
  }
  const props = nestedRecord(value, "props");
  const pageProps = nestedRecord(props, "pageProps");
  const dehydratedState = nestedRecord(pageProps, "dehydratedState");
  const queries = recordArray(dehydratedState.queries);

  for (const query of queries) {
    if (!stringValue(query.queryHash).includes("job-posts")) {
      continue;
    }
    const state = nestedRecord(query, "state");
    const data = state.data;
    if (isRecord(data)) {
      return data;
    }
  }
  return null;
}

export function parseRipplingPage(html: string): {
  jobs: Job[];
  totalPages: number;
} {
  const match = html.match(
    /<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s,
  );
  if (!match?.[1]) {
    throw new Error("Rippling page did not contain job data");
  }
  const parsed: unknown = JSON.parse(decodeHtml(match[1]));
  const data = findRipplingData(parsed);
  if (!data) {
    throw new Error("Rippling job data was missing");
  }
  return {
    jobs: recordArray(data.items).map((job) => ({
      id: stringValue(job.id),
      title: stringValue(job.name),
      url: stringValue(job.url),
      ...optionalLocation(
        locationText(
          job.location,
          job.locations,
          job.locationNames,
          job.workplaceType,
        ),
      ),
    })),
    totalPages: Math.max(1, Number(data.totalPages ?? 1)),
  };
}

async function fetchRippling(identifier: string): Promise<Job[]> {
  const jobs: Job[] = [];
  const baseUrl = `https://ats.rippling.com/${identifier}/jobs`;
  let totalPages = 1;

  for (let page = 0; page < totalPages; page += 1) {
    const url = new URL(baseUrl);
    url.searchParams.set("page", String(page));
    const response = await checkedFetch(url.toString());
    const parsed = parseRipplingPage(await response.text());
    jobs.push(...parsed.jobs);
    totalPages = parsed.totalPages;
  }
  return jobs;
}

export async function fetchJobs(
  company: CompanyDefinition,
): Promise<Job[]> {
  switch (company.provider) {
    case "ashby":
      return fetchAshby(company.identifier);
    case "comeet":
      return fetchComeet(company.identifier);
    case "gem":
      return fetchGem(company.identifier);
    case "greenhouse":
      return fetchGreenhouse(company.identifier);
    case "icims":
      return fetchIcims(company.identifier);
    case "island":
      return fetchIsland(company.identifier);
    case "jazzhr":
      return fetchJazzHr(company.identifier);
    case "jobvite":
      return fetchJobvite(company.identifier);
    case "kula":
      return fetchKula(company.identifier);
    case "lever":
      return fetchLever(company.identifier);
    case "miro":
      return fetchMiro(company.identifier);
    case "oracle":
      return fetchOracle(company.identifier);
    case "phenom":
      return fetchPhenom(company.identifier);
    case "radancy":
      return fetchRadancy(company.identifier);
    case "recruitee":
      return fetchRecruitee(company.identifier);
    case "rippling":
      return fetchRippling(company.identifier);
    case "rippling_careers":
      return fetchRipplingCareers(company.identifier);
    case "screenloop":
      return fetchScreenloop(company.identifier);
    case "smartrecruiters":
      return fetchSmartRecruiters(company.identifier);
    case "snyk":
      return fetchSnyk();
    case "successfactors":
      return fetchSuccessFactors(company.identifier);
    case "teamtailor":
      return fetchTeamtailor(company.identifier);
    case "workable":
      return fetchWorkable(company.identifier);
    case "workday":
      return fetchWorkday(company.identifier);
  }
}
