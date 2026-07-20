import { RESEARCHED_CONTACTS } from "./researched-contact-catalog";

export const PROVIDERS = [
  "ashby",
  "comeet",
  "gem",
  "greenhouse",
  "icims",
  "island",
  "jazzhr",
  "jobvite",
  "kula",
  "lever",
  "miro",
  "oracle",
  "phenom",
  "radancy",
  "recruitee",
  "rippling",
  "rippling_careers",
  "screenloop",
  "smartrecruiters",
  "snyk",
  "successfactors",
  "teamtailor",
  "workable",
  "workday",
] as const;

export type Provider = (typeof PROVIDERS)[number];

export interface CompanyDefinition {
  name: string;
  displayName?: string;
  provider: Provider;
  identifier: string;
  contactName?: string;
  contactTitle?: string;
  contactEmail?: string;
  contactEmailStatus?: ContactEmailStatus;
}

export type ContactEmailStatus = "unverified" | "valid" | "user_verified";

export interface WatchlistDefinition {
  name: string;
  url: string;
  contactName?: string;
  contactTitle?: string;
  contactEmail?: string;
  contactEmailStatus?: ContactEmailStatus;
}

function applyResearchedContact<
  T extends CompanyDefinition | WatchlistDefinition,
>(company: T): T {
  const contact = RESEARCHED_CONTACTS[company.name];
  const enriched =
    company.contactName || !contact ? company : { ...company, ...contact };
  const verifiedEmail = VERIFIED_CONTACT_EMAILS[company.name];
  if (
    verifiedEmail &&
    enriched.contactEmailStatus !== "user_verified"
  ) {
    return {
      ...enriched,
      contactEmail: verifiedEmail,
    };
  }
  if (
    SMTP_VERIFIED_CONTACTS.has(company.name) &&
    enriched.contactEmail &&
    enriched.contactEmailStatus !== "user_verified"
  ) {
    return { ...enriched, contactEmailStatus: "valid" };
  }
  return enriched;
}

const SMTP_VERIFIED_CONTACTS = new Set<string>();

const VERIFIED_CONTACT_EMAILS: Readonly<Record<string, string>> = {};

export const CATALOG_VERSION = "starter-2026-07-20.1";
export const WATCHLIST_VERSION = "2026-07-19.5";

const BASE_WATCHLIST_COMPANIES: readonly WatchlistDefinition[] = [
  {
    name: "Alkira (part of Lumen)",
    url: "https://careers.lumen.com/careers?sort_by=hot&start=0",
  },
  {
    name: "Arista Networks",
    url: "https://www.arista.com/en/careers",
  },
  {
    name: "Atlassian",
    url: "https://www.atlassian.com/company/careers/all-jobs",
  },
  {
    name: "BMC Software",
    url: "https://jobs.bmc.com/Careers/SearchJobs",
  },
  {
    name: "Check Point",
    url: "https://www.checkpoint.com/careers/",
  },
  {
    name: "CXMT",
    url: "https://www.cxmt.com/en/",
  },
  { name: "CybaVerse", url: "https://www.cybaverse.co.uk/" },
  { name: "Exaforce", url: "https://www.exaforce.com/careers" },
  {
    name: "GMI Cloud",
    url: "https://www.gmicloud.ai/en",
  },
  {
    name: "Hailo",
    url: "https://hailo.ai/company-overview/careers/",
  },
  { name: "Insilico Medicine", url: "https://insilico.com/careers" },
  {
    name: "Ivanti",
    url: "https://www.ivanti.com/en-gb/company/careers/job",
  },
  { name: "Klarna", url: "https://www.klarna.com/careers/" },
  {
    name: "Lakeside Software",
    url: "https://www.lakesidesoftware.com/careers/",
  },
  { name: "Luminance", url: "https://www.luminance.com/careers/" },
  {
    name: "Microsoft",
    url: "https://apply.careers.microsoft.com/careers",
  },
  {
    name: "Nile",
    url: "https://www.nilesecure.com/company/careers",
  },
  {
    name: "OpenText",
    url: "https://careers.opentext.com/",
  },
  { name: "RevEng.AI", url: "https://reveng.ai/" },
  {
    name: "Samsung Electronics",
    url: "https://semiconductor.samsung.com/about-us/careers/jobs/",
  },
  {
    name: "SK hynix",
    url: "https://www.skhynix.com/careers/UI-FR-CR03/",
  },
  {
    name: "YMTC",
    url: "https://www.ymtc.com/en/joinus.html",
  },
  {
    name: "Zoom",
    url: "https://careers.zoom.us/jobs/search",
  },
] as const;

export const WATCHLIST_COMPANIES: readonly WatchlistDefinition[] =
  BASE_WATCHLIST_COMPANIES.map(applyResearchedContact);

export const PENDING_COMPANIES = [] as const;

export const REMOVED_COMPANIES = [
  "Celestial AI",
  "Meta AI",
  "Replicate",
] as const;

const BASE_COMPANIES: readonly CompanyDefinition[] = [
  {
    name: "AI21 Labs",
    provider: "comeet",
    identifier: "ai21|E6.001",
  },
  {
    name: "Akamai",
    provider: "oracle",
    identifier:
      "jobs.akamai.com|fa-extu-saasfaprod1.fa.ocs.oraclecloud.com|CX_1",
  },
  {
    name: "Cisco",
    provider: "phenom",
    identifier: "careers.cisco.com|CISCISGLOBAL|*",
  },
  {
    name: "Cisco ThousandEyes",
    provider: "phenom",
    identifier: "careers.cisco.com|CISCISGLOBAL|ThousandEyes",
  },
  {
    name: "Dynatrace",
    provider: "successfactors",
    identifier: "apply.careers.dynatrace.com",
  },
  {
    name: "Framework",
    provider: "rippling",
    identifier: "framework",
  },
  {
    name: "Island",
    provider: "island",
    identifier: "www.island.io",
  },
  { name: "Luma AI", provider: "gem", identifier: "lumalabs-ai" },
  { name: "Lever", provider: "lever", identifier: "employ" },
  {
    name: "Oxford Quantum Circuits",
    provider: "workable",
    identifier: "oxford-quantum-circuits-8",
  },
  {
    name: "Rippling",
    provider: "rippling_careers",
    identifier: "careers_en-US_production",
  },
  {
    name: "Schrodinger",
    provider: "greenhouse",
    identifier: "schrdinger",
  },
  {
    name: "SiMa.ai",
    provider: "jobvite",
    identifier: "simaai",
  },
  {
    name: "Splunk",
    provider: "phenom",
    identifier: "careers.cisco.com|CISCISGLOBAL|Splunk",
  },
  {
    name: "Aikido Security",
    provider: "recruitee",
    identifier: "aikidosecurity",
  },
  {
    name: "Asana",
    provider: "greenhouse",
    identifier: "asana",
  },
  { name: "Ashby", provider: "ashby", identifier: "ashby" },
  {
    name: "Autodesk",
    provider: "workday",
    identifier: "autodesk.wd1.myworkdayjobs.com|autodesk|Ext",
  },
  {
    name: "Brex",
    provider: "greenhouse",
    identifier: "brex",
  },
  { name: "Cerebras", provider: "ashby", identifier: "cerebras" },
  { name: "Chainguard", provider: "greenhouse", identifier: "chainguard" },
  {
    name: "Cohere",
    provider: "ashby",
    identifier: "cohere",
  },
  {
    name: "CoreWeave",
    provider: "greenhouse",
    identifier: "coreweave",
  },
  {
    name: "CrowdStrike",
    provider: "workday",
    identifier:
      "crowdstrike.wd5.myworkdayjobs.com|crowdstrike|crowdstrikecareers",
  },
  {
    name: "Crusoe",
    provider: "ashby",
    identifier: "crusoe",
  },
  {
    name: "CuspAI",
    provider: "ashby",
    identifier: "cuspai",
  },
  {
    name: "D-Wave",
    provider: "rippling",
    identifier: "d-wave-quantum",
  },
  {
    name: "Databricks",
    provider: "greenhouse",
    identifier: "databricks",
  },
  {
    name: "Datadog",
    provider: "greenhouse",
    identifier: "datadog",
  },
  { name: "Dataiku", provider: "greenhouse", identifier: "dataiku" },
  { name: "Decagon", provider: "ashby", identifier: "decagon" },
  {
    name: "Docker",
    provider: "ashby",
    identifier: "docker",
  },
  { name: "ElevenLabs", provider: "ashby", identifier: "elevenlabs" },
  { name: "Etched", provider: "ashby", identifier: "etched" },
  {
    name: "Fireworks.ai",
    provider: "ashby",
    identifier: "fireworksai",
  },
  { name: "Fractile", provider: "greenhouse", identifier: "fractile" },
  {
    name: "Geotab",
    provider: "greenhouse",
    identifier: "geotab",
  },
  {
    name: "GitLab",
    provider: "greenhouse",
    identifier: "gitlab",
  },
  {
    name: "Grafana Labs",
    provider: "greenhouse",
    identifier: "grafanalabs",
  },
  { name: "Harvey", provider: "ashby", identifier: "harvey" },
  {
    name: "HubSpot",
    provider: "greenhouse",
    identifier: "hubspotjobs",
  },
  { name: "Immersive Labs", provider: "ashby", identifier: "immersivelabs" },
  {
    name: "IonQ",
    provider: "greenhouse",
    identifier: "ionq",
  },
  {
    name: "Isomorphic Labs",
    provider: "greenhouse",
    identifier: "isomorphiclabs",
  },
  { name: "Lambda", provider: "ashby", identifier: "lambda" },
  { name: "LangChain", provider: "ashby", identifier: "langchain" },
  {
    name: "Linear",
    provider: "ashby",
    identifier: "linear",
  },
  { name: "LTV.ai", provider: "ashby", identifier: "ltv" },
  {
    name: "Lytx",
    provider: "workday",
    identifier: "lytx.wd1.myworkdayjobs.com|lytx|Lytx",
  },
  { name: "Mercury", provider: "greenhouse", identifier: "mercury" },
  {
    name: "Mistral",
    provider: "ashby",
    identifier: "mistral.ai",
  },
  {
    name: "MongoDB",
    provider: "greenhouse",
    identifier: "mongodb",
  },
  {
    name: "Motive",
    provider: "greenhouse",
    identifier: "gomotive",
  },
  {
    name: "Monzo",
    provider: "greenhouse",
    identifier: "monzo",
  },
  { name: "n8n", provider: "ashby", identifier: "n8n" },
  { name: "Nebius", provider: "greenhouse", identifier: "nebius" },
  {
    name: "Netradyne",
    provider: "greenhouse",
    identifier: "netradyne",
  },
  {
    name: "New Relic",
    provider: "greenhouse",
    identifier: "newrelic",
  },
  { name: "Nothing", provider: "greenhouse", identifier: "nothing" },
  {
    name: "Notion",
    provider: "ashby",
    identifier: "notion",
  },
  {
    name: "Nscale",
    provider: "greenhouse",
    identifier: "nscaleoperationsukltd",
  },
  {
    name: "Odyssey",
    provider: "ashby",
    identifier: "odysseyml",
  },
  {
    name: "OpenAI",
    provider: "ashby",
    identifier: "openai",
  },
  {
    name: "Oratomic",
    provider: "ashby",
    identifier: "oratomic",
  },
  { name: "PagerDuty", provider: "greenhouse", identifier: "pagerduty" },
  { name: "Plaid", provider: "ashby", identifier: "plaid" },
  { name: "PolyAI", provider: "greenhouse", identifier: "polyai" },
  {
    name: "Powerfleet",
    provider: "teamtailor",
    identifier: "careers.powerfleet.com",
  },
  { name: "Prime Intellect", provider: "ashby", identifier: "primeintellect" },
  { name: "Ramp", provider: "ashby", identifier: "ramp" },
  {
    name: "Riverbed Technology",
    provider: "icims",
    identifier:
      "careers-riverbed.icims.com,emea-apj-riverbed.icims.com",
  },
  { name: "Ripple", provider: "greenhouse", identifier: "ripple" },
  { name: "SambaNova", provider: "greenhouse", identifier: "sambanovasystems" },
  {
    name: "Samsara",
    provider: "greenhouse",
    identifier: "samsara",
  },
  {
    name: "ServiceNow",
    provider: "smartrecruiters",
    identifier: "ServiceNow",
  },
  {
    name: "Snyk",
    provider: "workday",
    identifier: "snyk.wd103.myworkdayjobs.com|snyk|External",
  },
  { name: "Stripe", provider: "greenhouse", identifier: "stripe" },
  { name: "Synthesia", provider: "ashby", identifier: "synthesia" },
  {
    name: "Tenstorrent",
    provider: "greenhouse",
    identifier: "tenstorrent",
  },
  {
    name: "Together.ai",
    provider: "greenhouse",
    identifier: "togetherai",
  },
  {
    name: "Twitch",
    provider: "greenhouse",
    identifier: "twitch",
  },
  { name: "Vercel", provider: "greenhouse", identifier: "vercel" },
  { name: "Verda", provider: "teamtailor", identifier: "jobs.verda.com" },
  {
    name: "Waymo",
    provider: "greenhouse",
    identifier: "waymo",
  },
  {
    name: "Wayve",
    provider: "greenhouse",
    identifier: "wayve",
  },
  {
    name: "Wise",
    provider: "smartrecruiters",
    identifier: "Wise",
  },
  {
    name: "Zapier",
    provider: "ashby",
    identifier: "zapier",
  },
  {
    name: "Zendesk",
    provider: "workday",
    identifier: "zendesk.wd1.myworkdayjobs.com|zendesk|zendesk",
  },
  { name: "Abnormal Security", provider: "greenhouse", identifier: "abnormalsecurity" },
  {
    name: "Adyen",
    provider: "greenhouse",
    identifier: "adyen",
  },
  {
    name: "Airtable",
    provider: "greenhouse",
    identifier: "airtable",
  },
  {
    name: "Aleph Alpha",
    provider: "ashby",
    identifier: "alephalpha",
  },
  {
    name: "Anthropic",
    provider: "greenhouse",
    identifier: "anthropic",
  },
  { name: "AssemblyAI", provider: "greenhouse", identifier: "assemblyai" },
  {
    name: "Atom Computing",
    provider: "lever",
    identifier: "atomcomputing",
  },
  {
    name: "Axelera AI",
    provider: "ashby",
    identifier: "axelera",
  },
  { name: "Baseten", provider: "ashby", identifier: "baseten" },
  {
    name: "Block",
    provider: "greenhouse",
    identifier: "block",
  },
  { name: "Cartesia", provider: "ashby", identifier: "cartesia" },
  { name: "Cato Networks", provider: "greenhouse", identifier: "catonetworks" },
  {
    name: "Chime",
    provider: "greenhouse",
    identifier: "chime",
  },
  {
    name: "Circle",
    provider: "ashby",
    identifier: "circle",
  },
  { name: "ClickUp", provider: "ashby", identifier: "clickup" },
  { name: "Cognition", provider: "ashby", identifier: "cognition" },
  {
    name: "Coinbase",
    provider: "greenhouse",
    identifier: "coinbase",
  },
  { name: "Confluent", provider: "ashby", identifier: "confluent" },
  { name: "Deepgram", provider: "ashby", identifier: "deepgram" },
  { name: "Discord", provider: "greenhouse", identifier: "discord" },
  { name: "Fireblocks", provider: "greenhouse", identifier: "fireblocks" },
  { name: "Fluidstack", provider: "ashby", identifier: "fluidstack" },
  {
    name: "Generate Biomedicines",
    provider: "greenhouse",
    identifier: "generatebiomedicines",
  },
  {
    name: "Glean",
    provider: "greenhouse",
    identifier: "gleanwork",
  },
  {
    name: "GoCardless",
    provider: "greenhouse",
    identifier: "gocardless",
  },
  {
    name: "Greenhouse",
    provider: "greenhouse",
    identifier: "greenhouse",
  },
  { name: "HeyGen", provider: "greenhouse", identifier: "heygen" },
  { name: "Hume AI", provider: "greenhouse", identifier: "humeai" },
  { name: "Huntress", provider: "greenhouse", identifier: "huntress" },
  { name: "Lightmatter", provider: "greenhouse", identifier: "lightmatter" },
  { name: "Modal", provider: "ashby", identifier: "modal" },
  { name: "Mollie", provider: "ashby", identifier: "mollie" },
  { name: "Neon", provider: "ashby", identifier: "neon" },
  { name: "Netskope", provider: "greenhouse", identifier: "netskope" },
  {
    name: "Nuro",
    provider: "greenhouse",
    identifier: "nuro",
  },
  { name: "Orca Security", provider: "greenhouse", identifier: "orcasecurity" },
  { name: "Owkin", provider: "ashby", identifier: "owkin" },
  {
    name: "Physical Intelligence",
    provider: "ashby",
    identifier: "physicalintelligence",
  },
  { name: "Pika", provider: "ashby", identifier: "pika" },
  { name: "PlanetScale", provider: "greenhouse", identifier: "planetscale" },
  { name: "Poolside", provider: "ashby", identifier: "poolside" },
  { name: "PostHog", provider: "ashby", identifier: "posthog" },
  {
    name: "PsiQuantum",
    provider: "greenhouse",
    identifier: "psiquantum",
  },
  { name: "Railway", provider: "ashby", identifier: "railway" },
  { name: "Recursion", provider: "greenhouse", identifier: "recursionpharmaceuticals" },
  { name: "Reddit", provider: "greenhouse", identifier: "reddit" },
  { name: "Render", provider: "ashby", identifier: "render" },
  { name: "Rigetti", provider: "lever", identifier: "rigetti" },
  { name: "Roblox", provider: "greenhouse", identifier: "roblox" },
  { name: "RunPod", provider: "ashby", identifier: "runpod" },
  { name: "Runway", provider: "ashby", identifier: "runway" },
  { name: "Sentry", provider: "ashby", identifier: "sentry" },
  { name: "Sierra", provider: "ashby", identifier: "sierra" },
  {
    name: "Spotify",
    provider: "lever",
    identifier: "spotify",
  },
  { name: "Supabase", provider: "ashby", identifier: "supabase" },
  { name: "Temporal", provider: "ashby", identifier: "temporal" },
  { name: "Thinking Machines Lab", provider: "greenhouse", identifier: "thinkingmachines" },
  {
    name: "Tines",
    provider: "greenhouse",
    identifier: "tines",
  },
  { name: "Vanta", provider: "ashby", identifier: "vanta" },
  { name: "Vultr", provider: "ashby", identifier: "vultr" },
  { name: "Waabi", provider: "lever", identifier: "waabi" },
  { name: "World Labs", provider: "greenhouse", identifier: "worldlabs" },
  { name: "Writer", provider: "ashby", identifier: "writer" },
  {
    name: "Zoox",
    provider: "lever",
    identifier: "zoox",
  },
  { name: "d-Matrix", provider: "ashby", identifier: "d-matrix" },
  {
    name: "Zscaler",
    provider: "greenhouse",
    identifier: "zscaler",
  },
  { name: "9fin", provider: "ashby", identifier: "9fin" },
  { name: "Apron", provider: "ashby", identifier: "apron" },
  { name: "Basecamp Research", provider: "ashby", identifier: "basecamp-research" },
  {
    name: "Capi Money",
    provider: "ashby",
    identifier: "capimoney",
  },
  { name: "CoMind", provider: "ashby", identifier: "comind" },
  {
    name: "Gradient Labs",
    provider: "ashby",
    identifier: "gradient-labs",
  },
  { name: "Granola", provider: "ashby", identifier: "granola" },
  {
    name: "Latent Labs",
    provider: "ashby",
    identifier: "latentlabs",
  },
  { name: "Lawhive", provider: "ashby", identifier: "lawhive" },
  { name: "Marshmallow", provider: "ashby", identifier: "marshmallow" },
  { name: "NexGen Cloud", provider: "greenhouse", identifier: "nexgencloud" },
  {
    name: "Nodes & Links",
    provider: "screenloop",
    identifier: "nodesandlinks",
  },
  { name: "Omnea", provider: "ashby", identifier: "omnea" },
  { name: "PhysicsX", provider: "greenhouse", identifier: "physicsx" },
  { name: "Risk Ledger", provider: "greenhouse", identifier: "riskledger" },
  { name: "Sona", provider: "ashby", identifier: "sona" },
  { name: "Tracebit", provider: "ashby", identifier: "tracebit" },
  { name: "Valarian", provider: "lever", identifier: "valarian" },
  { name: "Vertice", provider: "ashby", identifier: "vertice" },
  { name: "Xapien", provider: "ashby", identifier: "xapien" },
  { name: "incident.io", provider: "ashby", identifier: "incident" },
  { name: "Anysphere", provider: "ashby", identifier: "cursor" },
  {
    name: "Arctic Wolf",
    provider: "workday",
    identifier: "arcticwolf.wd1.myworkdayjobs.com|arcticwolf|External",
  },
  {
    name: "Canva",
    provider: "smartrecruiters",
    identifier: "Canva",
  },
  {
    name: "Chainalysis",
    provider: "ashby",
    identifier: "chainalysis-careers",
  },
  { name: "Dust", provider: "ashby", identifier: "dust" },
  { name: "Freshworks", provider: "smartrecruiters", identifier: "Freshworks" },
  {
    name: "Gem",
    provider: "gem",
    identifier: "gem",
  },
  {
    name: "Google DeepMind",
    provider: "greenhouse",
    identifier: "deepmind",
  },
  { name: "Groq", provider: "gem", identifier: "groq" },
  {
    name: "Harmonic Security",
    provider: "ashby",
    identifier: "harmonic-security-inc",
  },
  { name: "Hebbia", provider: "ashby", identifier: "hebbia-ai" },
  {
    name: "Monday.com",
    provider: "ashby",
    identifier: "monday.com",
  },
  { name: "Lucid Software", provider: "greenhouse", identifier: "lucidsoftware" },
  {
    name: "Lovable",
    provider: "ashby",
    identifier: "lovable",
  },
  { name: "Miro", provider: "miro", identifier: "miro.com" },
  {
    name: "Mural",
    provider: "ashby",
    identifier: "mural",
  },
  { name: "Pitch", provider: "workable", identifier: "pitch-software" },
  {
    name: "Webflow",
    provider: "greenhouse",
    identifier: "webflow",
  },
  {
    name: "QuEra",
    provider: "greenhouse",
    identifier: "queracomputinginc",
  },
  { name: "Quantinuum", provider: "lever", identifier: "eu|quantinuum" },
  {
    name: "Skild AI",
    provider: "greenhouse",
    identifier: "skildai-careers",
  },
  {
    name: "Tessl",
    provider: "ashby",
    identifier: "tesslcareers",
  },
  { name: "ZILO", provider: "workable", identifier: "zilo-1" },
  { name: "Voltage Park", provider: "kula", identifier: "voltagepark" },
  { name: "Aircall", provider: "lever", identifier: "aircall" },
  { name: "Dash0", provider: "ashby", identifier: "dash0" },
  { name: "Elastic", provider: "greenhouse", identifier: "elastic" },
  { name: "Mixpanel", provider: "greenhouse", identifier: "mixpanel" },
  { name: "ClickHouse", provider: "greenhouse", identifier: "clickhouse" },
  { name: "Five9", provider: "greenhouse", identifier: "five9" },
  {
    name: "Fortinet",
    provider: "oracle",
    identifier:
      "edel.fa.us2.oraclecloud.com|edel.fa.us2.oraclecloud.com|CX_2001",
  },
  {
    name: "groundcover",
    provider: "comeet",
    identifier: "groundcover|88.008",
  },
  {
    name: "HPE",
    provider: "workday",
    identifier: "hpe.wd5.myworkdayjobs.com|hpe|Jobsathpe",
  },
  {
    name: "Kioxia",
    provider: "smartrecruiters",
    identifier: "Kioxia",
  },
  { name: "Meter", provider: "ashby", identifier: "meter" },
  {
    name: "Micron",
    provider: "workday",
    identifier: "micron.wd1.myworkdayjobs.com|micron|External",
  },
  {
    name: "NetBox Labs",
    provider: "ashby",
    identifier: "netboxlabs",
  },
  {
    name: "NetApp",
    provider: "radancy",
    identifier: "careers.netapp.com",
  },
  {
    name: "Palo Alto Networks",
    provider: "workday",
    identifier:
      "paloaltonetworks.wd5.myworkdayjobs.com|paloaltonetworks|panwexternalcareers",
  },
  {
    name: "Pentera",
    provider: "comeet",
    identifier: "pentera|C5.00D",
  },
  {
    name: "Ping Identity",
    provider: "greenhouse",
    identifier: "pingidentity",
  },
  {
    name: "Sandisk",
    provider: "smartrecruiters",
    identifier: "Sandisk",
  },
  {
    name: "Tailscale",
    provider: "greenhouse",
    identifier: "tailscale",
  },
  { name: "Torq", provider: "greenhouse", identifier: "torq" },
  {
    name: "DigiCert",
    provider: "greenhouse",
    identifier: "digicert",
  },
  {
    name: "Upwind",
    provider: "comeet",
    identifier: "upwind|49.004",
  },
  {
    name: "Xanadu",
    provider: "jazzhr",
    identifier: "xanadu",
  },
  {
    name: "Oracle",
    provider: "oracle",
    identifier:
      "careers.oracle.com|eeho.fa.us2.oraclecloud.com|CX_45001",
  },
  {
    name: "SAP",
    provider: "successfactors",
    identifier: "jobs.sap.com",
  },
  {
    name: "Workday",
    provider: "workday",
    identifier: "workday.wd5.myworkdayjobs.com|workday|Workday",
  },
];

export const COMPANIES: readonly CompanyDefinition[] =
  BASE_COMPANIES.map(applyResearchedContact);
