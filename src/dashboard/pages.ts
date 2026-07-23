// Additional dashboard pages: editable company/contact catalog, jobs,
// reliability, outreach, and settings. Server-rendered HTML strings only —
// no framework, no external deps. Matches the visual style and CSS classes
// established in render.ts.

import { esc, fmtTime, emailBadge, coverageBadge, extLink } from "./render";
import { PROVIDERS } from "../companies";
import type {
  CompanyDetail,
  EmployerDirectoryData,
  JobRow,
  JobsQuery,
  ContactRow,
  IncidentsData,
  SettingsData,
} from "./queries";

function str(v: unknown): string {
  return v === null || v === undefined ? "" : String(v);
}

function dash(v: unknown): string {
  const s = str(v);
  return s.length ? esc(s) : '<span class="muted">—</span>';
}

function inputValue(value: unknown): string {
  return esc(str(value));
}

function emailStatusOptions(status: string | null): string {
  const options: { value: string; label: string }[] = [
    { value: "", label: "No status" },
    { value: "unverified", label: "Inferred / unverified" },
    { value: "user_verified", label: "Verified by me" },
  ];
  if (status === "valid") {
    options.splice(2, 0, {
      value: "valid",
      label: "Provider / SMTP verified (preserve only)",
    });
  }
  return options
    .map(
      (option) =>
        `<option value="${option.value}"${status === option.value ? " selected" : ""}>${esc(option.label)}</option>`,
    )
    .join("");
}

function providerOptions(selected: string | null): string {
  return PROVIDERS.map(
    (provider) =>
      `<option value="${provider}"${selected === provider ? " selected" : ""}>${esc(provider.replace(/_/g, " "))}</option>`,
  ).join("");
}

function primaryContactFields(
  name: string | null,
  title: string | null,
  email: string | null,
  status: string | null,
  linkedInUrl: string | null = null,
  companyDomain: string | null = null,
): string {
  return `
    <div class="field"><label for="contact-name">Primary contact name</label>
      <input id="contact-name" name="contactName" value="${inputValue(name)}" autocomplete="name"></div>
    <div class="field"><label for="contact-title">Primary contact title</label>
      <input id="contact-title" name="contactTitle" value="${inputValue(title)}"></div>
    <div class="field"><label for="contact-email">Primary contact email</label>
      <input id="contact-email" name="contactEmail" type="email" value="${inputValue(email)}" autocomplete="email"></div>
    <div class="field"><label for="contact-status">Email evidence</label>
      <select id="contact-status" name="contactEmailStatus">${emailStatusOptions(status)}</select>
      <span class="help">Only integrations can assign provider-verified status. You can mark an address verified by you.</span></div>
    <div class="field"><label for="contact-linkedin">Contact LinkedIn URL</label>
      <input id="contact-linkedin" name="contactLinkedInUrl" type="url" value="${inputValue(linkedInUrl)}" placeholder="https://www.linkedin.com/in/…"></div>
    <div class="field"><label for="company-domain">Company email domain</label>
      <input id="company-domain" name="companyDomain" value="${inputValue(companyDomain)}" placeholder="example.com" maxlength="253">
      <span class="help">Used only for contact enrichment; do not include https:// or @.</span></div>`;
}

export function renderNewCompany(
  defaults?: {
    displayName: string;
    companyDomain: string | null;
    candidateId: number;
  },
): string {
  return `
    ${defaults ? `<div class="banner warn">${esc(defaults.displayName)} is saved to your shortlist, but Job Radar cannot monitor it until you configure a working ATS feed or career-page watchlist.</div>` : ""}
    <div class="card">
      <form class="catalog-form" data-mode="create" data-endpoint="/dashboard/api/companies" data-method="POST">
        <div class="form-grid">
          <div class="field"><label for="kind">Monitoring type</label>
            <select id="kind" name="kind">
              <option value="feed">ATS feed (recommended)</option>
              <option value="watchlist">Career-page watchlist</option>
            </select>
            <span class="help">Use watchlist only when no reliable ATS feed is available.</span></div>
          <div class="field"><label for="display-name">Company name</label>
            <input id="display-name" name="displayName" required maxlength="160" autocomplete="organization" value="${inputValue(defaults?.displayName)}"></div>
          <div class="field feed-field"><label for="careers-url">Careers URL</label>
            <input id="careers-url" name="careersUrl" type="url" placeholder="https://…" maxlength="1000">
            <span class="help">Common Ashby, Greenhouse, Lever, SmartRecruiters and Workable URLs are detected automatically.</span></div>
          <div class="field feed-field"><label for="provider">ATS provider</label>
            <select id="provider" name="provider">${providerOptions("greenhouse")}</select></div>
          <div class="field feed-field full"><label for="identifier">ATS identifier</label>
            <input id="identifier" name="identifier" maxlength="500" required>
            <span class="help">Examples: a Greenhouse board slug, an Ashby board slug, or host|tenant|site for Workday.</span></div>
          <div class="field watchlist-field full" hidden><label for="watchlist-url">Career page URL</label>
            <input id="watchlist-url" name="watchlistUrl" type="url" placeholder="https://…" maxlength="1000"></div>
          ${primaryContactFields(null, null, null, null, null, defaults?.companyDomain ?? null)}
          <label class="check-field feed-field full">
            <input type="checkbox" name="alertExisting">
            <span>Alert me about relevant jobs already present when this feed is added. Leave off to alert only on later postings.</span>
          </label>
        </div>
        <div class="form-actions">
          <button class="btn" type="submit" data-action="validate">Validate source</button>
          <button class="btn primary" type="submit" data-action="save">Add employer</button>
          <a class="btn" href="/dashboard/companies">Cancel</a>
          <span class="form-status" role="status"></span>
        </div>
      </form>
    </div>`;
}

export const catalogEditorScript = `
(function(){
  var csrfMeta=document.querySelector('meta[name="job-radar-csrf"]');
  var csrf=csrfMeta?csrfMeta.getAttribute('content'):'';
  function field(form,name){var el=form.elements.namedItem(name);return el&&'value' in el?String(el.value).trim():'';}
  function checked(form,name){var el=form.elements.namedItem(name);return !!(el&&'checked' in el&&el.checked);}
  function setStatus(form,message,type){
    var node=form.querySelector('.form-status');
    if(!node)return;
    node.textContent=message;
    node.className='form-status'+(type?' '+type:'');
  }
  function contactPayload(form){
    return {
      name:field(form,'contactName')||null,
      title:field(form,'contactTitle')||null,
      email:field(form,'contactEmail')||null,
      emailStatus:field(form,'contactEmailStatus')||null,
      linkedInUrl:field(form,'contactLinkedInUrl')||null
    };
  }
  function companyPayload(form){
    var kind=field(form,'kind');
    return {
      kind:kind,
      displayName:field(form,'displayName'),
      provider:kind==='feed'?field(form,'provider'):null,
      identifier:kind==='feed'?field(form,'identifier'):null,
      careersUrl:kind==='feed'?(field(form,'careersUrl')||null):null,
      watchlistUrl:kind==='watchlist'?field(form,'watchlistUrl'):null,
      companyDomain:field(form,'companyDomain')||null,
      contact:contactPayload(form),
      alertExisting:checked(form,'alertExisting'),
      revision:field(form,'revision')?Number(field(form,'revision')):null
    };
  }
  async function api(endpoint,method,payload){
    var response=await fetch(endpoint,{
      method:method,
      headers:{'content-type':'application/json','x-csrf-token':csrf},
      body:JSON.stringify(payload),
      credentials:'same-origin'
    });
    var data=await response.json().catch(function(){return {error:'Unexpected response'};});
    if(!response.ok)throw new Error(data.error||'Request failed');
    return data;
  }
  function toggleKind(form){
    var feed=field(form,'kind')==='feed';
    form.querySelectorAll('.feed-field').forEach(function(node){node.hidden=!feed;});
    form.querySelectorAll('.watchlist-field').forEach(function(node){node.hidden=feed;});
    var identifier=form.elements.namedItem('identifier');
    var watchlist=form.elements.namedItem('watchlistUrl');
    if(identifier)identifier.required=feed;
    if(watchlist)watchlist.required=!feed;
  }
  function detectSource(form){
    var raw=field(form,'careersUrl');
    if(!raw)return;
    try{
      var url=new URL(raw);
      var host=url.hostname.toLowerCase();
      var parts=url.pathname.split('/').filter(Boolean);
      var provider='',identifier='';
      if(host==='jobs.ashbyhq.com'&&parts[0]){provider='ashby';identifier=parts[0];}
      else if((host==='boards.greenhouse.io'||host==='job-boards.greenhouse.io')&&parts[0]){provider='greenhouse';identifier=parts[0];}
      else if((host==='jobs.lever.co'||host==='jobs.eu.lever.co')&&parts[0]){provider='lever';identifier=(host==='jobs.eu.lever.co'?'eu|':'')+parts[0];}
      else if(host==='apply.workable.com'&&parts[0]){provider='workable';identifier=parts[0];}
      else if(host==='careers.smartrecruiters.com'&&parts[0]){provider='smartrecruiters';identifier=parts[0];}
      else if(host.endsWith('.recruitee.com')){provider='recruitee';identifier=host.split('.')[0];}
      else if(host==='jobs.jobvite.com'&&parts[0]){provider='jobvite';identifier=parts[0];}
      else if(host.endsWith('.applytojob.com')){provider='jazzhr';identifier=host.split('.')[0];}
      else if(host==='ats.rippling.com'&&parts[0]){provider='rippling';identifier=parts[0];}
      else if(host==='careers.kula.ai'&&parts[0]){provider='kula';identifier=parts[0];}
      if(provider){
        form.elements.namedItem('provider').value=provider;
        form.elements.namedItem('identifier').value=identifier;
        setStatus(form,'ATS details detected from the careers URL.','success');
      }
    }catch(_error){}
  }
  function keepEmailEvidenceHonest(form){
    var email=form.elements.namedItem('contactEmail');
    var status=form.elements.namedItem('contactEmailStatus');
    if(!email||!status)return;
    email.addEventListener('input',function(){
      if(!String(email.value).trim())status.value='';
      else if(status.value==='valid')status.value='unverified';
    });
  }
  document.querySelectorAll('.catalog-form').forEach(function(form){
    toggleKind(form);
    var kind=form.elements.namedItem('kind');
    if(kind)kind.addEventListener('change',function(){toggleKind(form);});
    var careers=form.elements.namedItem('careersUrl');
    if(careers)careers.addEventListener('change',function(){detectSource(form);});
    keepEmailEvidenceHonest(form);
    form.addEventListener('submit',async function(event){
      event.preventDefault();
      var submitter=event.submitter;
      var action=submitter&&submitter.getAttribute('data-action')||'save';
      var payload=companyPayload(form);
      var endpoint=action==='validate'?'/dashboard/api/catalog/validate':form.getAttribute('data-endpoint');
      var method=action==='validate'?'POST':form.getAttribute('data-method')||'POST';
      setStatus(form,action==='validate'?'Validating source…':'Saving…','');
      form.querySelectorAll('button').forEach(function(button){button.disabled=true;});
      try{
        var data=await api(endpoint,method,payload);
        if(action==='validate'){
          var details=data.jobsFound===null||data.jobsFound===undefined?'Source is reachable.':data.jobsFound+' jobs found; '+data.matchingJobs+' currently match.';
          setStatus(form,details,'success');
        }else if(form.getAttribute('data-mode')==='create'){
          window.location.assign('/dashboard/companies/'+encodeURIComponent(data.key));
        }else{
          window.location.reload();
        }
      }catch(error){
        setStatus(form,error instanceof Error?error.message:'Request failed','error');
      }finally{
        form.querySelectorAll('button').forEach(function(button){button.disabled=false;});
      }
    });
  });
  document.querySelectorAll('[data-catalog-action]').forEach(function(button){
    button.addEventListener('click',async function(){
      var action=button.getAttribute('data-catalog-action');
      if(action==='archive'&&!window.confirm('Archive this employer? Monitoring will stop, but history will be preserved.'))return;
      sectorButton.disabled=true;
      try{
        await api(button.getAttribute('data-endpoint'),'POST',{revision:Number(button.getAttribute('data-revision'))});
        window.location.reload();
      }catch(error){
        window.alert(error instanceof Error?error.message:'Request failed');
        button.disabled=false;
      }
    });
  });
  document.querySelectorAll('.secondary-form').forEach(function(form){
    keepEmailEvidenceHonest(form);
    form.addEventListener('submit',async function(event){
      event.preventDefault();
      var payload=contactPayload(form);
      var revision=field(form,'revision');
      if(revision)payload.revision=Number(revision);
      setStatus(form,'Saving…','');
      try{
        await api(form.getAttribute('data-endpoint'),form.getAttribute('data-method')||'POST',payload);
        window.location.reload();
      }catch(error){
        setStatus(form,error instanceof Error?error.message:'Request failed','error');
      }
    });
  });
  document.querySelectorAll('[data-secondary-archive]').forEach(function(button){
    button.addEventListener('click',async function(){
      if(!window.confirm('Remove this secondary contact?'))return;
      button.disabled=true;
      try{
        await api(button.getAttribute('data-endpoint'),'DELETE',{revision:Number(button.getAttribute('data-revision'))});
        window.location.reload();
      }catch(error){
        window.alert(error instanceof Error?error.message:'Request failed');
        button.disabled=false;
      }
    });
  });
  document.querySelectorAll('.enrichment-form').forEach(function(form){
    form.addEventListener('submit',async function(event){
      event.preventDefault();
      var provider=field(form,'provider');
      var contactId=field(form,'contactId');
      if(!window.confirm('Use '+provider+' for this contact? This may consume provider credits.'))return;
      setStatus(form,'Queued for enrichment…','');
      try{
        await api(form.getAttribute('data-endpoint'),'POST',{
          provider:provider,
          contactId:contactId?Number(contactId):null
        });
        window.location.reload();
      }catch(error){
        setStatus(form,error instanceof Error?error.message:'Request failed','error');
      }
    });
  });
  document.querySelectorAll('[data-enrichment-review]').forEach(function(button){
    button.addEventListener('click',async function(){
      var action=button.getAttribute('data-enrichment-review');
      if(action==='accept'&&!window.confirm('Accept this provider result and update the contact record?'))return;
      button.disabled=true;
      try{
        await api(button.getAttribute('data-endpoint'),'POST',{});
        window.location.reload();
      }catch(error){
        window.alert(error instanceof Error?error.message:'Request failed');
        button.disabled=false;
      }
    });
  });
})();`;

// ---------------------------------------------------------------------------
// Company detail
// ---------------------------------------------------------------------------

function jobDecisionBadge(decision: string): string {
  switch (decision) {
    case "alert_queued":
    case "alerted":
      return `<span class="badge badge-green">${esc(decision)}</span>`;
    case "title_excluded":
    case "location_excluded":
      return `<span class="badge badge-missing">${esc(decision)}</span>`;
    case "baseline_suppressed":
      return `<span class="badge badge-amber">baseline suppressed</span>`;
    default:
      return `<span class="badge badge-missing">${esc(decision)}</span>`;
  }
}

export function renderCompanyDetail(detail: CompanyDetail): string {
  const base = detail.base;
  if (!base) {
    return `<div class="card"><p class="muted">Company not found.</p></div>`;
  }

  const monitoring = `
    <div class="card"><h2>Monitoring</h2>
      <dl class="detail-grid">
        <dt>Provider</dt><dd>${dash(base.provider)}</dd>
        <dt>Identifier</dt><dd class="mono">${dash(base.identifier)}</dd>
        <dt>URL</dt><dd>${base.url ? extLink(base.url) : '<span class="muted">—</span>'}</dd>
        <dt>Enabled</dt><dd>${base.enabled ? "Yes" : "No"}</dd>
        <dt>Last success</dt><dd>${fmtTime(base.lastSuccessAt)}</dd>
        <dt>Next check</dt><dd>${fmtTime(base.nextCheckAt)}</dd>
        <dt>Consecutive failures</dt><dd>${base.consecutiveFailures}</dd>
        <dt>Coverage</dt><dd>${coverageBadge(base.coverageStatus)}</dd>
      </dl>
    </div>`;

  const sourceFields =
    base.kind === "feed"
      ? `
        <div class="field"><label for="careers-url">Careers URL</label>
          <input id="careers-url" name="careersUrl" type="url" value="${inputValue(base.careersUrl)}" maxlength="1000"></div>
        <div class="field"><label for="provider">ATS provider</label>
          <select id="provider" name="provider">${providerOptions(base.provider)}</select></div>
        <div class="field full"><label for="identifier">ATS identifier</label>
          <input id="identifier" name="identifier" value="${inputValue(base.identifier)}" required maxlength="500"></div>
        <label class="check-field full">
          <input type="checkbox" name="alertExisting">
          <span>If the feed details change, alert me about relevant jobs already present. Leave off to alert only on later postings.</span>
        </label>`
      : `
        <div class="field full"><label for="watchlist-url">Career page URL</label>
          <input id="watchlist-url" name="watchlistUrl" type="url" value="${inputValue(base.url)}" required maxlength="1000"></div>`;

  const editor = `
    <div class="card"><h2>Edit employer</h2>
      <form class="catalog-form" data-mode="edit"
        data-endpoint="/dashboard/api/companies/${encodeURIComponent(base.key)}" data-method="PUT">
        <input type="hidden" name="kind" value="${base.kind}">
        <input type="hidden" name="revision" value="${base.revision}">
        <div class="form-grid">
          <div class="field full"><label for="display-name">Company name</label>
            <input id="display-name" name="displayName" value="${inputValue(base.displayName)}" required maxlength="160"></div>
          ${sourceFields}
          ${primaryContactFields(
            base.contactName,
            base.contactTitle,
            base.contactEmail,
            base.contactEmailStatus,
            base.contactLinkedInUrl,
            base.companyDomain,
          )}
        </div>
        <div class="form-actions">
          <button class="btn" type="submit" data-action="validate">Validate source</button>
          <button class="btn primary" type="submit" data-action="save">Save changes</button>
          <span class="form-status" role="status"></span>
        </div>
      </form>
      <div class="subtle-divider"></div>
      ${
        base.archivedAt === null
          ? `<button class="btn danger" type="button" data-catalog-action="archive"
               data-endpoint="/dashboard/api/companies/${encodeURIComponent(base.key)}/archive"
               data-revision="${base.revision}">Archive employer</button>`
          : `<button class="btn primary" type="button" data-catalog-action="restore"
               data-endpoint="/dashboard/api/companies/${encodeURIComponent(base.key)}/restore"
               data-revision="${base.revision}">Restore monitoring</button>`
      }
      <p class="help muted">Archiving stops monitoring but keeps all job, alert, verification and outreach history.</p>
    </div>`;

  const evidenceRows = detail.verificationEvidence
    .map((r) => {
      const fields = [
        "candidate_classification",
        "verified_email",
        "verified_at",
        "hunter_score",
        "checked_at",
      ]
        .filter((k) => r[k] !== undefined && r[k] !== null)
        .map((k) => `${esc(k)}=${esc(String(r[k]))}`)
        .join(", ");
      return `<tr>
        <td data-label="Provider">${esc(str(r.provider))}</td>
        <td data-label="Status">${esc(str(r.status))}</td>
        <td data-label="Details" class="mono">${esc(fields)}</td>
      </tr>`;
    })
    .join("");

  const evidence = `
    <div class="card"><h2>Email evidence</h2>
      ${
        detail.verificationEvidence.length === 0
          ? `<p class="muted">No provider verification record. Any address shown is inferred unless marked verified.</p>`
          : `<div class="tablewrap"><table>
               <thead><tr><th>Provider</th><th>Status</th><th>Details</th></tr></thead>
               <tbody>${evidenceRows}</tbody>
             </table></div>`
      }
    </div>`;

  const secondaryRows = detail.secondaryContacts
    .map((contactRow) => {
      const id = Number(contactRow.id);
      const status = (contactRow.contact_email_status as string) ?? null;
      return `
        <form class="secondary-form" data-endpoint="/dashboard/api/companies/${encodeURIComponent(base.key)}/secondary-contacts/${id}" data-method="PUT">
          <input type="hidden" name="revision" value="${esc(str(contactRow.revision))}">
          <div class="form-grid">
            <div class="field"><label for="secondary-name-${id}">Name</label>
              <input id="secondary-name-${id}" name="contactName" value="${inputValue(contactRow.contact_name)}" required></div>
            <div class="field"><label for="secondary-title-${id}">Title</label>
              <input id="secondary-title-${id}" name="contactTitle" value="${inputValue(contactRow.contact_title)}"></div>
            <div class="field"><label for="secondary-email-${id}">Email</label>
              <input id="secondary-email-${id}" name="contactEmail" type="email" value="${inputValue(contactRow.contact_email)}"></div>
            <div class="field"><label for="secondary-status-${id}">Email evidence</label>
              <select id="secondary-status-${id}" name="contactEmailStatus">${emailStatusOptions(status)}</select></div>
            <div class="field full"><label for="secondary-linkedin-${id}">LinkedIn URL</label>
              <input id="secondary-linkedin-${id}" name="contactLinkedInUrl" type="url" value="${inputValue(contactRow.contact_linkedin_url)}" placeholder="https://www.linkedin.com/in/…"></div>
          </div>
          <div class="form-actions">
            <button class="btn" type="submit">Save contact</button>
            <button class="btn danger" type="button" data-secondary-archive
              data-endpoint="/dashboard/api/companies/${encodeURIComponent(base.key)}/secondary-contacts/${id}"
              data-revision="${esc(str(contactRow.revision))}">Remove</button>
            <span class="form-status" role="status"></span>
          </div>
        </form>`;
    })
    .join('<div class="subtle-divider"></div>');

  const secondaryContacts = `
    <div class="card"><h2>Secondary contacts</h2>
      ${secondaryRows || '<p class="muted">No secondary contacts.</p>'}
      ${secondaryRows ? '<div class="subtle-divider"></div>' : ""}
      <form class="secondary-form" data-endpoint="/dashboard/api/companies/${encodeURIComponent(base.key)}/secondary-contacts" data-method="POST">
        <div class="form-grid">
          <div class="field"><label for="secondary-new-name">Name</label>
            <input id="secondary-new-name" name="contactName" required></div>
          <div class="field"><label for="secondary-new-title">Title</label>
            <input id="secondary-new-title" name="contactTitle"></div>
          <div class="field"><label for="secondary-new-email">Email</label>
            <input id="secondary-new-email" name="contactEmail" type="email"></div>
          <div class="field"><label for="secondary-new-status">Email evidence</label>
            <select id="secondary-new-status" name="contactEmailStatus">${emailStatusOptions(null)}</select></div>
          <div class="field full"><label for="secondary-new-linkedin">LinkedIn URL</label>
            <input id="secondary-new-linkedin" name="contactLinkedInUrl" type="url" placeholder="https://www.linkedin.com/in/…"></div>
        </div>
        <div class="form-actions">
          <button class="btn" type="submit">Add secondary contact</button>
          <span class="form-status" role="status"></span>
        </div>
      </form>
    </div>`;

  const auditRows = detail.auditLog
    .map(
      (entry) => `<div class="audit-row">
        <span><strong>${esc(str(entry.action))}</strong> <span class="muted">by ${esc(str(entry.actor))}</span></span>
        <span class="muted">${fmtTime(Number(entry.created_at) || null)}</span>
      </div>`,
    )
    .join("");
  const audit = `
    <div class="card"><h2>Recent catalog changes</h2>
      ${auditRows || '<p class="muted">No dashboard edits recorded yet.</p>'}
    </div>`;

  const jobRows = detail.recentJobs
    .map(
      (j: JobRow) => `<tr>
        <td data-label="Title">${extLink(j.url, j.title)}</td>
        <td data-label="Location">${dash(j.location)}</td>
        <td data-label="Decision">${jobDecisionBadge(j.decision)}</td>
        <td data-label="Reason">${dash(j.reason)}</td>
        <td data-label="Last observed">${fmtTime(j.lastObservedAt)}</td>
      </tr>`,
    )
    .join("");

  const jobs = `
    <div class="card"><h2>Recent jobs</h2>
      ${
        detail.recentJobs.length === 0
          ? `<p class="muted">No jobs observed.</p>`
          : `<div class="tablewrap"><table>
               <thead><tr><th>Title</th><th>Location</th><th>Decision</th><th>Reason</th><th>Last observed</th></tr></thead>
               <tbody>${jobRows}</tbody>
             </table></div>`
      }
    </div>`;

  const incidentRows = detail.coverageIncidents
    .map(
      (r) => `<tr>
        <td data-label="Status">${esc(str(r.status))}</td>
        <td data-label="Reason">${esc(str(r.reason))}</td>
        <td class="num" data-label="Baseline">${esc(str(r.baseline_count))}</td>
        <td class="num" data-label="Observed">${esc(str(r.observed_count))}</td>
        <td class="num" data-label="Consecutive">${esc(str(r.consecutive_count))}</td>
        <td data-label="Last detected">${fmtTime(Number(r.last_detected_at) || null)}</td>
      </tr>`,
    )
    .join("");

  const incidents = `
    <div class="card"><h2>Coverage incidents</h2>
      ${
        detail.coverageIncidents.length === 0
          ? `<p class="muted">No coverage incidents.</p>`
          : `<div class="tablewrap"><table>
               <thead><tr><th>Status</th><th>Reason</th><th class="num">Baseline</th><th class="num">Observed</th><th class="num">Consecutive</th><th>Last detected</th></tr></thead>
               <tbody>${incidentRows}</tbody>
             </table></div>`
      }
    </div>`;

  const outreachRows = detail.outreachCases
    .map(
      (r) => `<tr>
        <td data-label="Status">${esc(str(r.status))}</td>
        <td data-label="Role">${esc(str(r.job_title))}</td>
        <td data-label="Contact">${esc(str(r.contact_name))}</td>
        <td data-label="Sent">${fmtTime(Number(r.sent_at) || null)}</td>
        <td data-label="Updated">${fmtTime(Number(r.updated_at) || null)}</td>
      </tr>`,
    )
    .join("");

  const outreach = `
    <div class="card"><h2>Outreach history</h2>
      ${
        detail.outreachCases.length === 0
          ? `<p class="muted">No outreach cases.</p>`
          : `<div class="tablewrap"><table>
               <thead><tr><th>Status</th><th>Role</th><th>Contact</th><th>Sent</th><th>Updated</th></tr></thead>
               <tbody>${outreachRows}</tbody>
             </table></div>`
      }
    </div>`;

  const configuredProviders = Object.entries(detail.enrichmentProviders)
    .filter(([, configured]) => configured)
    .map(([provider]) =>
      `<option value="${esc(provider)}">${esc(provider.replace(/_/g, " "))}</option>`,
    )
    .join("");
  const contactOptions = [
    `<option value="">Primary — ${esc(base.contactName ?? "not named")}</option>`,
    ...detail.secondaryContacts.map((contact) =>
      `<option value="${esc(str(contact.id))}">${esc(str(contact.contact_name))}</option>`,
    ),
  ].join("");
  const enrichmentRows = detail.enrichmentJobs
    .map((job) => {
      const status = str(job.status);
      const complete = status === "complete";
      const requestedContact = [str(job.input_name), str(job.input_title)]
        .filter(Boolean)
        .map(esc)
        .join(" · ");
      const result = complete
        ? `<strong>${esc(str(job.result_email))}</strong>
           <div class="muted">${[str(job.result_name) || str(job.input_name), str(job.result_title)]
             .filter(Boolean)
             .map(esc)
             .join(" · ")}</div>
           ${str(job.result_linkedin_url)
             ? `<div>${extLink(str(job.result_linkedin_url), "LinkedIn profile")}</div>`
             : ""}`
        : str(job.last_error)
          ? esc(str(job.last_error))
          : "—";
      const actions = complete
        ? `<button class="btn primary" type="button" data-enrichment-review="accept"
              data-endpoint="/dashboard/api/enrichment/${esc(str(job.id))}/accept">Accept</button>
           <button class="btn" type="button" data-enrichment-review="reject"
              data-endpoint="/dashboard/api/enrichment/${esc(str(job.id))}/reject">Reject</button>`
        : "";
      return `<tr>
        <td data-label="Requested contact">${requestedContact}</td>
        <td data-label="Provider">${esc(str(job.provider))}</td>
        <td data-label="Status"><span class="badge">${esc(status)}</span></td>
        <td data-label="Result">${result}</td>
        <td data-label="Credits">${dash(job.credits_used)}</td>
        <td data-label="Actions">${actions}</td>
      </tr>`;
    })
    .join("");
  const enrichment = `
    <div class="card"><h2>Contact enrichment</h2>
      <p class="muted">Requests run in the background and may consume provider credits. Results never replace contact data until you accept them.</p>
      ${
        configuredProviders
          ? `<form class="enrichment-form" data-endpoint="/dashboard/api/companies/${encodeURIComponent(base.key)}/enrichment">
               <div class="form-grid">
                 <div class="field"><label for="enrichment-contact">Contact</label>
                   <select id="enrichment-contact" name="contactId">${contactOptions}</select></div>
                 <div class="field"><label for="enrichment-provider">Provider</label>
                   <select id="enrichment-provider" name="provider">${configuredProviders}</select></div>
               </div>
               <div class="form-actions"><button class="btn primary" type="submit">Find work email</button>
                 <span class="form-status" role="status"></span></div>
             </form>`
          : `<div class="disabled-note">No enrichment provider is configured. Add a supported API key as a Cloudflare Worker secret.</div>`
      }
      ${
        enrichmentRows
          ? `<div class="tablewrap" style="margin-top:16px"><table>
               <thead><tr><th>Requested contact</th><th>Provider</th><th>Status</th><th>Provider result</th><th>Credits</th><th>Actions</th></tr></thead>
               <tbody>${enrichmentRows}</tbody>
             </table></div>`
          : `<p class="muted" style="margin-top:16px">No enrichment requests yet.</p>`
      }
    </div>`;

  return `
    ${base.archivedAt === null ? "" : `<div class="archived-strip">This employer is archived. Monitoring is stopped; history remains available.</div>`}
    <div class="cols">${monitoring}${editor}</div>
    <div class="cols" style="margin-top:20px">${secondaryContacts}${evidence}</div>
    <div style="margin-top:20px">${enrichment}</div>
    <div style="margin-top:20px">${jobs}</div>
    <div class="cols" style="margin-top:20px">${incidents}${outreach}</div>
    <div style="margin-top:20px">${audit}</div>`;
}

// ---------------------------------------------------------------------------
// Employer discovery
// ---------------------------------------------------------------------------

export function renderEmployerDirectory(data: EmployerDirectoryData): string {
  const sectorOptions = [
    `<option value="">All sectors</option>`,
    ...data.sectors.map((sector) =>
      `<option value="${esc(sector)}"${data.selectedSector === sector ? " selected" : ""}>${esc(sector)}</option>`,
    ),
  ].join("");
  const rows = data.rows.map((row) => {
    const state = row.monitoring
      ? `<span class="badge badge-green">monitoring</span>`
      : row.archived
        ? `<span class="badge badge-amber">archived</span>`
        : `<span class="badge badge-missing">not added</span>`;
    const action = row.monitoring
      ? ""
      : `<button class="btn primary" type="button" data-directory-add
            data-directory-key="${esc(row.key)}">${row.archived ? "Restore" : "Add to monitoring"}</button>`;
    return `<tr>
      <td data-label="Employer"><strong>${esc(row.displayName)}</strong></td>
      <td data-label="Sector">${row.sectors.map((sector) => `<span class="badge">${esc(sector)}</span>`).join(" ")}</td>
      <td data-label="Source">${esc(row.provider ?? "career-page watchlist")}</td>
      <td data-label="Status">${state}</td>
      <td data-label="Action">${action}</td>
    </tr>`;
  }).join("");
  const candidateRows = data.candidates.map((candidate) => `<tr>
    <td data-label="Employer"><strong>${esc(candidate.displayName)}</strong>${candidate.website ? `<div class="muted">${esc(candidate.website)}</div>` : ""}</td>
    <td data-label="Sector">${dash(candidate.industry)}</td>
    <td data-label="Location">${dash(candidate.locationName)}</td>
    <td data-label="Status">${candidate.monitoring ? `<span class="badge badge-green">monitoring</span>` : `<span class="badge badge-amber">feed setup needed</span>`}</td>
    <td data-label="Action">${candidate.monitoring ? "" : `<a class="btn primary" href="/dashboard/companies/new?candidate=${candidate.id}">Set up feed</a>`}</td>
  </tr>`).join("");
  const externalProvider = data.externalConfigured
    ? `<div class="discovery-provider">
         <div><strong>Search the wider People Data Labs company database</strong>
           <p class="muted">Run only when you choose. A new sector search can use up to ${data.externalResultLimit} credits; cached repeats use none. Daily cap: ${data.externalDailyLimit}.</p></div>
         <button class="btn primary" type="button" data-sector-search data-max-credits="${data.externalResultLimit}"${data.selectedSector ? "" : " disabled"}>Search selected sector</button>
       </div>
       <div id="external-sector-results" class="discovery-results" aria-live="polite"></div>`
    : `<div class="disabled-note">Optional wider discovery is off. Add <code>PDL_API_KEY</code> as a Worker secret to enable company autocomplete and explicit sector searches. The maintained Job Radar directory below remains available without it.</div>`;
  return `
    <div class="card discovery-search-card">
      <h2>Find an employer</h2>
      <p class="muted">Start typing a company name. Known Job Radar employers are ready to monitor; other results are saved to your shortlist until you configure a career feed.</p>
      <div class="discovery-autocomplete">
        <label class="sr-only" for="employer-autocomplete">Company name</label>
        <input id="employer-autocomplete" type="search" autocomplete="off" placeholder="Start typing a company name…" aria-controls="employer-suggestions" aria-expanded="false">
        <div id="employer-suggestions" class="discovery-suggestions" role="listbox" hidden></div>
      </div>
      <div id="employer-autocomplete-status" class="muted discovery-status" role="status"></div>
    </div>
    <div class="card" style="margin-top:20px">
      <form class="controls" method="get" action="/dashboard/discover">
        <input type="search" name="q" value="${inputValue(data.search)}" placeholder="Search employer…" aria-label="Search employer">
        <select id="directory-sector" name="sector" aria-label="Sector">${sectorOptions}</select>
        <button class="btn" type="submit">Filter</button>
      </form>
      <p class="muted">Browse the maintained starter directory by sector. Adding an employer uses its known feed or watchlist configuration; no scraping or enrichment credits are used.</p>
      <div class="tablewrap"><table>
        <thead><tr><th>Employer</th><th>Sector</th><th>Source</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </div>
    <div class="card" style="margin-top:20px">
      <h2>Wider sector discovery</h2>
      ${externalProvider}
    </div>
    ${candidateRows ? `<div class="card" style="margin-top:20px">
      <h2>Saved employer shortlist</h2>
      <p class="muted">These companies are deliberately inactive until a working career feed is supplied.</p>
      <div class="tablewrap"><table>
        <thead><tr><th>Employer</th><th>Sector</th><th>Location</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>${candidateRows}</tbody>
      </table></div>
    </div>` : ""}`;
}

export const employerDirectoryScript = `
(function(){
  var csrfMeta=document.querySelector('meta[name="job-radar-csrf"]');
  var csrf=csrfMeta?csrfMeta.getAttribute('content'):'';
  async function postJson(path,payload){
    var response=await fetch(path,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(payload),credentials:'same-origin'});
    var data=await response.json().catch(function(){return {error:'Unexpected response'};});
    if(!response.ok)throw new Error(data.error||'Request failed');
    return data;
  }
  async function addDirectory(key,button){
    button.disabled=true;
    try{
      await postJson('/dashboard/api/directory/'+encodeURIComponent(key)+'/add',{});
      window.location.reload();
    }catch(error){
      window.alert(error instanceof Error?error.message:'Request failed');
      button.disabled=false;
    }
  }
  function bindDirectoryButtons(root){
    root.querySelectorAll('[data-directory-add]').forEach(function(button){
      button.addEventListener('click',function(){
        var key=button.getAttribute('data-directory-key');
        if(key)addDirectory(key,button);
      });
    });
  }
  async function selectExternal(row,button){
    button.disabled=true;
    try{
      var data=await postJson('/dashboard/api/discovery/select',{cacheKey:row.cacheKey,providerCompanyId:row.providerCompanyId});
      if(data.setupUrl){window.location.href=data.setupUrl;return;}
      window.location.reload();
    }catch(error){
      window.alert(error instanceof Error?error.message:'Request failed');
      button.disabled=false;
    }
  }
  function resultNode(row,local){
    var item=document.createElement('div');item.className='discovery-result';item.setAttribute('role','option');
    var copy=document.createElement('div');copy.className='discovery-result-copy';
    var name=document.createElement('strong');name.textContent=row.displayName;copy.appendChild(name);
    var meta=document.createElement('span');
    var details=local?(row.sectors||[]):[row.industry,row.locationName,row.website].filter(Boolean);
    meta.textContent=details.join(' · ')||(local?'Job Radar directory':'People Data Labs');copy.appendChild(meta);
    var action=document.createElement('button');action.className='btn primary';action.type='button';
    if(local){
      action.textContent=row.monitoring?'Monitoring':'Add to monitoring';action.disabled=!!row.monitoring;
      action.addEventListener('click',function(){addDirectory(row.directoryKey,action);});
    }else{
      action.textContent=row.directoryKey?'Add to monitoring':'Save and set up feed';
      action.addEventListener('click',function(){selectExternal(row,action);});
    }
    item.appendChild(copy);item.appendChild(action);return item;
  }
  function renderResults(container,rows){
    container.replaceChildren();
    if(!rows.length){var empty=document.createElement('p');empty.className='muted discovery-empty';empty.textContent='No companies found.';container.appendChild(empty);return;}
    rows.forEach(function(row){container.appendChild(resultNode(row,false));});
  }
  bindDirectoryButtons(document);
  var input=document.getElementById('employer-autocomplete');
  var suggestions=document.getElementById('employer-suggestions');
  var autocompleteStatus=document.getElementById('employer-autocomplete-status');
  var timer=null,controller=null;
  if(input&&suggestions){
    input.addEventListener('input',function(){
      clearTimeout(timer);if(controller)controller.abort();
      var q=input.value.trim();
      if(q.length<2){suggestions.hidden=true;suggestions.replaceChildren();input.setAttribute('aria-expanded','false');if(autocompleteStatus)autocompleteStatus.textContent='';return;}
      timer=setTimeout(async function(){
        controller=new AbortController();if(autocompleteStatus)autocompleteStatus.textContent='Searching…';
        try{
          var response=await fetch('/dashboard/api/discovery/autocomplete?q='+encodeURIComponent(q),{credentials:'same-origin',signal:controller.signal});
          var data=await response.json().catch(function(){return {error:'Unexpected response'};});
          if(!response.ok)throw new Error(data.error||'Search failed');
          suggestions.replaceChildren();
          (data.localRows||[]).forEach(function(row){suggestions.appendChild(resultNode(row,true));});
          (data.externalRows||[]).forEach(function(row){suggestions.appendChild(resultNode(row,false));});
          if(!suggestions.childElementCount){var empty=document.createElement('p');empty.className='muted discovery-empty';empty.textContent='No companies found.';suggestions.appendChild(empty);}
          suggestions.hidden=false;input.setAttribute('aria-expanded','true');
          if(autocompleteStatus)autocompleteStatus.textContent=data.providerError||(!data.externalConfigured?'Showing the maintained Job Radar directory. Configure People Data Labs for wider autocomplete.':'');
        }catch(error){
          if(error&&error.name==='AbortError')return;
          if(autocompleteStatus)autocompleteStatus.textContent=(error&&error.message)||'Search failed';
        }
      },250);
    });
  }
  var sectorButton=document.querySelector('[data-sector-search]');
  var sector=document.getElementById('directory-sector');
  var sectorResults=document.getElementById('external-sector-results');
  if(sectorButton&&sector&&sectorResults){
    sector.addEventListener('change',function(){sectorButton.disabled=!sector.value;});
    sectorButton.addEventListener('click',async function(){
      var selected=sector.value;var maxCredits=Number(sectorButton.getAttribute('data-max-credits'));
      if(!selected){window.alert('Select a sector first.');return;}
      if(!window.confirm('Search People Data Labs for '+selected+'? This may use up to '+maxCredits+' credits.'))return;
      sectorButton.disabled=true;
      try{
        sectorResults.textContent='Searching…';
        var data=await postJson('/dashboard/api/discovery/sector-search',{sector:selected,maxCredits:maxCredits});
        renderResults(sectorResults,data.rows||[]);
        var note=document.createElement('p');note.className='muted discovery-cost';note.textContent=data.cached?'Cached result — no credits used.':'Credits used: '+data.creditsUsed+'.';sectorResults.prepend(note);
      }catch(error){
        sectorResults.textContent=error instanceof Error?error.message:'Search failed';
      }finally{
        sectorButton.disabled=false;
      }
    });
  }
})();`;

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

const JOB_DECISION_FILTERS = [
  { value: null, label: "All" },
  { value: "alert_queued", label: "alert_queued" },
  { value: "alerted", label: "alerted" },
  { value: "title_excluded", label: "title_excluded" },
  { value: "location_excluded", label: "location_excluded" },
  { value: "baseline_suppressed", label: "baseline_suppressed" },
];

function buildHref(url: URL, overrides: Record<string, string | null>): string {
  const params = new URLSearchParams(url.searchParams);
  for (const [k, v] of Object.entries(overrides)) {
    if (v === null) params.delete(k);
    else params.set(k, v);
  }
  const qs = params.toString();
  return `${url.pathname}${qs ? `?${qs}` : ""}`;
}

export function renderJobs(
  data: { rows: JobRow[]; total: number },
  q: JobsQuery,
  url: URL,
): string {
  const filters = JOB_DECISION_FILTERS.map((f) => {
    const active = q.decision === f.value;
    const href = buildHref(url, { decision: f.value, offset: "0" });
    return `<a class="chip" href="${esc(href)}" aria-pressed="${active ? "true" : "false"}">${esc(f.label)}</a>`;
  }).join("");

  const rows = data.rows
    .map((j) => {
      const contacted = Boolean(j.contactedManuallyAt);
      return `<tr>
        <td data-label="Company">${esc(j.company)}</td>
        <td data-label="Title">${extLink(j.url, j.title)}</td>
        <td data-label="Location">${dash(j.location)}</td>
        <td data-label="Decision">${jobDecisionBadge(j.decision)}</td>
        <td data-label="Reason">${dash(j.reason)}</td>
        <td data-label="First seen">${fmtTime(j.firstObservedAt)}</td>
        <td data-label="Last seen">${fmtTime(j.lastObservedAt)}</td>
        <td data-label="Outreach">${
          contacted
            ? `<span class="badge badge-green">contacted ${esc(j.contactMethod ?? "")}</span>`
            : `<button class="btn job-manual-contact" type="button"
                 data-company="${esc(j.sourceCompany)}" data-job-id="${esc(j.jobId)}">
                 Mark as contacted manually
               </button>`
        }</td>
      </tr>`;
    })
    .join("");

  const start = data.total === 0 ? 0 : q.offset + 1;
  const end = Math.min(q.offset + q.limit, data.total);
  const prevDisabled = q.offset === 0;
  const nextDisabled = q.offset + q.limit >= data.total;
  const prevHref = buildHref(url, { offset: String(Math.max(0, q.offset - q.limit)) });
  const nextHref = buildHref(url, { offset: String(q.offset + q.limit) });

  return `
    <div class="controls">${filters}</div>
    <div class="tablewrap"><table>
      <thead><tr><th>Company</th><th>Title</th><th>Location</th><th>Decision</th><th>Reason</th><th>First seen</th><th>Last seen</th><th>Outreach</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <div class="pager">
      <span class="muted">Showing ${start}–${end} of ${data.total}</span>
      <a class="btn" href="${esc(prevHref)}" aria-disabled="${prevDisabled ? "true" : "false"}">Prev</a>
      <a class="btn" href="${esc(nextHref)}" aria-disabled="${nextDisabled ? "true" : "false"}">Next</a>
    </div>`;
}

export const jobsScript = `
(function(){
  var meta=document.querySelector('meta[name="job-radar-csrf"]');
  var csrf=meta?meta.getAttribute('content'):'';
  document.querySelectorAll('.job-manual-contact').forEach(function(button){
    button.addEventListener('click',async function(){
      var method=window.prompt('How did you contact them? Enter email, linkedin, phone, or other.','linkedin');
      if(method===null)return;
      method=method.trim().toLowerCase();
      if(['email','linkedin','phone','other'].indexOf(method)<0){
        window.alert('Enter email, linkedin, phone, or other.');
        return;
      }
      var date=window.prompt('Contact date (YYYY-MM-DD)',new Date().toISOString().slice(0,10));
      if(date===null)return;
      var contactedAt=Date.parse(date+'T12:00:00');
      if(!Number.isFinite(contactedAt)){
        window.alert('Enter a valid date in YYYY-MM-DD format.');
        return;
      }
      var note=window.prompt('Optional note (leave blank if none)','');
      if(note===null)return;
      button.disabled=true;
      try{
        var response=await fetch('/dashboard/api/jobs/manual-contact',{
          method:'POST',
          headers:{'content-type':'application/json','x-csrf-token':csrf},
          body:JSON.stringify({
            company:button.getAttribute('data-company'),
            jobId:button.getAttribute('data-job-id'),
            method:method,
            contactedAt:contactedAt,
            note:note.trim()||null
          }),
          credentials:'same-origin'
        });
        var data=await response.json().catch(function(){return {error:'Unexpected response'};});
        if(!response.ok)throw new Error(data.error||'Could not save manual contact');
        window.location.reload();
      }catch(error){
        window.alert(error instanceof Error?error.message:'Could not save manual contact');
        button.disabled=false;
      }
    });
  });
})();`;

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

export function renderContacts(rows: ContactRow[]): string {
  const chip = (f: string, label: string) =>
    `<button class="chip" data-filter="${f}" aria-pressed="false">${esc(label)}</button>`;
  const disabledChip = (label: string) =>
    `<button class="chip" disabled title="Not available — no data stored yet">${esc(label)}</button>`;

  const body = rows
    .map((c) => {
      const hasEmail = Boolean(c.contactEmail);
      const verified = c.contactEmailStatus === "valid" || c.contactEmailStatus === "user_verified";
      const missingLeader = c.contactName ? 0 : 1;
      const execFallback = c.isExecutiveFallback ? 1 : 0;
      const missingEmail = c.contactName && !hasEmail ? 1 : 0;
      const unverified = hasEmail && !verified ? 1 : 0;
      const eligible = c.outreachEligible ? 1 : 0;
      const blocked = c.outreachEligible ? 0 : 1;
      return `<tr data-name="${esc(c.company)}"
        data-missingleader="${missingLeader}"
        data-execfallback="${execFallback}"
        data-missingemail="${missingEmail}"
        data-unverified="${unverified}"
        data-verified="${verified ? 1 : 0}"
        data-eligible="${eligible}"
        data-blocked="${blocked}">
        <td data-label="Company"><a href="/dashboard/companies/${encodeURIComponent(c.key)}">${esc(c.company)}</a></td>
        <td data-label="Contact">${c.contactName ? esc(c.contactName) : '<span class="muted">— none</span>'}${c.isExecutiveFallback ? ' <span class="badge badge-missing">fallback</span>' : ""}</td>
        <td data-label="Title">${dash(c.contactTitle)}</td>
        <td data-label="Email status">${emailBadge(c.contactEmailStatus, hasEmail)}</td>
        <td data-label="Outreach">${c.outreachEligible ? '<span class="badge badge-green">eligible</span>' : '<span class="badge badge-missing">blocked</span>'}</td>
        <td data-label="Source">${esc(c.contactSource)}</td>
        <td data-label="Action"><a class="btn" href="/dashboard/companies/${encodeURIComponent(c.key)}">Edit</a></td>
      </tr>`;
    })
    .join("");

  return `
    <div class="controls">
      <input type="search" id="q" placeholder="Search company…" aria-label="Search company">
      ${chip("missingleader", "Missing leader")}${chip("execfallback", "Executive fallback")}
      ${chip("missingemail", "Missing email")}${chip("unverified", "Unverified")}
      ${chip("verified", "Verified")}${chip("eligible", "Eligible")}${chip("blocked", "Blocked")}
      ${disabledChip("Stale identity")}${disabledChip("Conflicting evidence")}
      <span class="muted mono" id="count">${rows.length} shown</span>
    </div>
    <div class="tablewrap"><table>
      <thead><tr><th>Company</th><th>Contact</th><th>Title</th><th>Email status</th><th>Outreach</th><th>Source</th><th>Action</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>
    <div class="disabled-note">"Stale identity" and "Conflicting evidence" filters are unavailable because no last-verification-date or conflict data is stored yet.</div>`;
}

// ---------------------------------------------------------------------------
// Reliability
// ---------------------------------------------------------------------------

export function renderReliability(data: IncidentsData): string {
  const feedRows = data.feedFailuresByProvider
    .map((f) => {
      const companies = f.companies.join(", ");
      const truncated = companies.length > 200 ? `${companies.slice(0, 200)}…` : companies;
      return `<tr>
        <td data-label="Provider">${esc(f.provider)}</td>
        <td data-label="Count"><span class="badge badge-red">${f.count}</span></td>
        <td data-label="Companies" class="mono">${esc(truncated)}</td>
      </tr>`;
    })
    .join("");

  const feedCard = `
    <div class="card"><h2>Feed failures by provider</h2>
      ${
        data.feedFailuresByProvider.length === 0
          ? `<p class="empty-good">✓ No feed failures.</p>`
          : `<div class="tablewrap"><table>
               <thead><tr><th>Provider</th><th>Count</th><th>Companies</th></tr></thead>
               <tbody>${feedRows}</tbody>
             </table></div>`
      }
    </div>`;

  const watchRows = data.watchlistFailures
    .map(
      (w) => `<tr>
        <td data-label="Name">${esc(w.name)}</td>
        <td class="num" data-label="Failures">${w.consecutiveFailures}</td>
        <td data-label="Last error" class="mono">${dash(w.lastError)}</td>
      </tr>`,
    )
    .join("");

  const watchCard = `
    <div class="card"><h2>Watchlist page failures</h2>
      ${
        data.watchlistFailures.length === 0
          ? `<p class="empty-good">✓ No watchlist page failures.</p>`
          : `<div class="tablewrap"><table>
               <thead><tr><th>Name</th><th class="num">Failures</th><th>Last error</th></tr></thead>
               <tbody>${watchRows}</tbody>
             </table></div>`
      }
    </div>`;

  const covStatusBadge = (status: string): string => {
    if (status === "open") return `<span class="badge badge-amber">open</span>`;
    if (status === "resolved") return `<span class="badge badge-green">resolved</span>`;
    return `<span class="badge badge-missing">${esc(status)}</span>`;
  };

  const incidentRows = data.coverageIncidents
    .map(
      (r) => `<tr>
        <td data-label="Source">${esc(str(r.source_type))} / ${esc(str(r.source_name))}</td>
        <td data-label="Status">${covStatusBadge(str(r.status))}</td>
        <td data-label="Reason">${dash(r.reason)}</td>
        <td class="num" data-label="Baseline">${esc(str(r.baseline_count))}</td>
        <td class="num" data-label="Observed">${esc(str(r.observed_count))}</td>
        <td data-label="Last detected">${fmtTime(Number(r.last_detected_at) || null)}</td>
      </tr>`,
    )
    .join("");

  const incidentsCard = `
    <div class="card"><h2>Coverage incidents</h2>
      ${
        data.coverageIncidents.length === 0
          ? `<p class="empty-good">✓ No coverage incidents.</p>`
          : `<div class="tablewrap"><table>
               <thead><tr><th>Source</th><th>Status</th><th>Reason</th><th class="num">Baseline</th><th class="num">Observed</th><th>Last detected</th></tr></thead>
               <tbody>${incidentRows}</tbody>
             </table></div>`
      }
    </div>`;

  const deadRows = data.deadLetters
    .map(
      (r) => `<tr>
        <td data-label="Company">${esc(str(r.company))}</td>
        <td data-label="Title">${esc(str(r.title))}</td>
        <td class="num" data-label="Attempts">${esc(str(r.attempts))}</td>
        <td data-label="Last error" class="mono">${dash(r.last_error)}</td>
        <td data-label="Updated">${fmtTime(Number(r.updated_at) || null)}</td>
      </tr>`,
    )
    .join("");

  const deadCard = `
    <div class="card"><h2>Dead-letter alerts</h2>
      ${
        data.deadLetters.length === 0
          ? `<p class="empty-good">✓ No dead-letter alerts.</p>`
          : `<div class="tablewrap"><table>
               <thead><tr><th>Company</th><th>Title</th><th class="num">Attempts</th><th>Last error</th><th>Updated</th></tr></thead>
               <tbody>${deadRows}</tbody>
             </table></div>
             <p class="muted" style="margin-top:8px">These are alerts that failed delivery 12 times.</p>`
      }
    </div>`;

  return `
    <div class="cols">${feedCard}${watchCard}</div>
    <div class="cols" style="margin-top:20px">${incidentsCard}${deadCard}</div>`;
}

// ---------------------------------------------------------------------------
// Outreach
// ---------------------------------------------------------------------------

function outreachStatusBadge(status: string): string {
  if (status === "sent") return `<span class="badge badge-green">${esc(status)}</span>`;
  if (status === "rejected" || status === "failed" || status === "send_failed") {
    return `<span class="badge badge-red">${esc(status)}</span>`;
  }
  if (status === "awaiting_approval") return `<span class="badge badge-amber">${esc(status)}</span>`;
  return `<span class="badge badge-missing">${esc(status || "—")}</span>`;
}

export function renderOutreach(data: {
  rows: Record<string, unknown>[];
  total: number;
  enabled: boolean;
}): string {
  const banner = data.enabled
    ? `<div class="banner ok">Outreach sending is enabled.</div>`
    : `<div class="banner warn">Outreach sending is disabled.</div>`;

  const rows = data.rows
    .map((r) => {
      const emailStatus = r.contact_email_status;
      return `<tr>
        <td data-label="Company">${esc(str(r.company))}</td>
        <td data-label="Role">${esc(str(r.job_title))}</td>
        <td data-label="Status">${outreachStatusBadge(str(r.status))}</td>
        <td data-label="Contact">${dash(r.contact_name)}</td>
        <td data-label="Email status">${
          emailStatus !== undefined && emailStatus !== null
            ? emailBadge(String(emailStatus), true)
            : '<span class="muted">—</span>'
        }</td>
        <td data-label="Updated">${fmtTime(Number(r.updated_at) || null)}</td>
        <td data-label="Action">${
          str(r.follow_up_status) === "awaiting_approval"
            ? `<button class="btn primary" type="button" data-followup-review data-id="${esc(str(r.id))}">Review follow-up</button>`
            : '<span class="muted">—</span>'
        }</td>
      </tr>`;
    })
    .join("");

  return `
    ${banner}
    <div class="disabled-note">This view is read-only. Approving or sending outreach happens only through the existing private Telegram approval link, never from this dashboard.</div>
    <p class="muted mono">${data.total} cases</p>
    ${
      data.rows.length === 0
        ? `<p class="muted">No outreach cases yet.</p>`
        : `<div class="tablewrap"><table>
             <thead><tr><th>Company</th><th>Role</th><th>Status</th><th>Contact</th><th>Email status</th><th>Updated</th><th>Action</th></tr></thead>
             <tbody>${rows}</tbody>
           </table></div>`
    }
    <dialog id="followup-dialog" style="max-width:680px;width:calc(100% - 40px);border:0;border-radius:12px;padding:0">
      <div class="card" style="margin:0">
        <div style="display:flex;justify-content:space-between;gap:16px;align-items:center">
          <h2 style="margin:0">Review follow-up</h2>
          <button class="btn" type="button" id="followup-close">Close</button>
        </div>
        <div id="followup-body" style="margin-top:20px"></div>
      </div>
    </dialog>`;
}

export const outreachScript = `
(function(){
  var csrfMeta=document.querySelector('meta[name="job-radar-csrf"]');
  var csrf=csrfMeta?csrfMeta.getAttribute('content'):'';
  var dialog=document.getElementById('followup-dialog');
  var body=document.getElementById('followup-body');
  if(!dialog||!body)return;
  document.getElementById('followup-close').addEventListener('click',function(){dialog.close();});
  async function request(id,action,method,payload){
    var options={method:method,headers:{},credentials:'same-origin'};
    if(method!=='GET'){
      options.headers={'content-type':'application/json','x-csrf-token':csrf};
      options.body=JSON.stringify(payload||{});
    }
    var response=await fetch('/dashboard/api/outreach/follow-ups/'+encodeURIComponent(id)+'/'+action,options);
    var data=await response.json().catch(function(){return {error:'Unexpected response'};});
    if(!response.ok)throw new Error(data.error||data.message||'Request failed');
    return data;
  }
  function render(view){
    body.innerHTML='';
    var details=document.createElement('p');
    details.className='muted';
    details.textContent=view.company+' — '+view.jobTitle+' · '+(view.contactName||'Hiring leader');
    var subject=document.createElement('input');
    subject.value=view.subject||'';
    subject.maxLength=240;
    subject.setAttribute('aria-label','Follow-up subject');
    subject.style.width='100%';
    var text=document.createElement('textarea');
    text.value=view.text||'';
    text.maxLength=10000;
    text.rows=12;
    text.setAttribute('aria-label','Follow-up body');
    text.style.width='100%';
    var actions=document.createElement('div');
    actions.className='actions';
    var save=document.createElement('button');
    save.type='button';save.className='btn';save.textContent='Save changes';
    var approve=document.createElement('button');
    approve.type='button';approve.className='btn primary';approve.textContent='Approve and send';
    approve.disabled=!view.canApprove;
    var dismiss=document.createElement('button');
    dismiss.type='button';dismiss.className='btn';dismiss.textContent='Dismiss';
    dismiss.disabled=!view.canReject;
    var status=document.createElement('span');
    status.className='form-status';status.setAttribute('role','status');
    actions.append(save,approve,dismiss,status);
    body.append(details,subject,text,actions);
    save.addEventListener('click',async function(){
      status.textContent='Saving…';
      try{view=await request(view.id,'draft','PUT',{subject:subject.value,text:text.value});render(view);}
      catch(error){status.textContent=error instanceof Error?error.message:'Save failed';}
    });
    approve.addEventListener('click',async function(){
      if(!window.confirm('Send this follow-up email now?'))return;
      status.textContent='Sending…';approve.disabled=true;
      try{var result=await request(view.id,'approve','POST',{revision:view.draftRevision});status.textContent=result.message;setTimeout(function(){window.location.reload();},600);}
      catch(error){status.textContent=error instanceof Error?error.message:'Send failed';approve.disabled=false;}
    });
    dismiss.addEventListener('click',async function(){
      if(!window.confirm('Dismiss this follow-up without sending?'))return;
      status.textContent='Dismissing…';dismiss.disabled=true;
      try{var result=await request(view.id,'reject','POST',{revision:view.draftRevision});status.textContent=result.message;setTimeout(function(){window.location.reload();},600);}
      catch(error){status.textContent=error instanceof Error?error.message:'Dismiss failed';dismiss.disabled=false;}
    });
  }
  document.querySelectorAll('[data-followup-review]').forEach(function(button){
    button.addEventListener('click',async function(){
      body.textContent='Loading…';dialog.showModal();
      try{render(await request(button.getAttribute('data-id'),'draft','GET'));}
      catch(error){body.textContent=error instanceof Error?error.message:'Could not load follow-up';}
    });
  });
})();`;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function renderSettings(data: SettingsData): string {
  const varsRows = Object.entries(data.vars)
    .map(([k, v]) => `<dt class="config-key">${esc(k).replaceAll("_", "_<wbr>")}</dt><dd>${v === null ? '<span class="muted">—</span>' : esc(v)}</dd>`)
    .join("");

  const config = `
    <div class="card"><h2>Configuration</h2>
      <dl class="detail-grid">
        ${varsRows}
        <dt>Catalog version</dt><dd class="mono">${esc(data.catalogVersion)}</dd>
        <dt>Watchlist version</dt><dd class="mono">${esc(data.watchlistVersion)}</dd>
        <dt>Outreach sending</dt><dd>${data.outreachEnabled ? "Enabled" : "Disabled"}</dd>
      </dl>
    </div>`;

  const secretRows = data.secrets
    .map(
      (s) => `<tr>
        <td data-label="Name" class="mono">${esc(s.name)}</td>
        <td data-label="Status">${
          s.configured
            ? '<span class="badge badge-green">configured</span>'
            : '<span class="badge badge-red">not configured</span>'
        }</td>
      </tr>`,
    )
    .join("");

  const secrets = `
    <div class="card"><h2>Secrets</h2>
      <div class="tablewrap"><table>
        <thead><tr><th>Name</th><th>Status</th></tr></thead>
        <tbody>${secretRows}</tbody>
      </table></div>
      <p class="muted" style="margin-top:8px">Secret values are never displayed.</p>
    </div>`;

  const flagRows = data.featureFlags
    .map(
      (f) => `<tr>
        <td data-label="Key" class="mono">${esc(f.key)}</td>
        <td data-label="Value" class="mono">${esc(f.value)}</td>
      </tr>`,
    )
    .join("");

  const flags = `
    <div class="card"><h2>Feature flags</h2>
      ${
        data.featureFlags.length === 0
          ? `<p class="muted">No feature flags recorded.</p>`
          : `<div class="tablewrap"><table>
               <thead><tr><th>Key</th><th>Value</th></tr></thead>
               <tbody>${flagRows}</tbody>
             </table></div>`
      }
    </div>`;

  const locationOptions = (selected: string) =>
    [
      ["london", "London / UK-compatible"],
      ["new_york_city", "New York City"],
      ["remote_us", "Remote — United States"],
      ["custom", "Custom place or region"],
    ]
      .map(
        ([value, label]) =>
          `<option value="${value}"${selected === value ? " selected" : ""}>${esc(label)}</option>`,
      )
      .join("");
  const locationRows = data.targetLocations
    .map(
      (location) => `
        <div class="location-row form-grid">
          <div class="field"><label>Matching profile</label>
            <select name="kind">${locationOptions(location.kind)}</select></div>
          <div class="field"><label>Display label</label>
            <input name="label" value="${inputValue(location.label)}" maxlength="80" required></div>
          <div class="field custom-location"${location.kind === "custom" ? "" : " hidden"}><label>Text to match in job location</label>
            <input name="matchValue" value="${inputValue(location.matchValue)}" maxlength="80"></div>
          <div class="field"><label>&nbsp;</label><button class="btn secondary remove-location" type="button">Remove</button></div>
        </div>`,
    )
    .join("");
  const locations = `
    <div class="card" style="margin-top:20px"><h2>Target locations</h2>
      <p class="muted">A role is eligible when its ATS location matches any profile below. Global, worldwide, missing, and genuinely ambiguous locations remain eligible to avoid false negatives.</p>
      <form id="target-locations-form">
        <div id="target-location-rows">${locationRows}</div>
        <div class="form-actions">
          <button class="btn secondary" id="add-location" type="button">Add location</button>
          <button class="btn" type="submit">Save locations</button>
        </div>
        <p class="form-status" role="status" aria-live="polite"></p>
      </form>
    </div>`;

  return `
    <div class="cols">${config}${secrets}</div>
    ${locations}
    <div style="margin-top:20px">${flags}</div>
    <div class="disabled-note">Cadence, title matching rules, secrets and feature flags remain source-managed. Employers, contacts, and target locations are editable here in the dashboard.</div>
    <p><a class="btn" href="/dashboard/api/catalog/export">Download catalog backup (JSON)</a></p>`;
}

export const settingsScript = `
(function(){
  var form=document.getElementById('target-locations-form');
  if(!form)return;
  var rows=document.getElementById('target-location-rows');
  var csrfMeta=document.querySelector('meta[name="job-radar-csrf"]');
  var csrf=csrfMeta?csrfMeta.getAttribute('content'):'';
  var labels={london:'London',new_york_city:'New York City',remote_us:'Remote — United States',custom:''};
  function updateRow(row){
    var kind=row.querySelector('[name="kind"]').value;
    var custom=row.querySelector('.custom-location');
    custom.hidden=kind!=='custom';
    custom.querySelector('input').required=kind==='custom';
  }
  function wire(row){
    row.querySelector('[name="kind"]').addEventListener('change',function(){
      var label=row.querySelector('[name="label"]');
      if(!label.value.trim()||Object.values(labels).indexOf(label.value.trim())>=0){
        label.value=labels[this.value]||'';
      }
      updateRow(row);
    });
    row.querySelector('.remove-location').addEventListener('click',function(){
      if(rows.children.length<=1){
        window.alert('Keep at least one target location.');
        return;
      }
      row.remove();
    });
    updateRow(row);
  }
  function createRow(){
    var row=document.createElement('div');
    row.className='location-row form-grid';
    row.innerHTML='<div class="field"><label>Matching profile</label><select name="kind"><option value="london">London / UK-compatible</option><option value="new_york_city">New York City</option><option value="remote_us">Remote — United States</option><option value="custom">Custom place or region</option></select></div><div class="field"><label>Display label</label><input name="label" value="London" maxlength="80" required></div><div class="field custom-location" hidden><label>Text to match in job location</label><input name="matchValue" maxlength="80"></div><div class="field"><label>&nbsp;</label><button class="btn secondary remove-location" type="button">Remove</button></div>';
    rows.appendChild(row);
    wire(row);
  }
  Array.prototype.forEach.call(rows.querySelectorAll('.location-row'),wire);
  document.getElementById('add-location').addEventListener('click',createRow);
  form.addEventListener('submit',async function(event){
    event.preventDefault();
    var status=form.querySelector('.form-status');
    var locations=Array.prototype.map.call(rows.querySelectorAll('.location-row'),function(row){
      var kind=row.querySelector('[name="kind"]').value;
      return {
        kind:kind,
        label:row.querySelector('[name="label"]').value.trim(),
        matchValue:kind==='custom'?row.querySelector('[name="matchValue"]').value.trim():null
      };
    });
    status.textContent='Saving…';
    status.className='form-status';
    form.querySelectorAll('button').forEach(function(button){button.disabled=true;});
    try{
      var response=await fetch('/dashboard/api/settings/locations',{
        method:'PUT',
        headers:{'content-type':'application/json','x-csrf-token':csrf},
        body:JSON.stringify({locations:locations}),
        credentials:'same-origin'
      });
      var data=await response.json().catch(function(){return {error:'Unexpected response'};});
      if(!response.ok)throw new Error(data.error||'Save failed');
      status.textContent='Target locations saved. Future checks use the new list.';
      status.className='form-status success';
    }catch(error){
      status.textContent=error instanceof Error?error.message:'Save failed';
      status.className='form-status error';
    }finally{
      form.querySelectorAll('button').forEach(function(button){button.disabled=false;});
    }
  });
})();`;
