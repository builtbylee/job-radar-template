import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchJobs,
  parseComeetJobs,
  parseIcimsJobs,
  parseIslandJobs,
  parseJazzHrJobs,
  parseJobviteJobs,
  parseKulaJobs,
  parseMiroJobs,
  parseRadancyJobs,
  parseScreenloopJobs,
  parseSuccessFactorsJobs,
  parseTeamtailorJobs,
} from "../src/fetchers";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("HTML job parsing", () => {
  it("extracts Miro's embedded first-party job data", () => {
    const jobs = parseMiroJobs(
      `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: {
          pageProps: {
            jobs: [
              {
                id: 8537086002,
                title: "Head of Talent Acquisition",
                location: "Amsterdam, NL; London, UK",
              },
            ],
          },
        },
      })}</script>`,
    );
    expect(jobs).toEqual([
      {
        id: "8537086002",
        title: "Head of Talent Acquisition",
        url: "https://miro.com/careers/vacancy/8537086002?gh_jid=8537086002",
        location: "Amsterdam, NL; London, UK",
      },
    ]);
  });

  it("extracts Teamtailor job links", () => {
    const jobs = parseTeamtailorJobs(
      `<a href="/jobs/123-head-of-talent">
        <span title="Head of Talent">Head of Talent</span>
        <div class="mt-1 text-md">
          <span>People</span>
          <span>&middot;</span>
          <span>London, United Kingdom</span>
          <span>&middot;</span>
          <span>Hybrid</span>
        </div>
      </a>`,
      "https://jobs.example.com",
    );
    expect(jobs).toEqual([
      {
        id: "123",
        title: "Head of Talent",
        url: "https://jobs.example.com/jobs/123-head-of-talent",
        location: "People · London, United Kingdom · Hybrid",
      },
    ]);
  });

  it("normalizes iCIMS prefixed titles", () => {
    const jobs = parseIcimsJobs(
      '<a href="/jobs/8014/head-of-talent/job">Title Head of Talent</a>',
      "https://careers.example.com",
    );
    expect(jobs).toEqual([
      {
        id: "8014",
        title: "Head of Talent",
        url: "https://careers.example.com/jobs/8014/head-of-talent/job",
      },
    ]);
  });

  it("extracts JazzHR jobs with locations", () => {
    const jobs = parseJazzHrJobs(
      `<li class="list-group-item">
        <h3><a href="/apply/abc123/Head-Of-Talent">Head of Talent</a></h3>
        <ul><li><i class="fa fa-map-marker"></i>London, UK</li></ul>
      </li>`,
      "https://example.applytojob.com/",
    );
    expect(jobs).toEqual([
      {
        id: "abc123",
        title: "Head of Talent",
        url: "https://example.applytojob.com/apply/abc123/Head-Of-Talent",
        location: "London, UK",
      },
    ]);
  });

  it("extracts Kula jobs with locations", () => {
    const jobs = parseKulaJobs(
      `<p class="chakra-text css-f8zk62">Head of Talent</p>
       <p class="chakra-text css-de2tee">London, UK</p>
       <a class="chakra-link css-11ieybm" href="/example/12345/?jobs=true">Apply</a>`,
      "example",
    );
    expect(jobs).toEqual([
      {
        id: "12345",
        title: "Head of Talent",
        url: "https://careers.kula.ai/example/12345/?jobs=true",
        location: "London, UK",
      },
    ]);
  });

  it("extracts Screenloop jobs with direct role links", () => {
    const props = JSON.stringify({
      jobPosts: [
        {
          id: 8629,
          name: "Head of Talent Acquisition",
          location: {
            name: "UK",
            country: "United Kingdom",
          },
          job: {
            id: 14596,
            name: "Head of Talent Acquisition",
          },
        },
      ],
    }).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const jobs = parseScreenloopJobs(
      `<div data-react-props="${props}"></div>`,
      "https://app.screenloop.com/careers/example",
    );
    expect(jobs).toEqual([
      {
        id: "8629",
        title: "Head of Talent Acquisition",
        url: "https://app.screenloop.com/careers/example/job_posts/8629",
        location: "UK · United Kingdom",
      },
    ]);
  });

  it("extracts embedded Comeet jobs", () => {
    const jobs = parseComeetJobs(
      `<script>
        const POSITIONS_DATA = [{
          "uid":"ROLE.1",
          "name":"Head of Talent Acquisition",
          "url_active_page":"https://www.comeet.com/jobs/example/1/head-of-talent/ROLE.1",
          "location":{"name":"London","country":"GB"},
          "workplace_type":"Hybrid"
        }];
      </script>`,
    );
    expect(jobs).toEqual([
      {
        id: "ROLE.1",
        title: "Head of Talent Acquisition",
        url: "https://www.comeet.com/jobs/example/1/head-of-talent/ROLE.1",
        location: "London · GB · Hybrid",
      },
    ]);
  });

  it("extracts SuccessFactors jobs with locations", () => {
    const jobs = parseSuccessFactorsJobs(
      `<div class="job-tile job-id-1401506700"
          data-url="/job/London-Head-of-Talent/1401506700/">
        <a class="jobTitle-link" href="/job/London-Head-of-Talent/1401506700/">
          Head of Talent
        </a>
        <div id="job-1401506700-desktop-section-location-value">
          London, GB
        </div>
      </div>`,
      "https://apply.careers.example.com",
    );
    expect(jobs).toEqual([
      {
        id: "1401506700",
        title: "Head of Talent",
        url: "https://apply.careers.example.com/job/London-Head-of-Talent/1401506700/",
        location: "London, GB",
      },
    ]);
  });

  it("extracts Radancy jobs with stable IDs, links, locations, and pagination", () => {
    const parsed = parseRadancyJobs(
      `<section id="search-results" data-total-pages="19">
        <a href="/job/london/head-of-talent/27600/97087384528"
           data-job-id="97087384528">
          <h3>Head of Talent &amp; Recruiting &#x2B; People</h3>
          <span class="job-location job-default">
            London, England, United Kingdom
          </span>
        </a>
      </section>`,
      "https://careers.example.com",
    );
    expect(parsed).toEqual({
      totalPages: 19,
      jobs: [
        {
          id: "97087384528",
          title: "Head of Talent & Recruiting + People",
          url: "https://careers.example.com/job/london/head-of-talent/27600/97087384528",
          location: "London, England, United Kingdom",
        },
      ],
    });
  });

  it("fetches every Radancy results page and deduplicates stable job IDs", async () => {
    const firstPage = `<section data-total-pages="2">
      <a href="/job/london/head-of-talent/1/100" data-job-id="100">
        <h3>Head of Talent</h3>
        <span class="job-location">London, United Kingdom</span>
      </a>
    </section>`;
    const secondPage = `<section data-total-pages="2">
      <a href="/job/new-york/director-talent/1/200" data-job-id="200">
        <h3>Director, Talent Acquisition</h3>
        <span class="job-location">New York, New York</span>
      </a>
    </section>`;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(firstPage))
      .mockResolvedValueOnce(new Response(secondPage));
    vi.stubGlobal("fetch", fetchMock);

    const jobs = await fetchJobs({
      name: "Example",
      provider: "radancy",
      identifier: "careers.example.com",
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://careers.example.com/search-jobs?p=1",
      "https://careers.example.com/search-jobs?p=2",
    ]);
    expect(jobs).toEqual([
      {
        id: "100",
        title: "Head of Talent",
        url: "https://careers.example.com/job/london/head-of-talent/1/100",
        location: "London, United Kingdom",
      },
      {
        id: "200",
        title: "Director, Talent Acquisition",
        url: "https://careers.example.com/job/new-york/director-talent/1/200",
        location: "New York, New York",
      },
    ]);
  });

  it("extracts Island jobs with stable position IDs", () => {
    const jobs = parseIslandJobs(
      `<div data-department="People" data-location="London"
          class="job-item w-dyn-item">
        <a href="/positions/position-ab_123">
          <p class="body-1">VP, Talent Acquisition</p>
          <p class="body-2 color-gray">London</p>
        </a>
      </div>`,
      "https://www.island.io",
    );
    expect(jobs).toEqual([
      {
        id: "ab_123",
        title: "VP, Talent Acquisition",
        url: "https://www.island.io/positions/position-ab_123",
        location: "London",
      },
    ]);
  });

  it("extracts Jobvite jobs with locations", () => {
    const jobs = parseJobviteJobs(
      `<a href="/example/job/role123" class="flex-row flex-c-center">
        <div class="jv-job-list-name flex-row">Director of Recruiting</div>
        <div class="jv-job-list-location flex-row">London, England</div>
      </a>`,
      "https://jobs.jobvite.com/example/",
    );
    expect(jobs).toEqual([
      {
        id: "role123",
        title: "Director of Recruiting",
        url: "https://jobs.jobvite.com/example/job/role123",
        location: "London, England",
      },
    ]);
  });

});

describe("structured job locations", () => {
  it("extracts an Ashby location for downstream filtering", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          jobs: [
            {
              id: "role-1",
              title: "Head of Talent Acquisition",
              jobUrl: "https://jobs.example.com/role-1",
              location: "United States",
            },
          ],
        }),
      ),
    );

    await expect(
      fetchJobs({
        name: "Example",
        provider: "ashby",
        identifier: "example",
      }),
    ).resolves.toEqual([
      {
        id: "role-1",
        title: "Head of Talent Acquisition",
        url: "https://jobs.example.com/role-1",
        location: "United States",
      },
    ]);
  });

  it("uses Lever's EU endpoint for regional boards", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json([
        {
          id: "role-2",
          text: "Director of Talent Acquisition",
          hostedUrl: "https://jobs.eu.lever.co/example/role-2",
          categories: { location: "London" },
        },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    await fetchJobs({
      name: "Example",
      provider: "lever",
      identifier: "eu|example",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.eu.lever.co/v0/postings/example?mode=json",
      expect.any(Object),
    );
  });

  it("extracts Gem public-board jobs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          data: {
            oatsExternalJobPostings: {
              jobPostings: [
                {
                  id: "internal-role-3",
                  extId: "role-3",
                  title: "VP, Talent Acquisition",
                  locations: [{ name: "London", isRemote: false }],
                },
              ],
            },
          },
        }),
      ),
    );

    await expect(
      fetchJobs({
        name: "Example",
        provider: "gem",
        identifier: "example",
      }),
    ).resolves.toEqual([
      {
        id: "role-3",
        title: "VP, Talent Acquisition",
        url: "https://jobs.gem.com/example/role-3",
        location: "London",
      },
    ]);
  });

  it("extracts Workable public-board jobs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          total: 1,
          results: [
            {
              id: "internal-role-4",
              shortcode: "ROLE4",
              title: "Head of Talent",
              location: {
                city: "London",
                country: "United Kingdom",
              },
              workplace: "hybrid",
            },
          ],
        }),
      ),
    );

    await expect(
      fetchJobs({
        name: "Example",
        provider: "workable",
        identifier: "example",
      }),
    ).resolves.toEqual([
      {
        id: "ROLE4",
        title: "Head of Talent",
        url: "https://apply.workable.com/example/j/ROLE4/",
        location: "London · United Kingdom · hybrid",
      },
    ]);
  });

  it("supports Cisco's complete Phenom catalog without a brand filter", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        refineSearch: {
          totalHits: 1,
          data: {
            jobs: [
              {
                reqId: "role-5",
                jobSeqNo: "1429999",
                title: "Head of Talent Acquisition",
                location: "London, United Kingdom",
              },
            ],
          },
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchJobs({
        name: "Cisco",
        provider: "phenom",
        identifier: "careers.cisco.com|CISCISGLOBAL|*",
      }),
    ).resolves.toEqual([
      {
        id: "role-5",
        title: "Head of Talent Acquisition",
        url: "https://careers.cisco.com/global/en/job/1429999",
        location: "London, United Kingdom",
      },
    ]);

    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(request.body))).toMatchObject({ keywords: "" });
  });

  it("extracts Snyk jobs from its direct Workday feed", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        total: 1,
        jobPostings: [
          {
            title: "Head of Talent Acquisition",
            externalPath:
              "/job/United-Kingdom---London/Head-of-Talent-Acquisition_JR100001",
            locationsText: "United Kingdom - London",
            bulletFields: ["JR100001"],
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchJobs({
        name: "Snyk",
        provider: "workday",
        identifier: "snyk.wd103.myworkdayjobs.com|snyk|External",
      }),
    ).resolves.toEqual([
      {
        id: "/job/United-Kingdom---London/Head-of-Talent-Acquisition_JR100001",
        title: "Head of Talent Acquisition",
        url: "https://snyk.wd103.myworkdayjobs.com/en-US/External/job/United-Kingdom---London/Head-of-Talent-Acquisition_JR100001",
        location: "United Kingdom - London · JR100001",
      },
    ]);

    expect(fetchMock).toHaveBeenCalledWith(
      "https://snyk.wd103.myworkdayjobs.com/wday/cxs/snyk/External/jobs",
      expect.any(Object),
    );
  });

  it("reports Workday maintenance instead of a JSON parser error", async () => {
    const response = new Response("<!DOCTYPE html>", {
      headers: { "Content-Type": "text/html" },
    });
    Object.defineProperty(response, "url", {
      value: "https://community.workday.com/maintenance-page",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    await expect(
      fetchJobs({
        name: "Lytx",
        provider: "workday",
        identifier: "lytx.wd1.myworkdayjobs.com|lytx|Lytx",
      }),
    ).rejects.toThrow("Workday is undergoing maintenance");
  });
});
