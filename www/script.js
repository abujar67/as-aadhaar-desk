(() => {
  "use strict";

  // Render all canvas-exported text in uppercase without changing stored data.
  if (typeof CanvasRenderingContext2D !== "undefined" &&
      !CanvasRenderingContext2D.prototype.__asUppercaseText) {
    const originalFillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      return originalFillText.call(this, typeof text === "string" ? text.toUpperCase() : text, ...args);
    };
    Object.defineProperty(CanvasRenderingContext2D.prototype, "__asUppercaseText", {
      value: true,
      configurable: false
    });
  }

  const STORAGE_KEYS = {
    ADMIN_PIN: "as_admin_pin",
    STAFF: "as_staff_list",
    CURRENT_STAFF: "as_current_staff",
    ENTRIES: "as_entries",
    AGENTS: "as_agents",
    PAYMENTS: "as_payments",
    SALARY_PAYMENTS: "as_salary_payments",
    INVESTMENTS: "as_business_investments",
    ATTENDANCE: "as_staff_attendance",
    WEEKLY_FUND_EVENTS: "as_weekly_fund_events",
    WEEKLY_CLOSINGS: "as_weekly_closings",
    SYNCED_ENTRY_IDS: "as_synced_entry_ids"
  };

  const D1_API_URL = "/api/app-api";
  const CLOUD_SESSION_KEY = "as_cloud_session";

  // ---------- Storage Helpers ----------
  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }
  const CLOUD_SYNC_PENDING_KEY = "as_cloud_sync_pending";
  const LOGIN_SNAPSHOT_KEY = "as_verified_login_snapshot_v1";
  const CLOUD_SYNC_DATA_KEYS = new Set([
    STORAGE_KEYS.STAFF, STORAGE_KEYS.ENTRIES, STORAGE_KEYS.AGENTS,
    STORAGE_KEYS.PAYMENTS, STORAGE_KEYS.SALARY_PAYMENTS, STORAGE_KEYS.ATTENDANCE,
    STORAGE_KEYS.INVESTMENTS, STORAGE_KEYS.WEEKLY_FUND_EVENTS, STORAGE_KEYS.WEEKLY_CLOSINGS
  ]);
  let cloudAutoSyncTimer = null;
  let cloudAutoSyncInFlight = false;
  let applyingCloudData = false;

  function writeJSON(key, value) {
    if (CLOUD_SYNC_DATA_KEYS.has(key)) localStorage.removeItem(LOGIN_SNAPSHOT_KEY);
    localStorage.setItem(key, JSON.stringify(value));
    if (CLOUD_SYNC_DATA_KEYS.has(key) && !applyingCloudData) queueCloudAutoSync();
  }

  const CLOUD_RETRY_AT_KEY = "as_cloud_sync_retry_at";
  const CLOUD_RETRY_COUNT_KEY = "as_cloud_sync_retry_count";
  function cloudRetryDelay(error) {
    const message = String(error?.message || error || "").toLowerCase();
    const quota = /quota|limit exceeded|too many requests|429|d1.*(read|write)/.test(message);
    const count = Math.min(8, Number(localStorage.getItem(CLOUD_RETRY_COUNT_KEY) || 0) + 1);
    localStorage.setItem(CLOUD_RETRY_COUNT_KEY, String(count));
    // Avoid hammering D1 after a daily quota or service failure.
    return quota ? 15 * 60000 : Math.min(15 * 60000, 15000 * Math.pow(2, count - 1));
  }

  function queueCloudAutoSync(delay = 1400) {
    if (!sessionStorage.getItem(CLOUD_SESSION_KEY)) return;
    localStorage.setItem(CLOUD_SYNC_PENDING_KEY, "1");
    renderAdminCloudSyncStatus();
    if (!navigator.onLine) return;
    const wait = Math.max(delay, Number(localStorage.getItem(CLOUD_RETRY_AT_KEY) || 0) - Date.now(), 0);
    if (cloudAutoSyncTimer) window.clearTimeout(cloudAutoSyncTimer);
    cloudAutoSyncTimer = window.setTimeout(() => {
      cloudAutoSyncTimer = null;
      runCloudAutoSync();
    }, wait);
  }

  async function runCloudAutoSync() {
    if (cloudAutoSyncInFlight || localStorage.getItem(CLOUD_SYNC_PENDING_KEY) !== "1") return;
    if (!navigator.onLine || !sessionStorage.getItem(CLOUD_SESSION_KEY)) return;
    const retryAt = Number(localStorage.getItem(CLOUD_RETRY_AT_KEY) || 0);
    if (retryAt > Date.now()) { queueCloudAutoSync(retryAt - Date.now()); return; }
    cloudAutoSyncInFlight = true;
    try {
      await syncAppData({ silent: true });
      localStorage.removeItem(CLOUD_SYNC_PENDING_KEY);
      localStorage.removeItem(CLOUD_RETRY_AT_KEY);
      localStorage.removeItem(CLOUD_RETRY_COUNT_KEY);
      renderAdminCloudSyncStatus();
    } catch (error) {
      console.warn("Automatic cloud sync is pending:", error);
      localStorage.setItem(CLOUD_SYNC_PENDING_KEY, "1");
      const delay = cloudRetryDelay(error);
      localStorage.setItem(CLOUD_RETRY_AT_KEY, String(Date.now() + delay));
      renderAdminCloudSyncStatus();
    } finally {
      cloudAutoSyncInFlight = false;
    }
    if (localStorage.getItem(CLOUD_SYNC_PENDING_KEY) === "1" && navigator.onLine &&
        sessionStorage.getItem(CLOUD_SESSION_KEY)) queueCloudAutoSync(1000);
  }

  const PERFORMANCE_STORAGE_KEY = "as_performance_metrics_v1";
  const performanceSession = { apiCalls: 0, lastApiMs: 0, history: [] };

  function readPerformanceHistory() {
    try {
      const saved = JSON.parse(localStorage.getItem(PERFORMANCE_STORAGE_KEY) || "[]");
      return Array.isArray(saved) ? saved.slice(-20) : [];
    } catch (_error) { return []; }
  }

  function savePerformanceRecord(action, durationMs, ok) {
    const record = { action: String(action || "API"), durationMs: Math.round(durationMs), ok: Boolean(ok), at: new Date().toISOString() };
    performanceSession.apiCalls += 1;
    performanceSession.lastApiMs = record.durationMs;
    performanceSession.history = [...readPerformanceHistory(), record].slice(-20);
    try { localStorage.setItem(PERFORMANCE_STORAGE_KEY, JSON.stringify(performanceSession.history)); } catch (_error) {}
    if (document.getElementById("adminTabSettings")?.querySelector('[data-settings-panel="performance"]:not(.hidden)')) renderPerformanceMonitor();
  }

  function renderPerformanceMonitor() {
    const nav = performance.getEntriesByType("navigation")[0];
    const appLoad = nav ? Math.max(0, nav.domContentLoadedEventEnd - nav.startTime) : 0;
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const history = readPerformanceHistory();
    const latest = history[history.length - 1];
    const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
    setText("perfAppLoad", appLoad ? (appLoad / 1000).toFixed(2) : "—");
    setText("perfApiTime", latest ? (latest.durationMs / 1000).toFixed(2) : "—");
    setText("perfApiCalls", String(performanceSession.apiCalls));
    setText("perfEntryCount", String(Array.isArray(entries) ? entries.length : 0));
    renderPerformanceExtras();
    const host = document.getElementById("perfApiHistory");
    if (host) host.innerHTML = history.length ? history.slice().reverse().map(item => {
      const time = new Date(item.at);
      const label = time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      return '<div class="performance-history-row"><span><strong>' + escapeHtml(item.action) + '</strong><small>' + escapeHtml(label) + '</small></span><b class="' + (item.ok ? "is-good" : "is-error") + '">' + (item.durationMs / 1000).toFixed(2) + 's</b></div>';
    }).join("") : '<p>No cloud API measurements yet.</p>';
  }


  const PERFORMANCE_PAGE_KEY = "as_performance_pages_v1";
  const PERFORMANCE_ERROR_KEY = "as_performance_errors_v1";
  function readPerfList(key, limit=30) {
    try { const value=JSON.parse(localStorage.getItem(key)||"[]"); return Array.isArray(value)?value.slice(-limit):[]; } catch(_e){return [];}
  }
  function writePerfList(key, rows, limit=30) {
    try { localStorage.setItem(key,JSON.stringify(rows.slice(-limit))); } catch(_e){}
  }
  function recordPerfPage(page, ms) {
    const rows=readPerfList(PERFORMANCE_PAGE_KEY,30);
    rows.push({page:String(page||"page"),ms:Math.round(ms),at:new Date().toISOString()});
    writePerfList(PERFORMANCE_PAGE_KEY,rows,30);
    if(document.querySelector('[data-settings-panel="performance"]:not(.hidden)')) renderPerformanceExtras();
  }
  function recordPerfError(message, source) {
    const rows=readPerfList(PERFORMANCE_ERROR_KEY,30);
    rows.push({message:String(message||"Browser error").slice(0,240),source:String(source||"").slice(0,120),at:new Date().toISOString()});
    writePerfList(PERFORMANCE_ERROR_KEY,rows,30);
  }
  function renderPerformanceExtras() {
    const put=(id,html)=>{const el=document.getElementById(id);if(el)el.innerHTML=html;};
    const pages=readPerfList(PERFORMANCE_PAGE_KEY,30);
    put("perfPageSpeed",pages.length?pages.slice().reverse().slice(0,8).map(x=>'<div class="performance-history-row"><span><strong>'+escapeHtml(x.page)+'</strong><small>'+escapeHtml(new Date(x.at).toLocaleTimeString())+'</small></span><b>'+x.ms+' ms</b></div>').join(""):'<p>Open Dashboard, Entry, View, Pay or Associate to measure page response.</p>');
    const apis=readPerformanceHistory(), last=apis[apis.length-1];
    put("perfCloudHealth",last?'<strong class="'+(last.ok?'is-good':'is-error')+'">'+(last.ok?'● Last request successful':'● Last request failed')+'</strong><span> '+(last.durationMs/1000).toFixed(2)+'s · '+escapeHtml(last.action)+'</span>':'No cloud request observed in this session.');
    const keys=Object.keys(STORAGE_KEYS||{}), stats=[];
    keys.forEach(k=>{try{const val=readJSON(STORAGE_KEYS[k],null);if(Array.isArray(val))stats.push([k,val.length]);else if(val&&typeof val==='object')stats.push([k,Object.keys(val).length]);}catch(_e){}});
    put("perfDatabaseStats",stats.length?stats.slice(0,12).map(x=>'<div><small>'+escapeHtml(x[0])+'</small><strong>'+x[1]+'</strong></div>').join(""):'<p>Local data statistics unavailable.</p>');
    const errors=readPerfList(PERFORMANCE_ERROR_KEY,30);
    put("perfErrorMonitor",errors.length?errors.slice().reverse().slice(0,8).map(x=>'<div class="performance-history-row"><span><strong>'+escapeHtml(x.message)+'</strong><small>'+escapeHtml(new Date(x.at).toLocaleString())+'</small></span><b class="is-error">ERROR</b></div>').join(""):'<p>No browser errors captured.</p>');
    const graph=apis.slice(-12), max=Math.max(1,...graph.map(x=>x.durationMs||0));
    put("perfSpeedGraph",graph.length?'<div class="performance-bars">'+graph.map(x=>'<div class="performance-bar-col" title="'+escapeHtml(x.action)+' · '+x.durationMs+'ms"><i style="height:'+Math.max(5,Math.round((x.durationMs/max)*100))+'%"></i><small>'+escapeHtml(String(x.action).slice(0,8))+'</small></div>').join("")+'</div><small>Recent Cloud API duration (relative scale)</small>':'<p>No API timings recorded yet.</p>');
    let storageHtml='<div><small>Local app storage</small><strong>'+Math.round((new Blob(Object.keys(localStorage).map(k=>localStorage.getItem(k)||"")).size)/1024)+' KB</strong></div>';
    if(navigator.storage&&navigator.storage.estimate){navigator.storage.estimate().then(x=>{const host=document.getElementById("perfStorageMonitor");if(host)host.innerHTML=storageHtml+'<div><small>Browser quota used</small><strong>'+((x.usage||0)/1048576).toFixed(2)+' MB</strong></div><div><small>Browser quota</small><strong>'+((x.quota||0)/1048576).toFixed(1)+' MB</strong></div>';}).catch(()=>{});}
    put("perfStorageMonitor",storageHtml+'<div><small>Browser quota</small><strong>Checking…</strong></div>');
  }

  async function generateSystemHealthReport() {
    const overall=document.getElementById("systemHealthOverall");
    const checks=document.getElementById("systemHealthChecks");
    const stamp=document.getElementById("systemHealthTimestamp");
    if(!overall||!checks)return;
    overall.textContent="Checking system…";
    const rows=[];
    const add=(name,status,detail)=>rows.push({name,status,detail});
    add("App Interface","PASS","Core page is running in this browser.");
    add("Internet Connection",navigator.onLine?"PASS":"WARN",navigator.onLine?"Browser reports online.":"Device is currently offline.");
    const api=readPerformanceHistory(), latest=api[api.length-1];
    add("Cloud API",!navigator.onLine?"WARN":!latest?"PENDING":latest.ok?"PASS":"WARN",!latest?"No recent Cloud API result is available yet.":(latest.ok?"Last observed request succeeded. ":"Last observed request failed. ")+(latest.durationMs/1000).toFixed(2)+"s · "+latest.action);
    let parseIssues=0,checkedKeys=0;
    Object.keys(STORAGE_KEYS||{}).forEach(k=>{checkedKeys++;try{const raw=localStorage.getItem(STORAGE_KEYS[k]);if(raw!==null)JSON.parse(raw);}catch(_e){parseIssues++;}});
    add("Local Data Cache",parseIssues?"WARN":"PASS",checkedKeys+" storage categories checked; "+parseIssues+" invalid JSON value(s).");
    const errors=readPerfList(PERFORMANCE_ERROR_KEY,30);
    add("Browser Error Log",errors.length?"WARN":"PASS",errors.length?errors.length+" captured browser error(s) in local history.":"No captured browser errors in local history.");
    let storageDetail="Browser storage estimate unavailable.",storageStatus="PENDING",usagePercent=null;
    try{
      if(navigator.storage&&navigator.storage.estimate){
        const est=await navigator.storage.estimate();
        const used=est.usage||0,quota=est.quota||0,ratio=quota?used/quota:0;
        usagePercent=quota?Math.min(100,Math.ceil(ratio*100)):null;
        storageStatus=usagePercent===null?"PENDING":usagePercent>=70?"WARN":"PASS";
        storageDetail="Browser storage used "+(used/1048576).toFixed(2)+" MB of "+(quota/1048576).toFixed(1)+" MB.";
      }
    }catch(_e){storageStatus="WARN";storageDetail="Could not read browser storage estimate.";}
    add("Browser Storage",storageStatus,storageDetail);
    const bad=rows.filter(x=>x.status==="WARN").length,pending=rows.filter(x=>x.status==="PENDING").length;
    overall.className="system-health-overall "+(bad?"health-warn":pending?"health-pending":"health-good");
    overall.textContent=bad?"ATTENTION REQUIRED · "+bad+" item(s)":pending?"PARTIAL REPORT · "+pending+" check(s) pending":"SYSTEM CHECK LOOKS GOOD";
    checks.innerHTML=rows.map(x=>'<div class="system-health-row"><span><strong>'+escapeHtml(x.name)+'</strong><small>'+escapeHtml(x.detail)+'</small></span><b class="'+(x.status==="PASS"?"is-good":x.status==="WARN"?"is-error":"health-pending-text")+'">'+x.status+'</b></div>').join("");
    const usageColor=p=>p<=40?"#16a34a":p<=69?"#2563eb":p<=89?"#eab308":"#dc2626";
    checks.insertAdjacentHTML("beforeend",'<div id="providerUsageMonitor" class="system-health-row" style="display:block">Cloudflare usage: checking…</div>');
    const usageHost=document.getElementById("providerUsageMonitor");
    try{
      const res=await fetch("/api/usage-monitor",{method:"POST",headers:{Authorization:"Bearer "+sessionStorage.getItem(CLOUD_SESSION_KEY)}});
      const usage=await res.json();
      if(!res.ok||!usage.success)throw new Error("Unavailable");
      if(!usage.configured)usageHost.textContent="Cloudflare usage: API credentials not configured.";
      else usageHost.innerHTML='<strong>Cloudflare · Account-wide UTC day</strong>'+usage.metrics.map(m=>{const p=m.limit>0?Math.ceil(100*m.used/m.limit):0;const status=p>=90?'CRITICAL WARNING':p>=70?'WARNING':'';return '<div style="margin:10px 0"><small>'+escapeHtml(m.name)+'</small><strong style="display:block;color:'+usageColor(p)+'">'+Number(m.used).toLocaleString()+' / '+Number(m.limit).toLocaleString()+' · '+p+'%</strong>'+(status?'<strong role="alert" style="display:block;color:'+usageColor(p)+'">'+status+(p>=90?' · D1 limit nearly exhausted. Entry may remain Pending Cloud Sync.':' · Monitor remaining quota.')+'</strong>':'')+'<div style="height:8px;background:#555;border-radius:8px;overflow:hidden"><div style="height:100%;width:'+Math.min(100,p)+'%;background:'+usageColor(p)+'"></div></div></div>';}).join("")+(usage.unavailable||[]).map(s=>'<small style="display:block">'+escapeHtml(s)+'</small>').join('')+'<small>Provider analytics may be delayed.</small>';
    }catch{usageHost.textContent="Cloudflare usage unavailable; check configuration.";}
    if(stamp)stamp.textContent="Generated: "+new Date().toLocaleString()+" · Device-side diagnostics only.";
  }
  // Extra monitor panels are rendered alongside the core measurements.
  function snapshotScope(profile) {
    return JSON.stringify([profile?.role || "", profile?.id || "", profile?.bankName || "", profile?.branchName || ""]);
  }

  function snapshotIsCurrent(profile, revision) {
    if (!revision || localStorage.getItem(CLOUD_SYNC_PENDING_KEY) === "1") return false;
    const saved = readJSON(LOGIN_SNAPSHOT_KEY, null);
    return !!saved && saved.scope === snapshotScope(profile) && saved.revision === revision &&
      Array.isArray(readJSON(STORAGE_KEYS.STAFF, null)) &&
      Array.isArray(readJSON(STORAGE_KEYS.ENTRIES, null)) &&
      Array.isArray(readJSON(STORAGE_KEYS.PAYMENTS, null)) &&
      !!readJSON(STORAGE_KEYS.AGENTS, null);
  }

  function rememberVerifiedSnapshot(profile, revision, remote, merged) {
    if (!revision || localStorage.getItem(CLOUD_SYNC_PENDING_KEY) === "1") return;
    function canonical(value) {
      if (Array.isArray(value)) return value.map(canonical);
      if (value && typeof value === "object") return Object.fromEntries(
        Object.keys(value).sort().map(key => [key, canonical(value[key])])
      );
      return value;
    }
    const stable = value => JSON.stringify(canonical(value));
    const rows = list => (Array.isArray(list) ? list : []).map(stable).sort();
    const names = ["staff","entries","payments"];
    if (profile.role === "ADMIN") names.push("salaryPayments","attendance","investments","weeklyFundEvents","weeklyClosings");
    if (names.some(name => stable(rows(remote[name])) !== stable(rows(merged[name])))) return;
    if (stable(remote.agents || {}) !== stable(merged.agents || {})) return;
    localStorage.setItem(LOGIN_SNAPSHOT_KEY, JSON.stringify({ scope: snapshotScope(profile), revision }));
  }

  async function getSnapshotRevision() {
    try {
      const result = await callCloudApi("dataRevision", {});
      return typeof result.revision === "string" ? result.revision : null;
    } catch (_) {
      return null;
    }
  }

  async function loadCloudPages() {
    const names = ["staff","entries","agents","payments","salaryPayments","attendance","investments","weeklyFundEvents","weeklyClosings","dailyClosings"];
    const data = { version: 3, syncedAt: new Date().toISOString() };
    let index = 0;
    async function readPages(name, range = "") {
      const list = [];
      let after = "";
      do {
        const page = await callCloudApi("loadPage", { collection: name, after, ...(range ? { range } : {}) });
        if (!Array.isArray(page.rows)) throw new Error("Invalid D1 data page.");
        list.push(...page.rows);
        if (page.next && page.next === after) throw new Error("D1 pagination did not advance.");
        after = page.next || "";
      } while (after);
      return list;
    }
    async function worker() {
      while (index < names.length) {
        const name = names[index++];
        let list;
        if (name === "entries") {
          const plan = await callCloudApi("loadPagePlan", {});
          if (!Array.isArray(plan.ranges) || !plan.ranges.length) throw new Error("Invalid D1 page plan.");
          list = (await Promise.all(plan.ranges.map(range => readPages(name, range)))).flat();
        } else {
          list = await readPages(name);
        }
        if (name === "agents") {
          data.agents = {};
          for (const row of list) {
            const value = { ...row.value };
            const key = String(value.id || row.id);
            delete value.id;
            data.agents[key] = value;
          }
        } else data[name] = list.map(row => row.value);
      }
    }
    await Promise.all([worker(), worker(), worker(), worker(), worker()]);
    return data;
  }

  async function callCloudApi(action, data, credentials = {}) {
    if (action === "load" || action === "adminLoad") {
      return { success: true, data: await loadCloudPages() };
    }
    const sessionToken = sessionStorage.getItem(CLOUD_SESSION_KEY);
    if (action !== "login" && action !== "logout" && !sessionToken) {
      throw new Error("Please log in again to access shared data.");
    }
    const apiStartedAt = performance.now();
    let response;
    try {
      response = await fetch(D1_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(sessionToken ? { "Authorization": "Bearer " + sessionToken } : {})
        },
        body: JSON.stringify({
          action,
          sessionToken,
          data,
          ...(action === "login" ? { pin: credentials.pin } : {})
        })
      });
      savePerformanceRecord(action, performance.now() - apiStartedAt, response.ok);
    } catch (apiError) {
      savePerformanceRecord(action, performance.now() - apiStartedAt, false);
      throw apiError;
    }
    let result;
    try { result = await response.json(); }
    catch (_) { throw new Error("D1 service returned an unreadable response."); }
    if (!response.ok || !result || result.success !== true) {
      throw new Error(result && result.message ? result.message : "D1 service rejected the request (HTTP " + response.status + ").");
    }
    return result;
  }

  function reportCloudSyncError(error) {
    const message = String(error && error.message ? error.message : error || "Unknown cloud sync error").slice(0, 500);
    console.warn("D1 cloud sync error:", message);
  }

  function mergeCloudRecords(remoteRecords, localRecords, keyFor) {
    const merged = new Map();
    [...(Array.isArray(localRecords) ? localRecords : []), ...(Array.isArray(remoteRecords) ? remoteRecords : [])]
      .forEach((record) => {
        const key = keyFor(record);
        if (key) merged.set(key, record);
      });
    return Array.from(merged.values());
  }

  function applyCloudData(remoteData, profile) {
    const localEntries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const localPayments = readJSON(STORAGE_KEYS.PAYMENTS, []);
    const localSalaryPayments = readJSON(STORAGE_KEYS.SALARY_PAYMENTS, []);
    const localAttendance = readJSON(STORAGE_KEYS.ATTENDANCE, []);
    const localInvestments = readJSON(STORAGE_KEYS.INVESTMENTS, []);
    const localWeeklyFundEvents = readJSON(STORAGE_KEYS.WEEKLY_FUND_EVENTS, []);
    const localWeeklyClosings = readJSON(STORAGE_KEYS.WEEKLY_CLOSINGS, []);
    const localAgents = readJSON(STORAGE_KEYS.AGENTS, {});

    // The cloud is authoritative for shared master lists. This makes Admin
    // additions, edits and removals appear on every logged-in device.
    const staffSource = Array.isArray(remoteData.staff) ? remoteData.staff : readJSON(STORAGE_KEYS.STAFF, []);
    const staff = staffSource.map(({ pin, ...member }) => member);
    const pendingLocal = localStorage.getItem(CLOUD_SYNC_PENDING_KEY) === "1";
    let entries = Array.isArray(remoteData.entries) && !pendingLocal ? remoteData.entries : mergeCloudRecords(remoteData.entries, localEntries, (item) => String(item.id || ""));
    let payments = mergeCloudRecords(remoteData.payments, localPayments, (item) => String(item.id || ""));
    let salaryPayments = mergeCloudRecords(remoteData.salaryPayments, localSalaryPayments, (item) => String(item.id || ""));
    let attendance = mergeCloudRecords(remoteData.attendance, localAttendance, (item) => String(item.id || ""));
    // Financial/admin-only collections are merged only on Admin devices.
    // Staff refreshes must never overwrite or receive these private datasets.
    let investments = profile && profile.role === "ADMIN"
      ? mergeCloudRecords(remoteData.investments, localInvestments, (item) => String(item.id || ""))
      : localInvestments;
    let weeklyFundEvents = profile && profile.role === "ADMIN"
      ? mergeCloudRecords(remoteData.weeklyFundEvents, localWeeklyFundEvents, (item) => String(item.id || ""))
      : localWeeklyFundEvents;
    let weeklyClosings = profile && profile.role === "ADMIN"
      ? mergeCloudRecords(remoteData.weeklyClosings, localWeeklyClosings, (item) => String(item.id || ""))
      : localWeeklyClosings;

    if (profile && profile.role !== "ADMIN") {
      const belongsToProfile = (item) =>
        String(item.staffId || "") === String(profile.id || "") ||
        normalizeMobileNumber(item.staffMobileNumber || "") === normalizeMobileNumber(profile.mobileNumber || "");
      if (profile.role === "STAFF" || profile.role === "OPERATOR" || profile.role === "SUPERVISOR") {
        const sameBank = normalizeKey(profile.bankName || profile.bank || "");
        const sameBranch = normalizeKey(profile.branchName || profile.branch || "");
        const staffProfiles = Array.isArray(staff) ? staff : [];
        const canonicalBranch = (value) => normalizeKey(String(value || "").replace(/[._-]+/g, " ").replace(/\s+branch$/i, "").trim());
        const inSameScope = (item) => {
          let itemBank = item.bankName || item.bank || "";
          let itemBranch = item.branchName || item.branch || "";
          if (!itemBank || !itemBranch) {
            const recordStaffId = String(item.staffId || "").trim().toLowerCase();
            const recordStaffName = normalizeKey(item.staffName || "");
            const owner = staffProfiles.find((member) =>
              String(member.id || "").trim().toLowerCase() === recordStaffId ||
              String(member.customId || "").trim().toLowerCase() === recordStaffId ||
              normalizeMobileNumber(member.mobileNumber || member.id || "") === normalizeMobileNumber(item.staffMobileNumber || item.staffId || "") ||
              (!!recordStaffName && normalizeKey(member.name || "") === recordStaffName)
            );
            if (owner) {
              itemBank = itemBank || owner.bankName || owner.bank || "";
              itemBranch = itemBranch || owner.branchName || owner.branch || "";
            }
          }
          return !!sameBank && !!sameBranch &&
            normalizeKey(itemBank) === sameBank && canonicalBranch(itemBranch) === canonicalBranch(sameBranch);
        };
        // Share every entry type (Associate, Bank, BGL, Expenses) and
        // Associate payments within the exact Bank + Branch, matching the
        // server-side dataForRole_ access policy.
        entries = sameBank && sameBranch ? entries.filter(inSameScope) : [];
        payments = sameBank && sameBranch ? payments.filter(inSameScope) : [];
        salaryPayments = [];
        attendance = [];
      } else {
        salaryPayments = [];
        attendance = [];
        payments = [];
      }
    }

    const agents = remoteData.agents && typeof remoteData.agents === "object" && !Array.isArray(remoteData.agents)
      ? remoteData.agents
      : localAgents;

    applyingCloudData = true;
    try {
      writeJSON(STORAGE_KEYS.STAFF, staff);
      writeJSON(STORAGE_KEYS.ENTRIES, entries);
      writeJSON(STORAGE_KEYS.AGENTS, agents);
      writeJSON(STORAGE_KEYS.PAYMENTS, payments);
      writeJSON(STORAGE_KEYS.SALARY_PAYMENTS, salaryPayments);
      writeJSON(STORAGE_KEYS.ATTENDANCE, attendance);
      if (profile && profile.role === "ADMIN") {
        writeJSON(STORAGE_KEYS.INVESTMENTS, investments);
        writeJSON(STORAGE_KEYS.WEEKLY_FUND_EVENTS, weeklyFundEvents);
        writeJSON(STORAGE_KEYS.WEEKLY_CLOSINGS, weeklyClosings);
      }
      writeJSON(STORAGE_KEYS.SYNCED_ENTRY_IDS, entries.map((entry) => entry.id));
    } finally {
      applyingCloudData = false;
    }
    return { staff, entries, agents, payments, salaryPayments, attendance, investments, weeklyFundEvents, weeklyClosings };
  }

  function downloadBglSlip(entryId) {
    const entry = readJSON(STORAGE_KEYS.ENTRIES, []).find((item) => item.id === entryId && item.type === "bgl");
    const dataUrl = entry && String(entry.slipData || "");
    const match = dataUrl && dataUrl.match(/^data:([^;,]+);base64,([a-z0-9+/=]+)$/i);
    if (!match) {
      showToast("The saved BGL slip is unavailable.", "error");
      return;
    }
    const bytes = Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: match[1] }));
    const link = document.createElement("a");
    link.href = url;
    link.download = entry.slipName || "BGL_Slip";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("BGL slip downloaded.");
  }

  function initDefaults() {
    localStorage.removeItem(STORAGE_KEYS.ADMIN_PIN);
    const storedStaff = readJSON(STORAGE_KEYS.STAFF, null);
    if (!Array.isArray(storedStaff)) {
      writeJSON(STORAGE_KEYS.STAFF, []);
    } else {
      const normalizedStaff = storedStaff.map((staff) => ({
        ...staff,
        id: String(staff.id || uid()),
        mobileNumber: String(staff.mobileNumber || staff.id || "").trim(),
        bankName: String(staff.bankName || staff.bank || "").trim(),
        branchName: String(staff.branchName || staff.branch || "").trim(),
        bank: String(staff.bankName || staff.bank || "").trim(),
        branch: String(staff.branchName || staff.branch || "").trim(),
        photo: String(staff.photo || ""),
        role: ["OPERATOR", "SUPERVISOR"].includes(String(staff.role || "STAFF").toUpperCase())
          ? "STAFF"
          : String(staff.role || "STAFF").toUpperCase()
      }));
      if (JSON.stringify(normalizedStaff) !== JSON.stringify(storedStaff)) {
        writeJSON(STORAGE_KEYS.STAFF, normalizedStaff);
      }
    }
    if (!Array.isArray(readJSON(STORAGE_KEYS.ENTRIES, null))) {
      writeJSON(STORAGE_KEYS.ENTRIES, []);
    }
    if (!readJSON(STORAGE_KEYS.AGENTS, null) || typeof readJSON(STORAGE_KEYS.AGENTS, null) !== "object") {
      writeJSON(STORAGE_KEYS.AGENTS, {});
    }
    if (!Array.isArray(readJSON(STORAGE_KEYS.PAYMENTS, null))) {
      writeJSON(STORAGE_KEYS.PAYMENTS, []);
    }
    if (!Array.isArray(readJSON(STORAGE_KEYS.SALARY_PAYMENTS, null))) {
      writeJSON(STORAGE_KEYS.SALARY_PAYMENTS, []);
    }
    if (!Array.isArray(readJSON(STORAGE_KEYS.INVESTMENTS, null))) writeJSON(STORAGE_KEYS.INVESTMENTS, []);
    if (!Array.isArray(readJSON(STORAGE_KEYS.ATTENDANCE, null))) {
      writeJSON(STORAGE_KEYS.ATTENDANCE, []);
    }
    if (!Array.isArray(readJSON(STORAGE_KEYS.SYNCED_ENTRY_IDS, null))) {
      writeJSON(STORAGE_KEYS.SYNCED_ENTRY_IDS, []);
    }
  }

  // ---------- Utility Helpers ----------
  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizeKey(str) {
    return String(str || "").trim().toLowerCase();
  }

  function normalizeMobileNumber(value) {
    return String(value || "").trim().replace(/[\s()-]/g, "");
  }

  function staffInitials(name) {
    return String(name || "").trim().split(/\s+/).slice(0, 2).map((part) => part.charAt(0)).join("").toUpperCase() || "?";
  }

  function formatMoney(num) {
    const n = Number(num) || 0;
    return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  function todayDateKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function formatDateTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  function uid() {
    return "id_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
  }

  // ---------- Toast & Confirm Modal ----------
  let toastTimer = null;
  let adminUnlocked = false;
  let adminSessionPin = "";
  function showToast(msg, type = "success") {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.className = `toast toast-${type}`;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add("hidden");
    }, 2800);
  }

  let confirmCallback = null;
  function openConfirm(message, onConfirm) {
    document.getElementById("confirmMessage").textContent = message;
    confirmCallback = onConfirm;
    document.getElementById("confirmModal").classList.remove("hidden");
  }

  function closeConfirm() {
    confirmCallback = null;
    document.getElementById("confirmModal").classList.add("hidden");
  }

  // Bind directly after rendering: no delegated click and no inline onclick/CSP dependency.
  function bindEntryActionButtons(container) {
    if (!container) return;
    container.querySelectorAll("button[data-edit-entry], button[data-delete-entry], button[data-download-slip]").forEach((button) => {
      if (button.dataset.entryActionBound === "1") return;
      button.dataset.entryActionBound = "1";
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const id = button.getAttribute("data-edit-entry") || button.getAttribute("data-delete-entry") || button.getAttribute("data-download-slip");
        try {
          if (button.hasAttribute("data-edit-entry")) editEntryRecord(id);
          else if (button.hasAttribute("data-delete-entry")) deleteEntryRecord(id);
          else downloadBglSlip(id);
        } catch (error) {
          console.error("View entry action failed:", error);
          showToast("Action failed: " + (error && error.message ? error.message : "Please try again."), "error");
        }
      });
    });
  }

  // Capture View actions at document level so dynamically rendered cards work
  // even if a parent/container handler prevents normal bubbling.
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target && target.closest("#totalEntriesContainer button[data-edit-entry], #totalEntriesContainer button[data-delete-entry], #agentWiseEntriesContainer button[data-edit-entry], #agentWiseEntriesContainer button[data-delete-entry], #totalEntriesContainer button[data-download-slip], #agentWiseEntriesContainer button[data-download-slip]");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    const id = button.getAttribute("data-edit-entry") || button.getAttribute("data-delete-entry") || button.getAttribute("data-download-slip");
    try {
      if (button.hasAttribute("data-edit-entry")) editEntryRecord(id);
      else if (button.hasAttribute("data-delete-entry")) deleteEntryRecord(id);
      else downloadBglSlip(id);
    } catch (error) {
      console.error("View entry action failed:", error);
      showToast("View action failed: " + (error && error.message ? error.message : "Please try again."), "error");
    }
  }, true);


  
  // Reliable capture-phase handlers for Ledger and Reports export controls.
  // These run before nested admin/report containers can swallow the click.
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const button = target.closest("#printLedgerBtn, #exportLedgerBtn, #printReportBtn, #exportReportBtn, #downloadReportJpgBtn, #downloadReportPdfBtn, #backupJsonBtn, label[for='restoreJsonInput']");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    try {
      switch (button.id || button.getAttribute("for")) {
        case "printLedgerBtn": downloadAdminLedgerPdf(); break;
        case "exportLedgerBtn": exportLedgerCsv(); break;
        case "printReportBtn": printAccountingView("reports"); break;
        case "exportReportBtn": exportReportCsv(); break;
        case "downloadReportJpgBtn":
          exportHtmlCanvas(document.getElementById("tabReports"), `AS_Report_${todayDateKey()}.jpg`, "jpg");
          break;
        case "downloadReportPdfBtn":
          downloadReportPdfDirect().catch((error) => {
            console.error("Entry Report PDF download failed:", error);
            showToast("PDF download failed. " + (error && error.message ? error.message : "Please try again."), "error");
          });
          break;
        case "backupJsonBtn": exportJsonBackup(); break;
        case "restoreJsonInput": {
          const input = document.getElementById("restoreJsonInput");
          if (input) input.click();
          else showToast("Restore JSON input is unavailable.", "error");
          break;
        }
      }
    } catch (error) {
      console.error("Report action failed:", error);
      showToast("Could not complete this action: " + (error && error.message ? error.message : "Please try again."), "error");
    }
  }, true);

  document.addEventListener("change", (event) => {
    const target = event.target instanceof HTMLInputElement ? event.target : null;
    if (!target || target.id !== "restoreJsonInput") return;
    event.stopPropagation();
    event.stopImmediatePropagation();
    restoreJsonBackup(event);
  }, true);

  // Direct PDF download; async work stays in the current app tab.
  document.addEventListener("click", async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target && target.closest("#associateLedgerPrintBtn");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    if (button.dataset.exporting === "1") return;
    button.dataset.exporting = "1";
    button.disabled = true;
    button.textContent = "Preparing PDF...";
    try {
      const panel = document.getElementById("associateLedgerPanel");
      if (!activeAssociateLedgerKey || !panel || panel.classList.contains("hidden")) {
        throw new Error("Please open an Associate Ledger first.");
      }
      await printAssociateLedgerPdf();
    } catch (error) {
      console.error("Associate Ledger PDF export error:", error);
      showToast("PDF export failed: " + (error && error.message ? error.message : "Please try again."), "error");
    } finally {
      button.disabled = false;
      button.textContent = "Download Ledger";
      delete button.dataset.exporting;
    }
  }, true);

  // Robust, early capture handler for the Associate Ledger button.
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target && target.closest("#openAssociateLedgerBtn");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    try {
      const select = document.getElementById("associateLedgerSelect");
      const selected = String(select && select.value || "").trim();
      if (!selected) {
        showToast("Please select an Associate first.", "error");
        return;
      }
      const statsMap = getAgentStatsMap();
      const selectedStats = statsMap[selected] ||
        Object.values(statsMap).find((item) => item &&
          (String(item.key) === selected || normalizeKey(item.name) === normalizeKey(selected)));
      if (!selectedStats) {
        showToast("Selected Associate was not found. Please reopen the Associate list.", "error");
        renderDueTab();
        return;
      }
      activeAssociateLedgerKey = selectedStats.key || selected;
      const panel = document.getElementById("associateLedgerPanel");
      if (!panel) throw new Error("Ledger panel element is missing.");
      panel.classList.remove("hidden");
      panel.removeAttribute("hidden");
      renderAssociateLedger();
      panel.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) {
      console.error("Open Associate Ledger error:", error);
      try { showToast("Ledger error: " + (error && error.message ? error.message : "Unable to open"), "error"); }
      catch (_) { window.alert("Ledger could not open. Please contact Admin."); }
    }
  }, true);

  // Capture waiver-button clicks centrally so nested payment containers cannot swallow them.
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target && target.closest("[data-waive-agent-due], #adminWaiveSelectedBtn");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    const selectedKey = button.id === "adminWaiveSelectedBtn"
      ? (document.getElementById("adminWaiveAssociateSelect")?.value || "")
      : button.getAttribute("data-waive-agent-due");
    if (selectedKey) handleAgentDueWaiver(selectedKey);
  }, true);

  const updateWaiveButtonState = (event) => {
    const target = event.target;
    if (target && (target.id === "adminWaiveAssociateSelect" || target.id === "adminWaiveAmount")) {
      const button = document.getElementById("adminWaiveSelectedBtn");
      const associateSelect = document.getElementById("adminWaiveAssociateSelect");
      const amountField = document.getElementById("adminWaiveAmount");
      if (button) button.disabled = !(associateSelect && associateSelect.value && amountField && Number(amountField.value) > 0);
    }
  };
  document.addEventListener("change", updateWaiveButtonState);
  document.addEventListener("input", updateWaiveButtonState);

  // Download the selected Associate summary or one combined all-Associates PNG.
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target && target.closest("#downloadAssociateSlipBtn");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    downloadAssociateSummarySlip();
  }, true);

  // Capture confirmation clicks at document level so other delegated handlers
  // or nested overlays cannot swallow Confirm/Cancel actions.
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const cancelButton = target.closest("#confirmNoBtn");
    const confirmButton = target.closest("#confirmYesBtn");
    if (!cancelButton && !confirmButton) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    if (cancelButton) {
      closeConfirm();
      return;
    }
    const callback = confirmCallback;
    closeConfirm();
    if (typeof callback === "function") {
      try {
        callback();
      } catch (error) {
        console.error("Confirmation action failed:", error);
        showToast("Action failed. Please try again.", "error");
      }
    }
  }, true);

  // Treat "Munna" as the same Associate as the canonical "Munna P".
  // Migrate old local history and payment references without dropping records.
  function canonicalAssociateName(name) {
    const clean = String(name || "").trim();
    return normalizeKey(clean) === normalizeKey("Munna") ? "Munna P" : clean;
  }

  function migrateMunnaAssociateAlias() {
    const agents = readJSON(STORAGE_KEYS.AGENTS, {});
    const munnaKey = normalizeKey("Munna");
    const canonicalKey = normalizeKey("Munna P");
    const oldProfile = Object.entries(agents).find(([key, value]) =>
      normalizeKey(key) === munnaKey || (value && normalizeKey(value.name) === munnaKey)
    );
    const canonicalProfile = Object.entries(agents).find(([key, value]) =>
      normalizeKey(key) === canonicalKey || (value && normalizeKey(value.name) === canonicalKey)
    );
    let changed = false;
    if (oldProfile) {
      const profile = canonicalProfile ? canonicalProfile[1] : oldProfile[1];
      agents[canonicalKey] = { ...(profile || {}), name: "Munna P", rate: Number.isFinite(Number(profile?.rate)) ? Number(profile.rate) : 200 };
      Object.keys(agents).forEach(key => {
        if (normalizeKey(key) === munnaKey) delete agents[key];
      });
      changed = true;
    }
    if (canonicalProfile && canonicalProfile[1] && canonicalProfile[1].name !== "Munna P") {
      agents[canonicalKey] = { ...agents[canonicalKey], ...canonicalProfile[1], name: "Munna P", rate: canonicalProfile[1].rate ?? 200 };
      changed = true;
    }
    if (changed) writeJSON(STORAGE_KEYS.AGENTS, agents);

    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    let entriesChanged = false;
    const migratedEntries = entries.map(item => {
      if (item && item.type === "agent" && normalizeKey(item.agentName) === munnaKey) {
        entriesChanged = true;
        return { ...item, agentName: "Munna P" };
      }
      return item;
    });
    if (entriesChanged) writeJSON(STORAGE_KEYS.ENTRIES, migratedEntries);

    const payments = readJSON(STORAGE_KEYS.PAYMENTS, []);
    let paymentsChanged = false;
    const migratedPayments = payments.map(item => {
      if (item && (normalizeKey(item.agentName) === munnaKey || normalizeKey(item.agentKey) === munnaKey)) {
        paymentsChanged = true;
        return { ...item, agentName: "Munna P", agentKey: canonicalKey };
      }
      return item;
    });
    if (paymentsChanged) writeJSON(STORAGE_KEYS.PAYMENTS, migratedPayments);
    if (changed || entriesChanged || paymentsChanged) {
      populateAgentDatalist();
      refreshAllViews();
    }
  }

  // Permanently remove retired placeholder Associates and all linked records.
  function removeRetiredPlaceholderAssociates() {
    const retired = new Set(["XXX", "YYY", "ZZZ"].map(normalizeKey));
    const deleted = new Set(readJSON("as_deleted_associate_keys", []).map(normalizeKey));
    retired.forEach(key => deleted.add(key));
    writeJSON("as_deleted_associate_keys", [...deleted]);

    const agents = readJSON(STORAGE_KEYS.AGENTS, {});
    const nextAgents = Object.fromEntries(Object.entries(agents).filter(([key, value]) =>
      !retired.has(normalizeKey(key)) && !retired.has(normalizeKey(value && (value.name || value.agentName)))
    ));
    if (Object.keys(nextAgents).length !== Object.keys(agents).length) writeJSON(STORAGE_KEYS.AGENTS, nextAgents);

    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const nextEntries = entries.filter(item =>
      !(item && item.type === "agent" && retired.has(normalizeKey(item.agentName || item.associateName)))
    );
    if (nextEntries.length !== entries.length) writeJSON(STORAGE_KEYS.ENTRIES, nextEntries);

    const payments = readJSON(STORAGE_KEYS.PAYMENTS, []);
    const nextPayments = payments.filter(item =>
      !(item && (retired.has(normalizeKey(item.agentName)) || retired.has(normalizeKey(item.agentKey))))
    );
    if (nextPayments.length !== payments.length) writeJSON(STORAGE_KEYS.PAYMENTS, nextPayments);
  }

  // ---------- Core Calculations ----------
function ensureAgentRegistered(agentName) {
    const cleanName = String(agentName || "").trim();
    if (!cleanName) return false;

    const key = normalizeKey(cleanName);
    const agents = readJSON(STORAGE_KEYS.AGENTS, {});

    return Object.values(agents).some(
        (agent) => agent && normalizeKey(agent.name) === key
    );
}

  function getRegisteredAgentName(agentName) {
    const cleanName = String(agentName || "").trim();
    if (!cleanName) return "";

    const key = normalizeKey(cleanName);
    const agents = readJSON(STORAGE_KEYS.AGENTS, {});

    const registered = Object.values(agents).find(
        (agent) => agent && normalizeKey(agent.name) === key
    );

    return registered ? String(registered.name).trim() : "";
}
  function populateCustomReportAssociateSelect() {
    const select = document.getElementById("customReportAssociateSelect");
    if (!select) return;
    const today = todayDateKey();
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const todayKeys = new Set(entries.filter((entry) => entry.type === "agent" && entry.dateKey === today).map((entry) => normalizeKey(entry.agentName)));
    const agents = readJSON(STORAGE_KEYS.AGENTS, {});
    const namesByKey = new Map();
    Object.values(agents).forEach((agent) => {
      if (agent && String(agent.name || "").trim()) namesByKey.set(normalizeKey(agent.name), String(agent.name).trim());
    });
    entries.forEach((entry) => {
      if (entry.type === "agent" && String(entry.agentName || "").trim() && !["xxx", "yyy", "zzz"].includes(normalizeKey(entry.agentName))) {
        const key = normalizeKey(entry.agentName);
        if (!namesByKey.has(key)) namesByKey.set(key, String(entry.agentName).trim());
      }
    });
    const sorted = [...namesByKey.entries()].sort((a, b) => {
      const activeDiff = Number(todayKeys.has(b[0])) - Number(todayKeys.has(a[0]));
      return activeDiff || a[1].localeCompare(b[1]);
    });
    const current = select.value || "ALL";
    select.innerHTML = '<option value="ALL">All Assoc.</option>' + sorted.map(([key, name]) =>
      '<option value="' + escapeHtml(key) + '">' + (todayKeys.has(key) ? '🟢 ' : '') + escapeHtml(name) + '</option>'
    ).join("");
    if ([...select.options].some((option) => option.value === current)) select.value = current;
  }

  function renderCustomReportAssociateDetails() {
    const select = document.getElementById("customReportAssociateSelect");
    const host = document.getElementById("customReportAssociateDetails");
    if (!select || !host) return;
    const selectedKey = select.value || "ALL";
    if (selectedKey === "ALL") { host.classList.add("hidden"); host.innerHTML = ""; return; }
    const agent = getAgentStatsMap()[selectedKey];
    if (!agent) { host.classList.add("hidden"); host.innerHTML = ""; return; }
    const today = todayDateKey();
    const period = document.getElementById("customReportPeriod")?.value || "today";
    const todayDate = new Date(today + "T12:00:00");
    const weekStart = new Date(todayDate);
    weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
    const monthStart = new Date(todayDate.getFullYear(), todayDate.getMonth(), 1);
    const toKey = (date) => date.getFullYear() + "-" + String(date.getMonth()+1).padStart(2,"0") + "-" + String(date.getDate()).padStart(2,"0");
    const startKey = period === "weekly" ? toKey(weekStart) : period === "monthly" ? toKey(monthStart) : today;
    const inPeriod = (dateKey) => period === "all" || (period === "today" ? dateKey === today : dateKey >= startKey && dateKey <= today);
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []).filter(e => e.type === "agent" && normalizeKey(e.agentName) === selectedKey && inPeriod(String(e.dateKey || "")));
    const rejected = entries.filter(e => String(e.status || "").toLowerCase() === "rejected").length;
    const legacyCount = entries.filter(e => String(e.status || "").toLowerCase() !== "rejected" && isLegacyAssociateEntry(e)).length; const valid = Math.max(0, entries.length - rejected - legacyCount);
    const earned = valid * (Number(agent.rate) || 0);
    const payments = readJSON(STORAGE_KEYS.PAYMENTS, []).filter(p => (p.agentKey || normalizeKey(p.agentName)) === selectedKey && inPeriod(String(p.dateKey || "")));
    const paid = payments.filter(p => p.type !== "waiver").reduce((sum,p) => sum + (Number(p.amount) || 0), 0);
    const waived = payments.filter(p => p.type === "waiver").reduce((sum,p) => sum + (Number(p.waivedAmount) || 0), 0);
    const due = Math.max(0, earned - paid - waived);
    const periodLabel = period === "today" ? "TODAY" : period === "weekly" ? "THIS WEEK" : period === "monthly" ? "THIS MONTH" : "ALL TIME";
    const cells = [["Total Entry",entries.length],["Rejected",rejected],["Entry Amount",formatMoney(earned)],["Paid",formatMoney(paid)],["Waived",formatMoney(waived)],["Due",formatMoney(due)]];
    host.classList.remove("hidden");
    host.innerHTML = '<div class="custom-report-detail-heading">' + escapeHtml(agent.name) + '</div>' +
      '<div class="custom-report-detail-period">' + periodLabel + '</div>' +
      '<div class="custom-report-detail-grid">' + cells.map(function(cell) {
        return '<div><span>' + escapeHtml(cell[0]) + '</span><strong>' + escapeHtml(cell[1]) + '</strong></div>';
      }).join("") + '</div>';
  }

  function isLegacyAssociateEntry(entry) { return Boolean(entry && (entry.isLegacy || String(entry.status || "").trim().toUpperCase() === "PAID" || String(entry.id || "").startsWith("LEGACY-"))); } function countBankEntries(records) {
    return records.reduce((sum,e)=>sum+(e.bankRecordMode==="aggregate" && Number.isSafeInteger(Number(e.legacyBankEntryCount)) && Number(e.legacyBankEntryCount)>0 ? Number(e.legacyBankEntryCount):1),0);
  }

  function getAgentStatsMap() {
    const storedAgents = readJSON(STORAGE_KEYS.AGENTS, {});
    const agents = storedAgents && typeof storedAgents === "object" ? storedAgents : {};
    const storedEntries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const entries = (Array.isArray(storedEntries) ? storedEntries : []).filter(item =>
      !(item && item.type === "agent" && ["xxx", "yyy", "zzz"].includes(normalizeKey(item.agentName || item.associateName)))
    );
    const storedPayments = readJSON(STORAGE_KEYS.PAYMENTS, []);
    const payments = (Array.isArray(storedPayments) ? storedPayments : []).filter(item =>
      !(item && ["xxx", "yyy", "zzz"].includes(normalizeKey(item.agentName || item.agentKey)))
    );

    const deletedAssociateKeys = new Set(readJSON("as_deleted_associate_keys", []).map(normalizeKey));
    const stats = {};
    const fallbackAssociateRate = (name) => {
      const normalized = normalizeKey(name);
      if (normalized === normalizeKey("Pranab")) return 230;
      if (normalized === normalizeKey("Munna P")) return 200;
      return 250;
    };
    Object.keys(agents).forEach((key) => {
      if (deletedAssociateKeys.has(normalizeKey(key)) || ["xxx", "yyy", "zzz"].includes(normalizeKey(key)) || ["xxx", "yyy", "zzz"].includes(normalizeKey(agents[key] && agents[key].name))) return;
      const savedAgent = agents[key] && typeof agents[key] === "object" ? agents[key] : {};
      const savedName = String(savedAgent.name || savedAgent.agentName || key);
      const savedRate = Number(savedAgent.rate);
      stats[key] = {
        key,
        name: savedName,
        testOnly: savedAgent.testOnly === true,
        rate: Number.isFinite(savedRate) && savedRate > 0 ? savedRate : fallbackAssociateRate(savedName),
        totalEntries: 0,
        rejectedCount: 0, legacyCount: 0,
        validCount: 0,
        totalAmount: 0,
        paidAmount: 0,
        waivedAmount: 0,
        dueAmount: 0,
        entries: []
      };
    });

    entries.forEach((entry) => {
      if (entry.type !== "agent") return;
      const key = normalizeKey(entry.agentName);
      if (!key || deletedAssociateKeys.has(key)) return;
      if (!stats[key]) {
        stats[key] = {
          key,
          name: entry.agentName,
          testOnly: false,
          rate: fallbackAssociateRate(entry.agentName),
          totalEntries: 0,
          rejectedCount: 0, legacyCount: 0,
          validCount: 0,
          totalAmount: 0,
          paidAmount: 0,
          waivedAmount: 0,
          dueAmount: 0,
          entries: []
        };
      }
      stats[key].totalEntries += 1;
      if (entry.status === "Rejected") {
        stats[key].rejectedCount += 1; } else if (isLegacyAssociateEntry(entry)) { stats[key].legacyCount += 1;
      }
      stats[key].entries.push(entry);
    });

    payments.forEach((p) => {
      const key = p.agentKey || normalizeKey(p.agentName);
      if (!stats[key]) return;
      if (p.type === "waiver") stats[key].waivedAmount += Number(p.waivedAmount) || 0;
      else stats[key].paidAmount += Number(p.amount) || 0;
    });

    Object.keys(stats).forEach((key) => {
      const s = stats[key];
      s.validCount = Math.max(0, s.totalEntries - s.rejectedCount - (s.legacyCount || 0));
      s.totalAmount = s.validCount * s.rate;
      s.legacySettledAmount = s.entries.filter(e => e.legacySettled === true && e.status !== "Rejected").length * s.rate;
      s.dueAmount = Math.max(0, s.totalAmount - s.legacySettledAmount - s.paidAmount - s.waivedAmount);
    });

    return stats;
  }

  function getEntryAmount(entry, statsMap = getAgentStatsMap()) {
    if (entry.type === "agent") {
    if (entry.status === "Rejected") return 0;
    if (entry.isLegacy || String(entry.status || "").toUpperCase() === "PAID" || String(entry.id || "").startsWith("LEGACY-")) {
      return 0;
    }
    const agent = statsMap[normalizeKey(entry.agentName)];
    return agent ? agent.rate : (Number(entry.amount || entry.rate) || 0);
    }
    if (entry.type === "bank") return Number(entry.amount) || 0;
    if (entry.type === "bgl") return Number(entry.bglAmount) || 0;
    return 0;
  }

  function dateInRange(dateKey, start, end) {
    return (!start || dateKey >= start) && (!end || dateKey <= end);
  }

  function accountingRecords(start, end) {
    const statsMap = getAgentStatsMap();
    const entries = readJSON(STORAGE_KEYS.ENTRIES, [])
      .filter((entry) => dateInRange(entry.dateKey || "", start, end));
    const payments = readJSON(STORAGE_KEYS.PAYMENTS, [])
      .filter((payment) => dateInRange(payment.dateKey || "", start, end));
    const amount = entries.reduce((sum, entry) => sum + getEntryAmount(entry, statsMap), 0);
    const paid = payments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
    return { entries, payments, amount, paid, statsMap };
  }

  function dateKeyForDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function monthRange(year, month) {
    const start = `${year}-${String(month + 1).padStart(2, "0")}-01`;
    const end = dateKeyForDate(new Date(year, month + 1, 0));
    return { start, end };
  }


  const WEEKLY_FUND_EVENTS_KEY = STORAGE_KEYS.WEEKLY_FUND_EVENTS;
  const WEEKLY_CLOSINGS_KEY = STORAGE_KEYS.WEEKLY_CLOSINGS;
  function weeklyRead(key) { return readJSON(key, []); }
  function weeklyCanonicalBranch(value) {
    return String(value || "").trim().replace(/\s+branch\s*$/i, "").trim();
  }
  function weeklyScope(item, bank, branch) {
    const itemBank=String(item.bankName||item.bank||"").trim();
    const itemBranch=weeklyCanonicalBranch(item.branchName||item.branch||"");
    return normalizeKey(itemBank)===normalizeKey(bank) && normalizeKey(itemBranch)===normalizeKey(weeklyCanonicalBranch(branch));
  }
  function weeklyDateRange(dateKey) {
    const d=new Date((dateKey||todayDateKey())+"T12:00:00");
    const day=(d.getDay()+6)%7;
    const start=new Date(d); start.setDate(d.getDate()-day);
    const end=new Date(start); end.setDate(start.getDate()+6);
    return {start:dateKeyForDate(start),end:dateKeyForDate(end)};
  }
  function weeklyMoney(value) { return formatMoney(Number(value)||0); }
  function weeklyTable(title, headers, rows) {
    return '<h4 class="weekly-table-title">'+escapeHtml(title)+'</h4><div class="table-wrap"><table class="weekly-closing-table"><thead><tr>'+headers.map(x=>'<th>'+escapeHtml(x)+'</th>').join('')+'</tr></thead><tbody>'+(rows.length?rows.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join(''):'<tr><td colspan="'+headers.length+'">No records for this week</td></tr>')+'</tbody></table></div>';
  }
  function renderWeeklyWithdrawalLedger(dateKey) {
    const host=document.getElementById("weeklyWithdrawalReport"), bankSelect=document.getElementById("withdrawalBankFilter"), branchSelect=document.getElementById("withdrawalBranchFilter");
    if(!host||!bankSelect||!branchSelect)return;
    const events=weeklyRead(WEEKLY_FUND_EVENTS_KEY).filter(e=>e.type==="WITHDRAWAL");
    const oldBank=bankSelect.value||"ALL", oldBranch=branchSelect.value||"ALL";
    const banks=[...new Set(events.map(e=>String(e.bank||"").trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
    bankSelect.innerHTML='<option value="ALL">All Bank</option>'+banks.map(v=>'<option value="'+escapeHtml(v)+'">'+escapeHtml(v)+'</option>').join("");
    bankSelect.value=banks.some(v=>normalizeKey(v)===normalizeKey(oldBank))?banks.find(v=>normalizeKey(v)===normalizeKey(oldBank)):"ALL";
    const branches=[...new Set(events.filter(e=>bankSelect.value==="ALL"||normalizeKey(e.bank)===normalizeKey(bankSelect.value)).map(e=>weeklyCanonicalBranch(e.branch)).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
    branchSelect.innerHTML='<option value="ALL">All Branch</option>'+branches.map(v=>'<option value="'+escapeHtml(v)+'">'+escapeHtml(v)+'</option>').join("");
    branchSelect.value=branches.some(v=>normalizeKey(v)===normalizeKey(oldBranch))?branches.find(v=>normalizeKey(v)===normalizeKey(oldBranch)):"ALL";
    const filtered=events.filter(e=>(bankSelect.value==="ALL"||normalizeKey(e.bank)===normalizeKey(bankSelect.value))&&(branchSelect.value==="ALL"||normalizeKey(weeklyCanonicalBranch(e.branch))===normalizeKey(branchSelect.value))).sort((a,b)=>String(b.dateKey||"").localeCompare(String(a.dateKey||""))||String(b.timestamp||"").localeCompare(String(a.timestamp||"")));
    const total=filtered.reduce((sum,e)=>sum+(Number(e.amount)||0),0), selectedDate=dateKey||todayDateKey(), week=weeklyDateRange(selectedDate), month=monthRange(Number(selectedDate.slice(0,4)),Number(selectedDate.slice(5,7))-1);
    const weeklyTotal=filtered.filter(e=>dateInRange(e.dateKey,week.start,week.end)).reduce((sum,e)=>sum+(Number(e.amount)||0),0);
    const monthlyTotal=filtered.filter(e=>dateInRange(e.dateKey,month.start,month.end)).reduce((sum,e)=>sum+(Number(e.amount)||0),0);
    const rows=filtered.map(e=>[escapeHtml(e.dateKey||"—"),escapeHtml(e.bank||"—"),escapeHtml(weeklyCanonicalBranch(e.branch)||"—"),weeklyMoney(e.amount)]);
    rows.push(["<strong>TOTAL WITHDRAWAL</strong>","","","<strong>"+weeklyMoney(total)+"</strong>"]);
    const workingEntries=readJSON(STORAGE_KEYS.ENTRIES,[]).filter(e=>(e.type==="agent"||e.type==="bank")&&(bankSelect.value==="ALL"||normalizeKey(e.bankName||e.bank)===normalizeKey(bankSelect.value))&&(branchSelect.value==="ALL"||normalizeKey(weeklyCanonicalBranch(e.branchName||e.branch))===normalizeKey(branchSelect.value)));
    const activeDays=new Set(workingEntries.map(e=>String(e.dateKey||"")).filter(Boolean)).size, averageDaily=activeDays?total/activeDays:0;
    host.innerHTML='<div class="accounting-cards withdrawal-summary-cards">'+renderAccountingCard("WEEKLY WITHDRAWAL",weeklyMoney(weeklyTotal),week.start+" to "+week.end)+renderAccountingCard("MONTHLY WITHDRAWAL",weeklyMoney(monthlyTotal),month.start+" to "+month.end)+renderAccountingCard("TOTAL WITHDRAWAL",weeklyMoney(total))+renderAccountingCard("AVERAGE DAILY",weeklyMoney(averageDaily),"Per active day") +'</div>'+weeklyTable("WITHDRAWAL DETAILS",["DATE","BANK","BRANCH","WITHDRAWAL AMOUNT"],rows);
  }
  function renderWeeklyFund() { renderDailyClosingTab(); }
  function renderDailyClosingTab() {
    const bankSelect=document.getElementById("weeklyBankSelect"), branchSelect=document.getElementById("weeklyBranchSelect");
    if(!bankSelect||!branchSelect)return;
    const entries=readJSON(STORAGE_KEYS.ENTRIES,[]), staff=readJSON(STORAGE_KEYS.STAFF,[]);
    const currentBank=bankSelect.value, currentBranch=branchSelect.value;
    const bankMap=new Map(), branchMap=new Map();
    [...entries,...staff,...weeklyRead(WEEKLY_FUND_EVENTS_KEY)].forEach(item=>{
      const bank=String(item.bankName||item.bank||"").trim();
      const branch=weeklyCanonicalBranch(item.branchName||item.branch||"");
      if(!bank||!branch)return;
      const bankKey=normalizeKey(bank);
      if(!bankMap.has(bankKey))bankMap.set(bankKey,bank);
      const branchKey=bankKey+"::"+normalizeKey(branch);
      if(!branchMap.has(branchKey))branchMap.set(branchKey,{bank:bankMap.get(bankKey),branch});
    });
    const pairs=[...branchMap.values()];
    const banks=[...bankMap.values()].sort((a,b)=>a.localeCompare(b));
    bankSelect.innerHTML='<option value="">Select Bank</option>'+banks.map(b=>'<option value="'+escapeHtml(b)+'">'+escapeHtml(b)+'</option>').join('');
    if(banks.some(b=>normalizeKey(b)===normalizeKey(currentBank)))bankSelect.value=banks.find(b=>normalizeKey(b)===normalizeKey(currentBank))||"";
    const branches=pairs.filter(p=>normalizeKey(p.bank)===normalizeKey(bankSelect.value)).map(p=>p.branch).sort((a,b)=>a.localeCompare(b));
    branchSelect.innerHTML='<option value="">Select Branch</option>'+branches.map(b=>'<option value="'+escapeHtml(b)+'">'+escapeHtml(b)+'</option>').join('');
    branchSelect.disabled=!bankSelect.value;
    if(branches.some(b=>normalizeKey(b)===normalizeKey(weeklyCanonicalBranch(currentBranch))))branchSelect.value=branches.find(b=>normalizeKey(b)===normalizeKey(weeklyCanonicalBranch(currentBranch)))||"";
    const dateInput=document.getElementById("dailyClosingDate");if(dateInput)dateInput.value=todayDateKey();
    renderWeeklyWithdrawalLedger(dateInput.value);
    const range=weeklyDateRange(todayDateKey()),bank=bankSelect.value,branch=branchSelect.value;
    const period=document.getElementById("weeklyClosingPeriod");
    period.textContent=bank&&branch?(range.start+" to "+range.end+" · "+bank+" / "+branch):"Select Bank and Branch";
    const summary=document.getElementById("weeklyFundSummary"),detail=document.getElementById("dailyClosingSummary"),assocHost=document.getElementById("weeklyFundAssociates"),otherHost=document.getElementById("dailyAssociateDueList");
    if(!bank||!branch){summary.innerHTML="";detail.innerHTML='<div class="empty-state">প্রথমে Bank Name ও Branch Name নির্বাচন করুন।</div>';assocHost.innerHTML="";otherHost.innerHTML="";renderWeeklyClosingHistory();return;}
    const scoped=entries.filter(e=>weeklyScope(e,bank,branch)&&dateInRange(e.dateKey||"",range.start,range.end));
    const stats=getAgentStatsMap();
    const agentEntries=scoped.filter(e=>e.type==="agent"),bankEntries=scoped.filter(e=>e.type==="bank"),bglEntries=scoped.filter(e=>e.type==="bgl"),expenses=scoped.filter(e=>e.type==="expense");
    const associateWorkAmount=agentEntries.reduce((s,e)=>s+getEntryAmount(e,stats),0),bankAmount=bankEntries.reduce((s,e)=>s+getEntryAmount(e,stats),0),bglAmount=bglEntries.reduce((s,e)=>s+(Number(e.bglAmount)||0),0),bglDeposit=bglEntries.reduce((s,e)=>s+(Number(e.bglDeposit)||0),0),expenseAmount=expenses.reduce((s,e)=>s+(Number(e.total??e.amount)||0),0);
    const associatePayments=readJSON(STORAGE_KEYS.PAYMENTS,[]).filter(p=>p.type!=="waiver"&&dateInRange(p.dateKey||"",range.start,range.end)&&weeklyScope(p,bank,branch));
    const associateCollection=associatePayments.reduce((s,p)=>s+(Number(p.amount)||0),0);
    const salaries=readJSON(STORAGE_KEYS.SALARY_PAYMENTS,[]).filter(p=>dateInRange(p.dateKey||"",range.start,range.end)&&staff.some(s=>normalizeKey(s.id)===normalizeKey(p.staffId)&&weeklyScope(s,bank,branch)));
    const salaryTotal=salaries.reduce((s,p)=>s+(Number(p.amount)||0),0);
    const events=weeklyRead(WEEKLY_FUND_EVENTS_KEY).filter(e=>normalizeKey(e.bank)===normalizeKey(bank)&&normalizeKey(weeklyCanonicalBranch(e.branch))===normalizeKey(weeklyCanonicalBranch(branch))&&dateInRange(e.dateKey,range.start,range.end));
    const opening=events.filter(e=>e.type==="OPENING").reduce((s,e)=>s+(Number(e.amount)||0),0);
    const withdrawalEvents=events.filter(e=>e.type==="WITHDRAWAL").sort((a,b)=>String(b.dateKey||"").localeCompare(String(a.dateKey||""))||String(b.timestamp||"").localeCompare(String(a.timestamp||"")));
    const withdrawal=withdrawalEvents.reduce((s,e)=>s+(Number(e.amount)||0),0);
    const closingDate=todayDateKey();
    const selectedMonth=monthRange(Number(closingDate.slice(0,4)),Number(closingDate.slice(5,7))-1);
    const allScopedFundEvents=weeklyRead(WEEKLY_FUND_EVENTS_KEY).filter(e=>normalizeKey(e.bank)===normalizeKey(bank)&&normalizeKey(weeklyCanonicalBranch(e.branch))===normalizeKey(weeklyCanonicalBranch(branch)));
    const monthlyWithdrawal=allScopedFundEvents.filter(e=>e.type==="WITHDRAWAL"&&dateInRange(e.dateKey,selectedMonth.start,selectedMonth.end)).reduce((sum,e)=>sum+(Number(e.amount)||0),0);
    const prevClosings=weeklyRead(WEEKLY_CLOSINGS_KEY).filter(x=>normalizeKey(x.bank)===normalizeKey(bank)&&normalizeKey(weeklyCanonicalBranch(x.branch))===normalizeKey(weeklyCanonicalBranch(branch))&&x.weekEnd<range.start).sort((a,b)=>b.weekEnd.localeCompare(a.weekEnd));
    const carry=prevClosings.length?Number(prevClosings[0].closingBalance)||0:0;
    const openingBalance=opening||carry, totalEntryAmount=associateWorkAmount+bankAmount, closingBalance=openingBalance+totalEntryAmount-bglDeposit-withdrawal-salaryTotal-expenseAmount;
    summary.innerHTML=[renderAccountingCard("OPENING BALANCE",weeklyMoney(openingBalance)),renderAccountingCard("ASSOCIATE AMOUNT",weeklyMoney(associateWorkAmount)),renderAccountingCard("BANK AMOUNT",weeklyMoney(bankAmount)),renderAccountingCard("TOTAL AMOUNT",weeklyMoney(totalEntryAmount)),renderAccountingCard("BGL AMOUNT",weeklyMoney(bglAmount)),renderAccountingCard("BGL DEPOSIT (-)",weeklyMoney(bglDeposit)),renderAccountingCard("WITHDRAWAL (-)",weeklyMoney(withdrawal)),renderAccountingCard("STAFF SALARY (-)",weeklyMoney(salaryTotal)),renderAccountingCard("EXPENSES (-)",weeklyMoney(expenseAmount)),renderAccountingCard("CLOSING BALANCE",weeklyMoney(closingBalance))].join("");
    const rows=[["Opening Balance",weeklyMoney(openingBalance)],["Associate Entry",String(agentEntries.length)],["Associate Amount",weeklyMoney(associateWorkAmount)],["Bank Entry",String(countBankEntries(bankEntries))],["Bank Amount",weeklyMoney(bankAmount)],["Total Entry & Amount",agentEntries.length+countBankEntries(bankEntries)+" · "+weeklyMoney(totalEntryAmount)],["BGL Amount",weeklyMoney(bglAmount)],["BGL Deposit (-)",weeklyMoney(bglDeposit)],["BGL Due",weeklyMoney(Math.max(0,bglAmount-bglDeposit))],["Withdrawal (-)",weeklyMoney(withdrawal)],["Staff Salary (-)",weeklyMoney(salaryTotal)],["Other Expenses (-)",weeklyMoney(expenseAmount)],["Closing Balance","<strong>"+weeklyMoney(closingBalance)+"</strong>"]];
    detail.innerHTML=weeklyTable("WEEKLY ACCOUNT SUMMARY",["DETAILS","AMOUNT / COUNT"],rows.map(r=>r.map(v=>v)));
    const agentMap={};
    const allScopedAgentEntries=entries.filter(e=>e.type==="agent"&&weeklyScope(e,bank,branch)&&e.status!=="Rejected");
    const allScopedAssociatePayments=readJSON(STORAGE_KEYS.PAYMENTS,[]).filter(p=>p.type!=="waiver"&&weeklyScope(p,bank,branch));
    const allScopedWaivers=readJSON(STORAGE_KEYS.PAYMENTS,[]).filter(p=>p.type==="waiver"&&weeklyScope(p,bank,branch));
    allScopedAgentEntries.forEach(e=>{const key=normalizeKey(e.agentName),name=String(e.agentName||"Unknown").trim();if(!agentMap[key])agentMap[key]={name,count:0,workAmount:0,received:0,waived:0};agentMap[key].count++;agentMap[key].workAmount+=e.legacySettled===true?0:getEntryAmount(e,stats);});
    allScopedAssociatePayments.forEach(p=>{const key=p.agentKey||normalizeKey(p.agentName),name=String(p.agentName||"Unknown").trim();if(!agentMap[key])agentMap[key]={name,count:0,workAmount:0,received:0,waived:0};agentMap[key].received+=Number(p.amount)||0;});
    allScopedWaivers.forEach(p=>{const key=p.agentKey||normalizeKey(p.agentName),name=String(p.agentName||"Unknown").trim();if(!agentMap[key])agentMap[key]={name,count:0,workAmount:0,received:0,waived:0};agentMap[key].waived+=Number(p.waivedAmount)||0;});
    assocHost.innerHTML=weeklyTable("ASSOCIATE-WISE COLLECTION",["ASSOCIATE NAME","ENTRY","AMOUNT RECEIVED","DUE"],Object.values(agentMap).sort((a,b)=>a.name.localeCompare(b.name)).map(v=>[escapeHtml(v.name),String(v.count),weeklyMoney(v.received),weeklyMoney(Math.max(0,v.workAmount-v.received-v.waived))]));
    const staffMap={};salaries.forEach(p=>{const name=p.staffName||staff.find(s=>normalizeKey(s.id)===normalizeKey(p.staffId))?.name||"Staff";staffMap[name]=(staffMap[name]||0)+(Number(p.amount)||0);});
    otherHost.innerHTML=weeklyTable("STAFF-WISE SALARY",["STAFF NAME","SALARY PAID"],Object.entries(staffMap).sort((a,b)=>a[0].localeCompare(b[0])).map(([name,amount])=>[escapeHtml(name),weeklyMoney(amount)]));
    document.getElementById("dailyOpeningCash").value=String(openingBalance);
    document.getElementById("dailyActualCash").value=String(closingBalance);
    document.getElementById("dailyClosingVariance").value="0";
    renderWeeklyClosingHistory();
  }
  function addWeeklyFundEvent(type) {
    const bank=document.getElementById("weeklyBankSelect")?.value,branch=document.getElementById("weeklyBranchSelect")?.value;
    if(!bank||!branch){showToast("Select Bank and Branch first.","error");return;}
    const raw=window.prompt(type==="OPENING"?"Enter opening balance (₹):":"Enter withdrawal amount (₹):");
    if(raw===null)return;const amount=Number(raw);
    if(!Number.isFinite(amount)||amount<=0){showToast("Enter a valid amount.","error");return;}
    const dateKey=todayDateKey(),list=weeklyRead(WEEKLY_FUND_EVENTS_KEY);
    list.unshift({id:uid(),type,bank,branch,amount,dateKey,timestamp:new Date().toISOString(),recordedBy:(getCurrentStaff()||{}).name||"Admin"});
    writeJSON(WEEKLY_FUND_EVENTS_KEY,list);renderDailyClosingTab();showToast(type==="OPENING"?"Opening balance saved.":"Withdrawal saved.");
  }
  function renderWeeklyClosingHistory() {
    const host=document.getElementById("dailyClosingHistory");if(!host)return;
    const bank=document.getElementById("weeklyBankSelect")?.value,branch=document.getElementById("weeklyBranchSelect")?.value;
    const list=weeklyRead(WEEKLY_CLOSINGS_KEY).filter(x=>normalizeKey(x.bank)===normalizeKey(bank)&&normalizeKey(weeklyCanonicalBranch(x.branch))===normalizeKey(weeklyCanonicalBranch(branch))).sort((a,b)=>b.weekEnd.localeCompare(a.weekEnd));
    host.innerHTML=list.length?list.map(x=>'<div class="entry-item"><div class="entry-top"><strong>'+escapeHtml(x.weekStart+' to '+x.weekEnd)+'</strong><strong>'+weeklyMoney(x.closingBalance)+'</strong></div><small>'+escapeHtml(x.bank+' / '+x.branch)+' · Closed '+escapeHtml(x.closedAt||"")+'</small></div>').join(""):'<div class="empty-state">No weekly closing history yet.</div>';
  }
  function saveDailyClosingRecord() {
    // Validate the live Admin session rather than relying only on a transient UI flag.
    if (!isAdminPaymentManager()) {
      showToast("Please sign in with the Admin account before closing the week.", "error");
      return;
    }
    const bankSelect = document.getElementById("weeklyBankSelect");
    const branchSelect = document.getElementById("weeklyBranchSelect");
    const dateInput = document.getElementById("dailyClosingDate");
    const cashInput = document.getElementById("dailyActualCash");
    const bank = bankSelect?.value || "";
    const branch = branchSelect?.value || "";
    if (!bank || !branch) {
      showToast("Select Bank and Branch first.", "error");
      return;
    }
    const dateKey = dateInput?.value || todayDateKey();
    const range = weeklyDateRange(dateKey);
    const existing = weeklyRead(WEEKLY_CLOSINGS_KEY).find(item =>
      normalizeKey(item.bank) === normalizeKey(bank) &&
      normalizeKey(weeklyCanonicalBranch(item.branch)) === normalizeKey(weeklyCanonicalBranch(branch)) &&
      item.weekStart === range.start &&
      item.weekEnd === range.end
    );
    if (existing) {
      showToast("This week is already closed for this Branch.", "error");
      return;
    }
    const closing = Number(cashInput?.value) || 0;
    const message = "FINAL CLOSE " + bank + " / " + branch + " for " +
      range.start + " to " + range.end +
      "? This saves a permanent weekly snapshot.";
    // Native confirmation is independent of the app's custom modal/CSS.
    if (!window.confirm(message)) return;

    const list = weeklyRead(WEEKLY_CLOSINGS_KEY);
    list.unshift({
      id: uid(),
      bank,
      branch,
      weekStart: range.start,
      weekEnd: range.end,
      closingBalance: closing,
      closedAt: new Date().toLocaleString("en-IN"),
      timestamp: new Date().toISOString()
    });
    writeJSON(WEEKLY_CLOSINGS_KEY, list);
    renderDailyClosingTab();
    showToast("Weekly closing saved.");
  }

  function getCurrentDueTotal(statsMap = getAgentStatsMap()) {
    return Object.values(statsMap).reduce((sum, agent) => sum + Math.max(0, agent.dueAmount), 0);
  }

  function getStaffSalaryStats(staffList = readJSON(STORAGE_KEYS.STAFF, [])) {
    const attendance = readJSON(STORAGE_KEYS.ATTENDANCE, []);
    const payments = readJSON(STORAGE_KEYS.SALARY_PAYMENTS, []);
    return staffList.map((staff) => {
      const legacyWorkDays = attendance.filter((day) =>
        normalizeKey(day.staffId) === normalizeKey(staff.id) && day.worked !== false
      );
      const salaryWorkDays = payments.filter((payment) => normalizeKey(payment.staffId) === normalizeKey(staff.id)).reduce((sum, payment) => sum + Math.max(0, Number(payment.workedDays) || 0), 0);
      const workDays = [...legacyWorkDays, ...Array.from({ length: salaryWorkDays }, (_, i) => ({ dateKey: "Salary period day " + (i + 1), worked: true, fromSalaryRecord: true }))];
      const dailyRate = Number(staff.salaryDailyRate ?? ((Number(staff.salaryMonthly) || 0) / 30)) || 0;
      const paid = payments
        .filter((payment) => normalizeKey(payment.staffId) === normalizeKey(staff.id))
        .reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
      const earned = workDays.length * dailyRate;
      const netBalance = earned - paid;
      return { staff, workDays, dailyRate, paid, earned, due: Math.max(0, netBalance), advance: Math.max(0, -netBalance) };
    });
  }

  function renderAccountingCard(label, value, detail = "") {
    return `<div class="accounting-card"><span class="accounting-label">${escapeHtml(label)}</span><strong>${escapeHtml(String(value))}</strong>${detail ? `<span class="accounting-detail">${escapeHtml(detail)}</span>` : ""}</div>`;
  }

  function populateAccountingPeriodSelectors() {
    const monthSelect = document.getElementById("dashboardMonth");
    const yearSelect = document.getElementById("dashboardYear");
    const now = new Date();
    const months = Array.from({ length: 12 }, (_, index) =>
      new Date(2000, index, 1).toLocaleString("en-IN", { month: "long" })
    );
    monthSelect.innerHTML = months.map((month, index) =>
      `<option value="${index}">${month}</option>`
    ).join("");
    const currentYear = now.getFullYear();
    const years = Array.from({ length: 11 }, (_, index) => currentYear - 5 + index);
    yearSelect.innerHTML = years.map((year) => `<option value="${year}">${year}</option>`).join("");
    monthSelect.value = String(now.getMonth());
    yearSelect.value = String(currentYear);
  }


  function dashboardAmountSummary(records,endDate){
    const stats=getAgentStatsMap(),calc=arr=>arr.filter(e=>e.type==="agent"&&e.status!=="Rejected").reduce((s,e)=>s+getEntryAmount(e,stats),0);
    const associateAmount=calc(records.entries),bankAmount=records.entries.filter(e=>e.type==="bank").reduce((s,e)=>s+getEntryAmount(e,stats),0),upto=accountingRecords("1900-01-01",endDate);
    const earned=calc(upto.entries),paid=upto.payments.filter(p=>p.type!=="waiver").reduce((s,p)=>s+(Number(p.amount)||0),0),waived=upto.payments.filter(p=>p.type==="waiver").reduce((s,p)=>s+(Number(p.waivedAmount)||0),0);
    return {associateAmount,bankAmount,totalAmount:associateAmount+bankAmount,associateDue:Math.max(0,earned-paid-waived)};
  }
  function renderDashboardAmountCards(x){return '<div class="dashboard-amount-grid">'+[['ASSOCIATE AMOUNT',x.associateAmount],['BANK AMOUNT',x.bankAmount],['TOTAL AMOUNT',x.totalAmount],['ASSOCIATE DUE',x.associateDue]].map((v,i)=>'<article class="dashboard-amount-card '+(i===3?'due':'')+'"><span>'+v[0]+'</span><strong>'+formatMoney(v[1])+'</strong></article>').join("")+'</div>';}
  function renderCompactDeskDashboard() {
    const selected = todayDateKey();
    const stats = getAgentStatsMap();
    const chosen = new Date(selected + "T12:00:00");
    const monday = new Date(chosen);
    monday.setDate(chosen.getDate() - ((chosen.getDay()+6)%7));
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate()+6);
    const monthStart = new Date(chosen.getFullYear(),chosen.getMonth(),1,12);
    const monthEnd = new Date(chosen.getFullYear(),chosen.getMonth()+1,0,12);
    const periods = [
      {start:selected,end:selected,host:"deskDailyCards"},
      {start:dateKeyForDate(monday),end:dateKeyForDate(sunday),host:"deskWeeklyCards"},
      {start:dateKeyForDate(monthStart),end:dateKeyForDate(monthEnd),host:"deskMonthlyCards"},
      {start:dateKeyForDate(monthStart),end:dateKeyForDate(monthEnd),host:"deskBglCards"}
    ];
    const renderCards = (period) => {
      const records = accountingRecords(period.start,period.end);
      const agentEntries = records.entries.filter(e=>e.type==="agent" && e.status!=="Rejected");
      const bankEntries = records.entries.filter(e=>e.type==="bank");
      const bglEntries = records.entries.filter(e=>e.type==="bgl");
      const expenseEntries = records.entries.filter(e=>e.type==="expense");
      const bankAmount = bankEntries.reduce((sum,e)=>sum+getEntryAmount(e,stats),0);
      const associateOutstandingBase = agentEntries.reduce((sum,e)=>sum+getEntryAmount(e,stats),0);
      const associateAmount = agentEntries.reduce((sum,e)=>{
        if (!isLegacyAssociateEntry(e)) return sum+getEntryAmount(e,stats);
        const rate=Number(stats[normalizeKey(e.agentName)]?.rate)||Number(e.rate)||Number(e.amount)|| (normalizeKey(e.agentName)==="pranab"?230:normalizeKey(e.agentName)==="munna p"?200:250);
        return sum+rate;
      },0);
      const bglAmount = bglEntries.reduce((sum,e)=>sum+(Number(e.bglAmount)||0),0);
      const bglDeposit = bglEntries.reduce((sum,e)=>sum+(Number(e.bglDeposit)||0),0);
      const expenses = expenseEntries.reduce((sum,e)=>sum+(Number(e.total)||Number(e.expenses)||0),0)
        + bglEntries.reduce((sum,e)=>sum+(Number(e.expenses)||0),0);
      const associatePayments = records.payments.filter(p=>p.type!=="waiver" && (p.agentKey || p.agentName));
      const associatePaid = associatePayments.reduce((sum,p)=>sum+(Number(p.amount)||0),0);
      const associateWaived = records.payments.filter(p=>p.type==="waiver").reduce((sum,p)=>sum+(Number(p.waivedAmount)||0),0);
      const associateDue = Math.max(0,associateOutstandingBase-associatePaid-associateWaived);
      const bglDue = Math.max(0,bglAmount-bglDeposit);
      const bankTotalCount = bankEntries.reduce((sum,e)=>sum+(Number(e.count||e.qty||e.pcs)>0?Number(e.count||e.qty||e.pcs):1),0);
      const count = records.entries.filter(e=>e.type==="agent").length;
      const rejected = count-agentEntries.length;
      const all = [
        ["Associate Entry",agentEntries.length,"green","users"],
        ["Bank Entry",bankTotalCount,"blue","bank"],
        ["Reject",rejected,"red","cross"],
        ["Total Entry",count+bankTotalCount,"indigo","grid"],
        ["Associate Amount",formatMoney(associateAmount),"green","money"],
        ["Bank Amount",formatMoney(bankAmount),"blue","money"],
        ["Collected",formatMoney(associatePaid),"teal","check"],
        ["Due",formatMoney(associateDue),"red","clock"],
        ["BGL Amount",formatMoney(bglAmount),"purple","receipt"],
        ["BGL Deposit",formatMoney(bglDeposit),"teal","down"],
        ["BGL Due",formatMoney(bglDue),"orange","clock"],
        ["Expenses",formatMoney(expenses),"orange","wallet"]
      ];
      const cards = period.host==="deskBglCards" ? [["BGL Entry",bglEntries.length,"purple","receipt"],...all.slice(8,11)] : [...all.slice(0,8),["Total Amount",formatMoney(bankAmount+associateAmount),"indigo","money"],all[11]];
      const paths={users:"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M18 8v6m3-3h-6",bank:"m3 9 9-6 9 6M3 10h18M5 10v10m5-10v10m4-10v10m5-10v10M3 21h18",cross:"m6 6 12 12M18 6 6 18",grid:"M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",money:"M6 4h12M6 8h12M8 4c8 0 8 8 0 8H6l10 9",check:"m4 12 5 5L20 6",clock:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 6v6l4 2",receipt:"M5 3h14v18l-4-2-3 2-3-2-4 2zM8 8h8M8 12h6",down:"M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4",wallet:"M3 5h16v15H3zM3 7l15-4v2m1 6h-6v5h6"};
      const host=document.getElementById(period.host);
      if(host) host.innerHTML=cards.map(([label,value,tone,icon])=>'<article class="desk-metric-card crystal-kpi tone-'+tone+'"><span class="crystal-kpi-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[icon]+'"/></svg></span><div class="crystal-kpi-copy"><span>'+label+'</span><strong>'+value+'</strong></div></article>').join("");
    };
    periods.forEach(renderCards);


    // BGL chart uses only recorded dates, with groups filling the available width.
    const monthBglEntries = accountingRecords(dateKeyForDate(monthStart),dateKeyForDate(monthEnd)).entries
      .filter(e=>e.type==="bgl");
    const bglByDay = new Map();
    monthBglEntries.forEach(e=>{
      const key=String(e.dateKey||e.date||"").slice(0,10);
      if(!/^\d{4}-\d{2}-\d{2}$/.test(key)) return;
      const row=bglByDay.get(key)||{amount:0,deposit:0};
      row.amount+=Number(e.bglAmount)||0;
      row.deposit+=Number(e.bglDeposit)||0;
      bglByDay.set(key,row);
    });
    const bglMonthValues=Array.from(bglByDay.entries()).sort(([a],[b])=>a.localeCompare(b)).map(([key,row])=>({
      key,day:Number(key.slice(-2)),amount:row.amount,deposit:row.deposit,due:Math.max(0,row.amount-row.deposit)
    }));
    const bglChartHost = document.getElementById("deskDailyBglAmountChart");
    if (bglChartHost) {
      if (!bglMonthValues.length) bglChartHost.innerHTML='<div class="desk-bgl-empty">এই মাসে কোনো BGL Entry নেই</div>';
      else {
        const rawMax=Math.max(1,...bglMonthValues.flatMap(x=>[x.amount,x.deposit,x.due]));
        const maxValue=Math.max(1000,Math.ceil(rawMax/1000)*1000);
        const tick=1000;
        const tickCount=maxValue/tick;
        const labelEvery=Math.max(1,Math.ceil(tickCount/8));
        const width=360, height=220, base=181, plotHeight=154, pad=9;
        const moneyLabel=v=>v===0?"0":(v/1000)+"k";
        const left=Math.max(30, moneyLabel(maxValue).length*6+9);
        const step=(width-left-pad)/bglMonthValues.length, barWidth=Math.min(75,step*.38);
        const y=v=>base-Math.max(0,v)/maxValue*plotHeight;
        const gap=Math.min(4,step*.07), radius=Math.min(3,barWidth*.18);
        const cx=i=>left+step*(i+.5);
        const grid=Array.from({length:Math.min(tickCount,8)+1},(_,j)=>{
          const i=j===Math.min(tickCount,8)?tickCount:Math.min(tickCount,j*labelEvery);
          if(j>0 && j!==Math.min(tickCount,8) && i>=tickCount) return "";
          const value=tick*i, yy=y(value);
          return '<line x1="'+left+'" y1="'+yy+'" x2="'+(width-pad)+'" y2="'+yy+'" stroke="#7895b3" stroke-width=".8" opacity=".35" stroke-dasharray="'+(i?"4 3":"none")+'"/><text x="'+(left-6)+'" y="'+(yy+3.5)+'" text-anchor="end" font-size="10" font-weight="600" fill="#365779">'+moneyLabel(value)+'</text>';
        }).join("");
        const bars=bglMonthValues.map((v,i)=>{
          const x=cx(i), ah=Math.max(0,base-y(v.amount)), dh=Math.max(0,base-y(v.deposit));
          return '<g data-bgl-date="'+v.key+'"><rect class="bgl-amount-bar" x="'+(x-barWidth-gap/2)+'" y="'+y(v.amount)+'" width="'+barWidth+'" height="'+ah+'" rx="'+radius+'" fill="#2563eb"><title>'+v.key+' · BGL AMT '+formatMoney(v.amount)+'</title></rect><rect class="bgl-deposit-bar" x="'+(x+gap/2)+'" y="'+y(v.deposit)+'" width="'+barWidth+'" height="'+dh+'" rx="'+radius+'" fill="#059669"><title>'+v.key+' · BGL DEP '+formatMoney(v.deposit)+'</title></rect><text x="'+x+'" y="201" text-anchor="middle" font-size="'+(step<15?8:11)+'" fill="currentColor">'+v.day+'</text></g>';
        }).join("");
        const points=bglMonthValues.map((v,i)=>cx(i)+","+y(v.due)).join(" ");
        const dots=bglMonthValues.map((v,i)=>'<circle cx="'+cx(i)+'" cy="'+y(v.due)+'" r="'+Math.min(3.5,step*.18)+'" fill="#f59e0b" stroke="white" stroke-width="1"><title>'+v.key+' · BGL DUE '+formatMoney(v.due)+'</title></circle>').join("");
        bglChartHost.innerHTML='<div class="desk-bgl-combined-scroll"><svg viewBox="0 0 '+width+' '+height+'" preserveAspectRatio="xMidYMax meet" role="img" aria-label="BGL Amount, Deposit and Due by recorded date" style="width:100%;min-width:0;height:auto">'+grid+bars+(bglMonthValues.length>1?'<polyline points="'+points+'" fill="none" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>':'')+dots+'</svg></div>';
      }
    }

    const mode = document.getElementById("deskDateMode")?.value || "daily";
    document.querySelectorAll("#tabDashboard .desk-period-tab").forEach(button => {
      const active = button.dataset.reportPeriod === mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    const dailyReportSection = document.querySelector("#tabDashboard .desk-daily-report");
    const weeklyReportSection = document.querySelector("#tabDashboard .desk-weekly-report");
    const monthlyReportSection = document.querySelector("#tabDashboard .desk-monthly-report");
    if (dailyReportSection) dailyReportSection.classList.toggle("hidden", mode !== "daily");
    if (weeklyReportSection) weeklyReportSection.classList.toggle("hidden", mode !== "weekly");
    if (monthlyReportSection) monthlyReportSection.classList.toggle("hidden", mode !== "monthly");
    document.querySelectorAll("#tabDashboard .desk-daily-bgl-section").forEach(section => {section.classList.toggle("hidden", mode !== "bgl");section.style.setProperty("display",mode==="bgl"?"flex":"none","important");});

  }

  function renderDashboard() {
    const today = todayDateKey();
    const todayDate = new Date(today + "T00:00:00");
    const dateLabel = todayDate.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", weekday: "short" });
    const dateNode = document.getElementById("dailySummaryDate");
    if (dateNode) dateNode.textContent = dateLabel;
    const todayRecords = accountingRecords(today, today);
    const allStats = getAgentStatsMap();
    const allRecords = accountingRecords("1900-01-01", today);
    const month = Number(document.getElementById("dashboardMonth").value);
    const year = Number(document.getElementById("dashboardYear").value);
    const range = monthRange(year, month);
    const monthRecords = accountingRecords(range.start, range.end);
    const monthName = new Date(year, month, 1).toLocaleString("en-IN", { month: "long" });

    const entries = todayRecords.entries;
    const agentEntries = entries.filter(e => e.type === "agent");
    const executedAgentEntries = agentEntries.filter(e => e.status !== "Rejected");
    const rejectedAgentEntries = agentEntries.filter(e => e.status === "Rejected");
    const bankEntries = entries.filter(e => e.type === "bank"); const bankTotalCount = bankEntries.reduce((sum, e) => sum + (Number(e.count || e.qty || e.pcs) > 0 ? Number(e.count || e.qty || e.pcs) : 1), 0);
    const bglEntries = entries.filter(e => e.type === "bgl");
    const expenseEntries = entries.filter(e => e.type === "expense");
    const agentAmount = agentEntries.reduce((sum,e) => sum + getEntryAmount(e,allStats),0);
    const bankAmount = bankEntries.reduce((sum,e) => sum + getEntryAmount(e,allStats),0);
    const totalAmount = agentAmount + bankAmount;
    const agentPaid = todayRecords.payments.reduce((sum,p) => sum + (Number(p.amount)||0),0);
    const agentDue = Math.max(0,agentAmount-agentPaid);
    const bglAmount = bglEntries.reduce((sum,e) => sum + (Number(e.bglAmount)||0),0);
    const bglDeposit = bglEntries.reduce((sum,e) => sum + (Number(e.bglDeposit)||0),0);
    const bglSlips = bglEntries.filter(e => Boolean(e.slipData)).length;
    const bglDue = Math.max(0, bglAmount - bglDeposit);
    const welfare = expenseEntries.reduce((sum,e) => sum + (Number(e.welfare)||0),0);
    const fuel = expenseEntries.reduce((sum,e) => sum + (Number(e.fuel)||0),0);
    const stationery = expenseEntries.reduce((sum,e) => sum + (Number(e.stationery)||0),0);
    const expenseTotal = expenseEntries.reduce((sum,e) => sum + (Number(e.total)||0),0);
    document.getElementById("dailyAccountingCards").innerHTML=renderDashboardAmountCards(dashboardAmountSummary(todayRecords,today));

    const quickStats = [
      {label:"TOTAL ENTRY",value:String(agentEntries.length + bankTotalCount),detail:"Associate + Bank",kind:"gold"},
      {label:"ASSOC WORK",value:String(executedAgentEntries.length),detail:"Executed entries",kind:"green"},
      {label:"BANK ENTRY",value:String(bankTotalCount),detail:"Today's bank work",kind:"blue"},
      {label:"REJECTED",value:String(rejectedAgentEntries.length),detail:"Rejected associate work",kind:"red"},
      {label:"TOTAL AMOUNT",value:formatMoney(totalAmount),detail:"Assoc. + Bank",kind:"gold"},
      {label:"TOTAL EXPENSES",value:formatMoney(expenseTotal),detail:"Today's expenses",kind:"red"}
    ];
    document.getElementById("advancedDashboardCards").innerHTML = quickStats.map(item =>
      '<article class="advanced-kpi-card kpi-'+item.kind+'"><span>'+item.label+'</span><strong>'+item.value+'</strong><small>'+item.detail+'</small></article>'
    ).join("");
    document.getElementById("dashboardOutstandingCards").innerHTML = [
      '<div class="dashboard-outstanding-item"><span>ASSOCIATE DUE</span><strong>'+formatMoney(agentDue)+'</strong></div>',
      '<div class="dashboard-outstanding-item"><span>BGL DUE</span><strong>'+formatMoney(bglDue)+'</strong></div>',
      '<div class="dashboard-outstanding-item"><span>BGL DEPOSIT</span><strong>'+formatMoney(bglDeposit)+'</strong></div>'
    ].join("");

    const monday = new Date();
    monday.setHours(0,0,0,0);
    monday.setDate(monday.getDate() - ((monday.getDay()+6)%7));
    const weekStart = dateKeyForDate(monday);
    const saturday = new Date(monday);
    saturday.setDate(saturday.getDate()+5);
    const weekEnd = dateKeyForDate(saturday);
    const isSecondOrFourthSaturday = (date) => date.getDay() === 6 && [2,4].includes(Math.ceil(date.getDate()/7));
    const isWorkingWeekDate = (date) => date.getDay() !== 0 && !isSecondOrFourthSaturday(date);
    const filterWorkingRecords = (records) => ({
      ...records,
      entries: records.entries.filter(item => { const d=new Date(String(item.dateKey||"")+"T12:00:00"); return !Number.isNaN(d.getTime()) && isWorkingWeekDate(d); }),
      payments: records.payments.filter(item => { const d=new Date(String(item.dateKey||"")+"T12:00:00"); return !Number.isNaN(d.getTime()) && isWorkingWeekDate(d); })
    });
    const week = filterWorkingRecords(accountingRecords(weekStart, weekEnd));
    const weeklyAgentAmount = week.entries.filter(e => e.type === "agent" && e.status !== "Rejected").reduce((sum,e) => sum + getEntryAmount(e,allStats),0);
    const weeklyCollected = week.paid;
    const agentRows = new Map();
    week.entries.forEach(entry => {
      if (entry.type !== "agent" || entry.status === "Rejected") return;
      const key = normalizeKey(entry.agentName);
      const stat = allStats[key];
      if (!stat) return;
      const row = agentRows.get(key) || {name:stat.name || entry.agentName, amount:0, paid:0, waived:0};
      row.amount += stat.rate;
      agentRows.set(key,row);
    });
    week.payments.forEach(payment => {
      const key = payment.agentKey || normalizeKey(payment.agentName);
      const row = agentRows.get(key);
      if (row) {
        if (payment.type === "waiver") row.waived += Number(payment.waivedAmount) || 0;
        else row.paid += Number(payment.amount) || 0;
      }
    });
    const dues = Array.from(agentRows.values()).map(row => ({
      name: row.name,
      amount: row.amount,
      paid: row.paid,
      due: Math.max(0, row.amount - row.paid - row.waived)
    })).filter(row => row.due > 0).sort((x,y) => y.due-x.due);
    const weeklyBankAmount = week.entries.filter(e=>e.type==="bank").reduce((sum,e)=>sum+getEntryAmount(e,allStats),0);
    document.getElementById("weeklyAccountingSummary").innerHTML=renderDashboardAmountCards(dashboardAmountSummary(week,weekEnd));
    document.getElementById("weeklyDueCount").textContent = String(dues.length);
    document.getElementById("weeklyDueAgents").innerHTML = dues.length
      ? '<div class="weekly-due-head"><span>Associate</span><span>Amount</span><span>Paid</span><span>Due</span></div>' + dues.map(row => '<div class="weekly-due-row"><strong>'+escapeHtml(row.name)+'</strong><span>'+formatMoney(row.amount)+'</span><span class="weekly-paid-value">'+formatMoney(row.paid)+'</span><span class="weekly-due-value">'+formatMoney(row.due)+'</span></div>').join("")
      : '<div class="weekly-due-empty">No associate due this week.</div>';

    const weeklyDayCount = isSecondOrFourthSaturday(saturday) ? 5 : 6;
    const days = Array.from({length:weeklyDayCount},(_,i) => {
      const date = new Date(monday); date.setDate(monday.getDate()+i);
      const key = dateKeyForDate(date);
      const dayRecords = isWorkingWeekDate(date) ? accountingRecords(key,key) : {entries:[],payments:[],paid:0};
      const assocCount = dayRecords.entries.filter(e=>e.type==="agent").length;
      const bankCount = countBankEntries(dayRecords.entries.filter(e=>e.type==="bank"));
      const assocAmount = dayRecords.entries.filter(e=>e.type==="agent" && e.status!=="Rejected").reduce((sum,e)=>sum+getEntryAmount(e,allStats),0);
      return {key,label:["Mon","Tue","Wed","Thu","Fri","Sat"][i],assocCount,bankCount,assocAmount,bankAmount:dayRecords.entries.filter(e=>e.type==="bank").reduce((sum,e)=>sum+getEntryAmount(e,allStats),0),amount:assocAmount,paid:dayRecords.paid};
    });
    const maxAmount = Math.max(1,...days.map(d=>d.amount),...days.map(d=>d.paid));
    const maxDue = Math.max(1,...days.map(d=>Math.max(0,d.amount-d.paid)));
    const bars = days.map(day => '<div class="weekly-chart-day" title="'+escapeHtml(day.key)+' · Total '+formatMoney(day.amount)+' · Collected '+formatMoney(day.paid)+'"><div class="weekly-bar-pair"><i class="weekly-bar weekly-total" style="height:'+Math.max(3,day.amount/maxAmount*100)+'%"></i><i class="weekly-bar weekly-collected" style="height:'+Math.max(3,day.paid/maxAmount*100)+'%"></i></div><small>'+escapeHtml(day.label)+'</small></div>').join("");
    const pts = days.map((day,i) => ({x:45+i*90,y:142-Math.max(0,day.amount-day.paid)/maxDue*105}));
    const poly = pts.map(p=>p.x+","+p.y).join(" ");
    const dots = pts.map(p=>'<circle cx="'+p.x+'" cy="'+p.y+'" r="4" fill="#ef4444" stroke="white" stroke-width="2"/>').join("");
    const legacyWeeklyChart = document.getElementById("weeklyPerformanceChart");
    if (legacyWeeklyChart) legacyWeeklyChart.innerHTML = '<div class="weekly-chart-bars">'+bars+'</div><svg class="weekly-due-line" viewBox="0 0 636 165" preserveAspectRatio="none"><polyline points="'+poly+'" fill="none" stroke="#ef4444" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>'+dots+'</svg>';
    // Weekly vertical grouped bars: Associate and Bank entries, Monday-Saturday or Friday on 2nd/4th Saturday weeks.
    const weeklyTrendMax = Math.max(1,...days.map(d=>d.assocCount),...days.map(d=>d.bankCount));
    const weeklyTrendHost = document.getElementById("weeklyEntryTrend");
    if (weeklyTrendHost) {
      weeklyTrendHost.innerHTML =
        '<div class="weekly-vertical-chart" style="grid-template-columns:repeat('+days.length+',minmax(0,1fr))">'+days.map(day=>{
          const assocHeight = day.assocCount ? Math.max(5,Math.round(day.assocCount/weeklyTrendMax*88)) : 0;
          const bankHeight = day.bankCount ? Math.max(5,Math.round(day.bankCount/weeklyTrendMax*88)) : 0;
          return '<div class="weekly-vertical-day"><div class="weekly-vertical-values"><strong class="assoc-count">'+day.assocCount+'</strong><strong class="bank-count">'+day.bankCount+'</strong></div><div class="weekly-vertical-track"><i class="weekly-vertical-bar assoc" style="height:'+assocHeight+'px"></i><i class="weekly-vertical-bar bank" style="height:'+bankHeight+'px"></i></div><small>'+escapeHtml(day.label)+'</small></div>';
        }).join("")+'</div>';
    }
    const renderAgentDashboard = (records) => {
      const map=new Map();
      records.entries.forEach(entry=>{
        if(entry.type!=="agent") return;
        const key=normalizeKey(entry.agentName), stat=allStats[key];
        if(!stat) return;
        const row=map.get(key)||{name:stat.name||entry.agentName,amount:0,paid:0,waived:0,entries:0,rejected:0};
        row.entries++;
        if(entry.status==="Rejected") row.rejected++;
        else row.amount+=getEntryAmount(entry,allStats);
        map.set(key,row);
      });
      records.payments.forEach(payment=>{
        const key=payment.agentKey||normalizeKey(payment.agentName), row=map.get(key);
        if(row) {
          if(payment.type==="waiver") row.waived+=Number(payment.waivedAmount)||0;
          else row.paid+=Number(payment.amount)||0;
        }
      });
      return Array.from(map.values()).map(row=>({...row,due:Math.max(0,row.amount-row.paid-row.waived)})).sort((a,b)=>b.amount-a.amount||b.entries-a.entries);
    };
    const renderAgentBars=(rows)=>{
      return rows.length?'<div class="dashboard-associate-list">'+rows.map(r=>'<div class="dashboard-associate-row"><strong class="dashboard-associate-name">'+escapeHtml(r.name)+'</strong><div class="dashboard-associate-metrics"><div><small>Total Entry</small><b>'+r.entries+'</b></div><div><small>Reject Entry</small><b>'+r.rejected+'</b></div><div><small>Amount</small><b>'+formatMoney(r.amount)+'</b></div><div><small>Due</small><b>'+formatMoney(r.due)+'</b></div></div></div>').join("")+'</div>':'<p class="dashboard-empty">No associate entries for this period.</p>';
    };
    const renderAgentTable = (rows) => rows.length ? '<table class="dashboard-data-table dashboard-associate-compact-table"><thead><tr><th>Name</th><th>Entry</th><th>Reject</th><th>Amt</th><th>Due</th></tr></thead><tbody>'+rows.map(r=>'<tr><td class="assoc-name-cell">'+escapeHtml(r.name)+'</td><td>'+r.entries+'</td><td class="assoc-reject-cell">'+r.rejected+'</td><td class="assoc-amount-cell">'+formatMoney(r.amount)+'</td><td class="assoc-due-cell">'+formatMoney(r.due)+'</td></tr>').join("")+'</tbody></table>' : '<p class="dashboard-empty">No associate entries for this period.</p>';
    const weeklyAgentRows=renderAgentDashboard(week);
    document.getElementById("weeklyAgentPerformance").innerHTML=renderAgentBars(weeklyAgentRows);
    document.getElementById("weeklyAgentTable").innerHTML=renderAgentTable(weeklyAgentRows);



    const monthDays = new Date(year,month+1,0).getDate();
    const monthWeeks = Array.from({length:Math.ceil(monthDays/7)},(_,w)=>{
      const start=w*7+1, end=Math.min(monthDays,start+6);
      const from=dateKeyForDate(new Date(year,month,start)), to=dateKeyForDate(new Date(year,month,end));
      const rec=filterWorkingRecords(accountingRecords(from,to));
      return {label:"W"+(w+1),agent:rec.entries.filter(e=>e.type==="agent"&&e.status!=="Rejected").length,bank:rec.entries.filter(e=>e.type==="bank").reduce((sum,e)=>sum+(Number(e.count||e.qty||e.pcs)>0?Number(e.count||e.qty||e.pcs):1),0)};
    });
    const monthTrendMax=Math.max(1,...monthWeeks.map(x=>x.agent),...monthWeeks.map(x=>x.bank));
    const monthTypeCounts = [
      {label:"ASSOC",value:monthRecords.entries.filter(e=>e.type==="agent" && e.status!=="Rejected").length,color:"#d5ad62"},
      {label:"BANK",value:monthRecords.entries.filter(e=>e.type==="bank").length,color:"#70a9e8"},
      {label:"BGL",value:monthRecords.entries.filter(e=>e.type==="bgl").length,color:"#70c79a"},
      {label:"EXP.",value:monthRecords.entries.filter(e=>e.type==="expense").length,color:"#e28b82"}
    ];
    const monthTypeTotal = monthTypeCounts.reduce((sum,item)=>sum+item.value,0);
    let donutOffset=0;
    const donutStops=monthTypeCounts.map(item=>{const start=donutOffset;donutOffset+=monthTypeTotal?item.value/monthTypeTotal*100:0;return item.color+" "+start+"% "+donutOffset+"%";}).join(",");
    const monthlyTrendDailyCounts=Array.from({length:monthDays},(_,i)=>{const key=dateKeyForDate(new Date(year,month,i+1)),rec=accountingRecords(key,key);return {day:i+1,assoc:rec.entries.filter(e=>e.type==="agent").length,bank:rec.entries.filter(e=>e.type==="bank").reduce((sum,e)=>sum+(Number(e.count||e.qty||e.pcs)>0?Number(e.count||e.qty||e.pcs):1),0)};}).filter(item=>item.assoc>0||item.bank>0);
    const monthlyTrendMax=Math.max(1,...monthlyTrendDailyCounts.map(x=>x.assoc),...monthlyTrendDailyCounts.map(x=>x.bank));
    document.getElementById("monthlyEntryTrend").innerHTML=monthlyTrendDailyCounts.length?'<div class="monthly-vertical-chart" style="--monthly-chart-columns:'+monthlyTrendDailyCounts.length+'">'+monthlyTrendDailyCounts.map(item=>{const ah=item.assoc?Math.max(3,Math.round(item.assoc/monthlyTrendMax*48)):0,bh=item.bank?Math.max(3,Math.round(item.bank/monthlyTrendMax*48)):0;return '<div class="monthly-vertical-day"><div class="monthly-vertical-values"><b class="assoc-count">'+item.assoc+'</b><b class="bank-count">'+item.bank+'</b></div><div class="monthly-vertical-track"><i class="assoc" style="height:'+ah+'px"></i><i class="bank" style="height:'+bh+'px"></i></div><small>'+item.day+'</small></div>';}).join("")+'</div>':'<p class="dashboard-empty">No Associate or Bank entries this month.</p>';

    const monthlyDailyCounts=Array.from({length:monthDays},(_,i)=>{
      const key=dateKeyForDate(new Date(year,month,i+1)),rec=accountingRecords(key,key);
      return {day:i+1,total:rec.entries.filter(e=>["agent","bank","bgl","expense"].includes(e.type)).length};
    });
    const monthlyLineMax=Math.max(1,...monthlyDailyCounts.map(x=>x.total));
    const monthlyLinePoints=monthlyDailyCounts.map((item,index)=>{
      const x=8+(index*284/Math.max(1,monthlyDailyCounts.length-1)),y=78-(item.total/monthlyLineMax*62);
      return x+","+y;
    }).join(" ");
    document.getElementById("monthlyDailyLine").innerHTML=
      '<svg viewBox="0 0 300 92" preserveAspectRatio="none"><polyline points="'+monthlyLinePoints+'" fill="none" stroke="#d5ad62" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>'+monthlyDailyCounts.map((item,index)=>{const x=8+(index*284/Math.max(1,monthlyDailyCounts.length-1)),y=78-(item.total/monthlyLineMax*62);return '<circle cx="'+x+'" cy="'+y+'" r="2.2" fill="#f0d28b"/>';}).join("")+'</svg><div class="monthly-line-axis"><span>1</span><span>10</span><span>20</span><span>'+monthDays+'</span></div>';
    const monthlyBarsMax=Math.max(1,...monthWeeks.map(x=>x.agent),...monthWeeks.map(x=>x.bank));
    document.getElementById("monthlyWeeklyBars").innerHTML=
      '<div class="monthly-weekly-bars">'+monthWeeks.map(item=>'<div class="monthly-week-column"><div class="monthly-week-pair"><i class="assoc" style="height:'+Math.max(item.agent?3:0,item.agent/monthlyBarsMax*100)+'%"></i><i class="bank" style="height:'+Math.max(item.bank?3:0,item.bank/monthlyBarsMax*100)+'%"></i></div><small>'+item.label+'</small><b>'+item.agent+'/'+item.bank+'</b></div>').join("")+'</div>';
    const monthlyAgentRows=renderAgentDashboard(monthRecords);
    document.getElementById("monthlyAgentPerformance").innerHTML=renderAgentBars(monthlyAgentRows);
    document.getElementById("monthlyAgentTable").innerHTML=renderAgentTable(monthlyAgentRows);
    const monthlyAgentAmount=monthRecords.entries.filter(e=>e.type==="agent"&&e.status!=="Rejected").reduce((sum,e)=>sum+getEntryAmount(e,allStats),0);
    const monthlyBankAmount=monthRecords.entries.filter(e=>e.type==="bank").reduce((sum,e)=>sum+getEntryAmount(e,allStats),0);
    document.getElementById("monthlyAccountingCards").innerHTML=renderDashboardAmountCards(dashboardAmountSummary(monthRecords,range.end));
    document.getElementById("allAccountingCards").innerHTML=renderDashboardAmountCards(dashboardAmountSummary(allRecords,today));
    const allCounts=[["ASSOCIATE",allRecords.entries.filter(e=>e.type==="agent").length],["BANK",allRecords.entries.filter(e=>e.type==="bank").length],["BGL",allRecords.entries.filter(e=>e.type==="bgl").length],["EXPENSE",allRecords.entries.filter(e=>e.type==="expense").length]];
    document.getElementById("allOverviewCounts").innerHTML=allCounts.map(([label,count])=>'<div class="dashboard-all-count"><span>'+label+'</span><strong>'+count+'</strong></div>').join("");
    const previousDate = new Date(year,month-1,1);
    const previousRange = monthRange(previousDate.getFullYear(),previousDate.getMonth());
    const previous = accountingRecords(previousRange.start,previousRange.end);
    const rows = [["Total amount",monthRecords.amount,previous.amount],["Collected",monthRecords.paid,previous.paid],["Entries",monthRecords.entries.length,previous.entries.length]];
    document.getElementById("monthlyComparison").innerHTML = rows.map(([label,current,prior]) => {
      const scale=Math.max(1,current,prior);
      return '<div class="comparison-row"><span>'+label+'</span><div class="comparison-bars"><span class="comparison-current" style="width:'+current/scale*100+'%"></span><span class="comparison-previous" style="width:'+prior/scale*100+'%"></span></div><strong>'+(label==="Entries"?current:formatMoney(current))+'</strong><small>Prev: '+(label==="Entries"?prior:formatMoney(prior))+'</small></div>';
    }).join("")+'<div class="chart-legend"><span><i class="legend-current"></i>'+escapeHtml(monthName)+' '+year+'</span><span><i class="legend-previous"></i>'+previousDate.toLocaleString("en-IN",{month:"short",year:"numeric"})+'</span></div>';
    renderCompactDeskDashboard();
  }

  // ---------- Session & Auth ----------
  function getCurrentStaff() {
    const session = readJSON(STORAGE_KEYS.CURRENT_STAFF, null);
    if (!session) return null;
    // A successful cloud login has already been verified by the server.
    // Do not block the UI because the locally cached staff list is stale or not yet synced.
    if (sessionStorage.getItem(CLOUD_SESSION_KEY) && session.name) {
      const verifiedRole = String(session.role || "OPERATOR").toUpperCase();
      return {
        ...session,
        mobileNumber: session.mobileNumber || session.id || "",
        bankName: session.bankName || session.bank || "",
        branchName: session.branchName || session.branch || "",
        role: verifiedRole
      };
    }

    const staff = readJSON(STORAGE_KEYS.STAFF, []).find(
      (member) => normalizeKey(member.mobileNumber || member.id) === normalizeKey(session.mobileNumber || session.id)
    );
    const staffRole = String(staff && staff.role || "OPERATOR").toUpperCase();
    const sessionRole = String(session.role || "OPERATOR").toUpperCase();
    const staffRoles = ["STAFF", "OPERATOR", "SUPERVISOR"];
    const sameRole = staffRole === sessionRole || (staffRoles.includes(staffRole) && staffRoles.includes(sessionRole));
    const activeStatus = String(staff && staff.status || "Active").trim().toLowerCase() === "active";
    if (!staff || !activeStatus || !sameRole) {
      localStorage.removeItem(STORAGE_KEYS.CURRENT_STAFF);
      return null;
    }

    const current = {
      id: staff.id,
      name: staff.name,
      mobileNumber: staff.mobileNumber || staff.id,
      bankName: staff.bankName || staff.bank || "",
      branchName: staff.branchName || staff.branchName || staff.branch || "",
      bank: staff.bankName || staff.bank || "",
      branch: staff.branchName || staff.branch || "",
      photo: staff.photo || "",
      role: sessionRole
    };
    if (JSON.stringify(current) !== JSON.stringify(session)) {
      writeJSON(STORAGE_KEYS.CURRENT_STAFF, current);
    }
    return current;
  }

  function updateAuthUI() {
    const current = getCurrentStaff();
    const loginSection = document.getElementById("loginSection");
    const mainApp = document.getElementById("mainApp");
    const bottomNav = document.getElementById("bottomNav");
    const headerBranch = document.getElementById("headerBranch");
    const syncFooter = document.getElementById("deskSyncFooter");
    const brandAction = document.getElementById("brandAction");
    const staffProfile = document.getElementById("staffProfile");
    const operatorPhoto = document.getElementById("operatorPhoto");
    const operatorName = document.getElementById("operatorName");
    const avatarInitials = document.getElementById("staffAvatarInitials");

    if (current) {
      loginSection.classList.add("hidden");
      const isAdminAccount = String(current.role || "").trim().toUpperCase() === "ADMIN";
      // Keep the app shell visible so the Admin Panel modal can render normally.
      // Admin sees the existing Admin Panel only; staff navigation remains hidden.
      mainApp.classList.remove("hidden");
      bottomNav.classList.toggle("hidden", isAdminAccount);
      brandAction.setAttribute("aria-label", current.role === "ADMIN" ? "Open Admin Panel" : "AS Aadhaar Desk");
      brandAction.disabled = current.role !== "ADMIN";
      document.querySelectorAll(".nav-item[data-tab=\"payment\"]").forEach((item) => item.classList.remove("hidden"));
      const salaryTab = document.getElementById("tabSalary");
      if (salaryTab) salaryTab.classList.toggle("hidden", current.role !== "ADMIN");
      staffProfile.classList.remove("hidden");
      operatorPhoto.src = current.photo || "";
      operatorPhoto.classList.toggle("hidden", !current.photo);
      avatarInitials.textContent = staffInitials(current.name);
      avatarInitials.classList.toggle("hidden", Boolean(current.photo));
      operatorName.textContent = current.name;
      document.getElementById("operatorLogoutAction").setAttribute("aria-label", current.name + " account options");
      document.getElementById("operatorRole").textContent = current.role;
      document.getElementById("accountMenuName").textContent = current.name;
      document.getElementById("accountMenuRole").textContent = current.role;
      headerBranch.textContent = [current.bankName, current.branchName].filter(Boolean).join(" • ");
      syncFooter.classList.toggle(
        "hidden",
        document.querySelector(".nav-item.active")?.dataset.tab !== "entry"
      );
      refreshAllViews();
    } else {
      loginSection.classList.remove("hidden");
      mainApp.classList.add("hidden");
      bottomNav.classList.add("hidden");
      brandAction.setAttribute("aria-label", "Open Admin");
      staffProfile.classList.add("hidden");
      document.getElementById("accountMenu").classList.add("hidden");
      document.getElementById("operatorLogoutAction").setAttribute("aria-expanded", "false");
      operatorPhoto.src = "";
      document.getElementById("operatorRole").textContent = "";
      operatorPhoto.classList.add("hidden");
      avatarInitials.classList.add("hidden");
      syncFooter.classList.add("hidden");
      headerBranch.textContent = "AADHAAR DATA ENTRY PORTAL";
    }
  }

  function showLoginLoadingWelcome(name) {
    let estimate = 7;
    try { estimate = Math.max(3, Math.min(60, Math.ceil(Number(localStorage.getItem("asLoginLoadSeconds")) || 7))); } catch (_) {}
    const overlay = document.createElement("div");
    overlay.id = "loginLoadingWelcome";
    overlay.setAttribute("role", "status");
    overlay.setAttribute("aria-live", "polite");
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;overflow:hidden;background:radial-gradient(ellipse at 15% 5%,#b9e1ff 0%,transparent 55%),radial-gradient(ellipse at 90% 90%,#9bc8f7 0%,transparent 55%),#f5faff;color:#12345b;font-family:inherit";
    overlay.innerHTML = `<div style="width:min(100%,420px);max-height:100%;box-sizing:border-box;padding:clamp(12px,3vh,28px) 18px;text-align:center;border:1px solid #b6d6f4;border-radius:28px;background:linear-gradient(142deg,#ffffffef 0%,#ffffffd9 25%,#ebf6ffcc 48%,#c9e3ffdc 51%,#f8fcffef 72%,#ffffffeb 96%);backdrop-filter:blur(24px);box-shadow:inset 0 3px 3px #fff,inset 0 -5px 9px #81b4df55,0 18px 30px -12px #28599288,0 6px 14px #315d9340;display:flex;flex-direction:column;align-items:center;gap:clamp(5px,1.5vh,14px)">
    <img src="as-infotech-logo.png" alt="A.S INFOTECH" style="width:clamp(76px,18dvh,132px);height:clamp(76px,18dvh,132px);object-fit:contain;filter:drop-shadow(0 4px 8px #6ba9db88)">
    <strong style="font-size:clamp(19px,3.5vh,27px);color:#800040;font-weight:850;letter-spacing:.5px">AS AADHAAR DESK</strong>
    <div style="font-size:12px;letter-spacing:3px;color:#a00075;font-weight:800">WELCOME</div>
    <strong data-welcome-name style="font-size:clamp(26px,5vh,40px);color:#b00085;font-weight:900;overflow-wrap:anywhere"></strong>
    <div style="color:#137a45;font-size:12px;font-weight:750">✓ Login Successful</div>
    <svg width="128" height="128" viewBox="0 0 200 200" aria-hidden="true" style="max-height:24dvh;overflow:visible">
      <defs>
        ${["#ed254e","#ff8811","#e8bc16","#16b86a","#168ce6","#5041c9","#c12acb"].map((c,i)=>`<linearGradient id="welcomeGem${i}" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fff"/><stop offset=".25" stop-color="${c}" stop-opacity=".3"/><stop offset=".5" stop-color="${c}"/><stop offset=".8" stop-color="${c}" stop-opacity=".75"/><stop offset="1" stop-color="#fff"/></linearGradient>`).join("")}
        <linearGradient id="welcomeDigitGlass" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#ffe3fa"/><stop offset=".23" stop-color="#ff83dc"/><stop offset=".48" stop-color="#d50091"/><stop offset=".52" stop-color="#85004e"/><stop offset=".8" stop-color="#e82cb0"/><stop offset="1" stop-color="#78004c"/></linearGradient>
      </defs>
      <g data-gems style="transform-origin:100px 100px;animation:welcomeGemSpin 3s linear infinite">
      ${["#ed254e","#ff8811","#e8bc16","#16b86a","#168ce6","#5041c9","#c12acb"].map((c,i)=>`<g transform="translate(${100+74*Math.sin(i*2*Math.PI/7)} ${100-74*Math.cos(i*2*Math.PI/7)}) rotate(${i*360/7})"><path d="M-12 -8 L-6 -14 L7 -14 L13 -5 L9 10 L0 15 L-11 8Z" fill="${c}" opacity=".25" transform="translate(1 4)"/><path d="M-12 -8 L-6 -14 L7 -14 L13 -5 L9 10 L0 15 L-11 8Z" fill="url(#welcomeGem${i})" stroke="${c}"/><path d="M-6 -14 L7 -14 L5 -5 L-5 -5Z" fill="#fff" opacity=".9"/><path d="M7 -14 L13 -5 L9 10 L4 5 L5 -5Z" fill="${c}"/><path d="M-5 -5 L5 -5 L4 5 L-4 5Z" fill="#fff" opacity=".48"/><path d="M-12 -8 L-6 -14 L7 -14 M-5 -5 L-4 5 L0 15" stroke="#fff" stroke-width="1.5" fill="none"/></g>`).join("")}
      </g><g data-digits></g>
    </svg>
    <style>@keyframes welcomeGemSpin{to{transform:rotate(360deg)}} </style>
    <strong data-loading-label style="font-size:14px;color:#365879;font-weight:650">Loading your workspace...</strong>
    <div style="font-size:12px;color:#752d65">Please wait a few seconds</div>
    <div style="font-size:9px;letter-spacing:2px;color:#294665">SECURE • FAST • RELIABLE</div></div>`;
    overlay.querySelector("[data-welcome-name]").textContent = name || "Welcome";
    document.body.appendChild(overlay);
    const started = performance.now();
    const label = overlay.querySelector("[data-loading-label]");
    const digits = overlay.querySelector("[data-digits]");
    const ns = "http://www.w3.org/2000/svg";
    const segments = ["4,0 36,0 40,4 36,9 4,9 0,4","36,5 40,9 40,34 36,38 31,34 31,10","36,40 40,44 40,69 36,73 31,69 31,45","4,70 36,70 40,75 36,79 4,79 0,75","4,40 9,45 9,69 4,73 0,69 0,44","4,5 9,10 9,34 4,38 0,34 0,9","5,35 35,35 39,39 35,44 5,44 1,39"];
    const codes = ["012345","12","01643","01623","5612","05623","056423","012","0123456","012356"];
    function draw(value, delay) {
      const g = document.createElementNS(ns,"g");
      const str = String(value);
      const scale = str.length > 1 ? .94 : 1.12;
      g.setAttribute("transform","translate("+(100-(str.length*46-6)*scale/2)+" "+(100-39.5*scale)+") scale("+scale+")");
      g.style.opacity="0";
      for(let j=0;j<str.length;j++){
        const n=Number(str[j]);
        const cell=document.createElementNS(ns,"g");
        cell.setAttribute("transform","translate("+(j*46)+" 0)");
        for(const k of codes[n] || ""){
          const poly=document.createElementNS(ns,"polygon");
          poly.setAttribute("points",segments[Number(k)]);
          poly.setAttribute("fill","url(#welcomeDigitGlass)");
          poly.setAttribute("stroke","#a00071");
          poly.setAttribute("stroke-width",".7");
          cell.appendChild(poly);
        }
        g.appendChild(cell);
      }
      digits.appendChild(g);
      if(g.animate) g.animate([{opacity:1},{opacity:1,offset:.999},{opacity:0}],{duration:1000,delay,fill:"none"});
      return g;
    }
    const animated = typeof digits.animate === "function";
    if(animated) for(let i=0;i<estimate;i++) draw(estimate-i,i*1000);
    let last = -1;
    const timer = setInterval(()=>{
      const remaining=Math.max(0,estimate-Math.floor((performance.now()-started)/1000));
      if(!animated && remaining!==last && remaining){digits.replaceChildren();draw(remaining,0).style.opacity="1";}
      if(!remaining) label.textContent="Finalizing workspace...";
      last=remaining;
    },100);
    if(!animated) draw(estimate,0).style.opacity="1";
    return (completed = false) => {
      clearInterval(timer);
      if (completed) {
        try { localStorage.setItem("asLoginLoadSeconds", String((performance.now() - started) / 1000)); } catch (_) {}
      }
      overlay.remove();
    };
  }

  async function handleLogin(e) {
    e.preventDefault();
    const pinInput = document.getElementById("loginPin");
    const pin = String(pinInput?.value || "");
    const errEl = document.getElementById("loginError");
    const button = document.getElementById("loginBtn");
    errEl.classList.add("hidden");
    if (!/^[0-9]{4}$/.test(pin)) {
      errEl.textContent = "Please enter your 4-digit PIN.";
      errEl.classList.remove("hidden");
      return;
    }
    button.disabled = true;
    button.textContent = "Logging in…";
    let closeWelcome = null;
    let loginCompleted = false;
    try {
      const result = await callCloudApi("login", null, { pin });
      sessionStorage.setItem(CLOUD_SESSION_KEY, result.sessionToken);
      const profile = result.profile || {};
      const role = String(profile.role || "").toUpperCase();
      if (!["ADMIN", "STAFF"].includes(role)) throw new Error("The server returned an invalid account role.");
      button.textContent = "Loading workspace…";
      closeWelcome = showLoginLoadingWelcome(role === "ADMIN" ? "Dulcis Puer Rex" : profile.name);
      if (pinInput) { pinInput.value = ""; pinInput.blur(); }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const revision = await getSnapshotRevision();
      let merged;
      if (snapshotIsCurrent(profile, revision)) {
        merged = { staff: readJSON(STORAGE_KEYS.STAFF, []) };
      } else {
        const data = await loadCloudPages();
        await new Promise(resolve => setTimeout(resolve, 0));
        merged = applyCloudData(data, profile);
        rememberVerifiedSnapshot(profile, revision, data, merged);
      }
      cloudSharedLastRefreshAt = Date.now();
      cloudAgentLastRefreshAt = Date.now();
      removeRetiredPlaceholderAssociates();
      const matched = role === "ADMIN" ? profile : merged.staff.find((staff) =>
        String(staff.id || "") === String(profile.id || "") ||
        String(staff.customId || "").trim().toLowerCase() === String(profile.customId || "").trim().toLowerCase()
      );
      if (!matched) throw new Error("Login succeeded but the Staff profile was not returned.");
      writeJSON(STORAGE_KEYS.CURRENT_STAFF, {
        id: matched.id || profile.id,
        name: matched.name || profile.name,
        mobileNumber: matched.mobileNumber || profile.mobileNumber || matched.id,
        bankName: matched.bankName || matched.bank || profile.bankName || "",
        branchName: matched.branchName || matched.branch || profile.branchName || "",
        bank: matched.bankName || matched.bank || profile.bankName || "",
        branch: matched.branchName || matched.branch || profile.branchName || "",
        photo: matched.photo || "",
        role
      });
      adminUnlocked = role === "ADMIN";
      adminSessionPin = role === "ADMIN" ? "SESSION" : "";
      document.getElementById("loginForm").reset();
      showToast(`Welcome, ${role === "ADMIN" ? "Dulcis Puer Rex" : matched.name}! D1 data loaded.`);
      const staffWelcomeName = document.getElementById("staffWelcomeName");
      if (staffWelcomeName && role === "ADMIN") staffWelcomeName.textContent = "Dulcis Puer Rex";
      const adminWelcomeName = document.getElementById("adminWelcomeName");
      if (adminWelcomeName) adminWelcomeName.textContent = "Dulcis Puer Rex";
      if (role === "ADMIN") {
        updateAuthUI();
        document.getElementById("staffWelcomeScreen")?.classList.add("hidden");
        document.querySelectorAll("#mainApp .tab-panel").forEach(panel => panel.classList.add("hidden"));
        document.getElementById("tabDashboard")?.classList.add("hidden");
        document.getElementById("bottomNav")?.classList.add("hidden");
        document.getElementById("adminStartChoiceModal")?.classList.add("hidden");
        document.getElementById("adminPanelModal").classList.remove("hidden");
        switchAdminTab("viewdesk");
      } else {
        switchMainTab("dashboard");
        updateAuthUI();
      }
      loginCompleted = true;
    } catch (error) {
      sessionStorage.removeItem(CLOUD_SESSION_KEY);
      localStorage.removeItem(STORAGE_KEYS.CURRENT_STAFF);
      errEl.textContent = error.message || String(error);
      errEl.classList.remove("hidden");
    } finally {
      if (closeWelcome) closeWelcome(loginCompleted);
      button.disabled = false;
      button.textContent = "Login";
      if (pinInput) pinInput.value = "";
    }
  }

  async function handleLogout() {
    try { await callCloudApi("logout"); } catch (error) { console.warn("D1 logout request failed:", error); }
    sessionStorage.removeItem(CLOUD_SESSION_KEY);
    localStorage.removeItem(STORAGE_KEYS.CURRENT_STAFF);
    adminUnlocked = false;
    adminSessionPin = "";
    document.getElementById("adminPanelModal").classList.add("hidden");
    updateAuthUI();
    showToast("Logged out successfully.");
  }

  // ---------- Navigation ----------
  function switchMainTab(tabName, showStaffWelcome = false) {
    const welcomeScreen = document.getElementById("staffWelcomeScreen");
    if (welcomeScreen) welcomeScreen.classList.toggle("hidden", !showStaffWelcome);
    const brandHeading = document.getElementById("brandHeading");
    if (brandHeading) brandHeading.textContent = tabName === "dashboard" ? "AS Aadhaar Desk" : "AS INFOTECH";
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    document.getElementById("tabDashboard").classList.toggle("hidden", tabName !== "dashboard");
    document.getElementById("tabEntry").classList.toggle("hidden", tabName !== "entry");
    document.getElementById("tabView").classList.toggle("hidden", tabName !== "view");
    document.getElementById("tabPayment").classList.toggle("hidden", tabName !== "payment");
    document.getElementById("tabSalary").classList.toggle("hidden", tabName !== "salary");
    document.getElementById("tabLogs").classList.toggle("hidden", tabName !== "logs");
    document.getElementById("tabDue").classList.toggle("hidden", tabName !== "due");
    if (showStaffWelcome) {
      ["tabDashboard","tabEntry","tabView","tabPayment","tabSalary","tabLogs","tabDue"].forEach((id) => {
        const panel = document.getElementById(id);
        if (panel) panel.classList.add("hidden");
      });
      document.querySelectorAll(".nav-item").forEach((btn) => btn.classList.remove("active"));
      const current = getCurrentStaff();
      const welcomeName = document.getElementById("staffWelcomeName");
      if (welcomeName) welcomeName.textContent = current && current.role === "ADMIN" ? "Dulcis Puer Rex" : (current && current.name ? current.name : "Staff");
      document.getElementById("deskSyncFooter").classList.add("hidden");
      if (brandHeading) brandHeading.textContent = "AS Aadhaar Desk";
      return;
    }
    document.getElementById("deskSyncFooter").classList.toggle("hidden", tabName !== "entry" || !getCurrentStaff());

    if (tabName === "entry") switchEntryMode("agent");
    const activeUser = getCurrentStaff();
    if (activeUser && activeUser.role !== "ADMIN" && tabName === "salary") tabName = "view";
    if (tabName === "dashboard") {
      try {
        renderDashboard();
      } catch (error) {
        console.error("Desk dashboard render failed:", error);
        const dashboard = document.getElementById("tabDashboard");
        if (dashboard) {
          let notice = document.getElementById("dashboardRenderError");
          if (!notice) {
            notice = document.createElement("div");
            notice.id = "dashboardRenderError";
            notice.className = "dashboard-empty";
            dashboard.appendChild(notice);
          }
          notice.textContent = "Dashboard data is loading. Please refresh once.";
        }
      }
    } else if (tabName === "view") {
      renderViewTab();
    } else if (tabName === "due") {
      renderDueTab();
    } else if (tabName === "payment") {
      renderPaymentTab();
    } else if (tabName === "salary") {
      renderSalaryTab();
    } else if (tabName === "logs") {
      renderLedgerTab();
      renderReportsTab();
    } else {
      updateCounters();
    }
  }

  function switchLogsView(view) {
    const allowed = ["daily", "ledger", "reports", "withdrawal"];
    if (!allowed.includes(view)) view = "daily";
    document.querySelectorAll("#adminSubNav [data-admin-subtab]").forEach((button) => {
      const active = button.dataset.adminSubtab === view;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    const views = { daily:"logsDailyView", ledger:"logsLedgerView", reports:"logsReportsView", withdrawal:"logsWithdrawalView" };
    Object.entries(views).forEach(([key,id]) => {
      const panel = document.getElementById(id);
      if (!panel) return;
      const active = key === view;
      panel.classList.toggle("hidden", !active);
      panel.style.setProperty("display", active ? "block" : "none", "important");
    });
    const logsRoot = document.getElementById("tabLogs");
    if (logsRoot) {
      logsRoot.classList.remove("hidden");
      logsRoot.style.setProperty("display", "block", "important");
    }
    if (view === "daily") { renderDailyClosingTab(); loadAdminReportLogs("daily"); }
    else if (view === "ledger") renderLedgerTab();
    else if (view === "reports") renderReportsTab();
    else if (view === "withdrawal") renderWeeklyWithdrawalLedger(document.getElementById("dailyClosingDate")?.value || todayDateKey());
  }

  function switchSettingsHistory(view) {
    if (!["login","audit"].includes(view)) view = "login";
    const settings = document.getElementById("adminTabSettings");
    if (!settings) return;
    settings.querySelectorAll("[data-settings-history]").forEach(button => {
      const active = button.dataset.settingsHistory === view;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    const panels = {login:"logsLoginView", audit:"logsAuditView"};
    Object.entries(panels).forEach(([key,id]) => {
      const panel = document.getElementById(id);
      if (!panel) return;
      const active = key === view;
      panel.classList.toggle("hidden", !active);
      panel.style.setProperty("display", active ? "block" : "none", "important");
    });
    loadAdminReportLogs(view);
  }

  function switchEntryMode(mode) {
    const picker = document.getElementById("entryTypePicker");
    const entryForms = {
      agent: document.getElementById("formAgentEntry"),
      bank: document.getElementById("formBankEntry"),
      bgl: document.getElementById("formBglEntry"),
      expense: document.getElementById("formExpenseEntry")
    };
    // Always close every entry form first, then open only the selected one.
    Object.entries(entryForms).forEach(([key, form]) => {
      if (!form) return;
      const active = Boolean(mode) && key === mode;
      form.classList.toggle("hidden", !active);
      form.toggleAttribute("hidden", !active);
      form.setAttribute("aria-hidden", String(!active));
      // Inline important display is the single source of truth for entry-mode visibility.
      form.style.setProperty("display", active ? "grid" : "none", "important");
    });
    if (picker) {
      picker.classList.remove("hidden");
      picker.style.removeProperty("display");
      document.querySelectorAll("[data-entry-type]").forEach(b=>{b.classList.toggle("is-selected",b.dataset.entryType===mode);b.setAttribute("aria-pressed",String(b.dataset.entryType===mode));});
    }
    if (mode === "expense" && !document.getElementById("expenseEntryDate").value) {
      document.getElementById("expenseEntryDate").value = todayDateKey();
    }
  }

  function switchViewSubtab(viewName) {
    document.querySelectorAll(".subtab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === viewName);
    });
    document.getElementById("viewTotalPanel").classList.toggle("hidden", viewName !== "total");
    document.getElementById("viewAgentPanel").classList.toggle("hidden", viewName !== "agent");
    renderViewTab();
  }

  // ---------- Entry Tab Logic ----------
  function updateCounters() {
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const syncedIds = new Set(readJSON(STORAGE_KEYS.SYNCED_ENTRY_IDS, []));
    const syncedCount = entries.filter((entry) => syncedIds.has(entry.id)).length;
    document.getElementById("syncedCount").textContent = String(syncedCount);
    document.getElementById("unuploadedCount").textContent = String(entries.length - syncedCount);
  }

 function populateAgentDatalist() {
   const input = document.getElementById("agentNameInput");
   const box = document.getElementById("agentNameSuggestions");
   if (!input || !box) return;
   // Move the dropdown to BODY so transformed form/card containers cannot force it below the input.
   if (box.parentElement !== document.body) document.body.appendChild(box);
   const query = String(input.value || "").trim();
   const agents = readJSON(STORAGE_KEYS.AGENTS, {});
   const unique = new Map();
   Object.values(agents && typeof agents === "object" ? agents : {}).forEach(agent => {
     const name = String(agent && agent.name || "").trim();
     const key = normalizeKey(name);
     if (name && key && !["xxx", "yyy", "zzz"].includes(key) && !unique.has(key)) unique.set(key, name);
   });
   if (!query) { box.innerHTML = ""; box.classList.add("hidden"); return; }
   const matches = [...unique.entries()].filter(([key,name]) => key.startsWith(normalizeKey(query)) || normalizeKey(name).startsWith(normalizeKey(query))).sort((a,b)=>a[1].localeCompare(b[1]));
   if (!matches.length) { box.innerHTML = ""; box.classList.add("hidden"); return; }
   box.innerHTML = matches.map(([key,name]) => '<button type="button" class="associate-suggestion-item" data-associate-name="' + escapeHtml(name) + '">' + escapeHtml(name) + '</button>').join("");
   box.classList.remove("hidden");
   // Anchor the suggestion panel to the input and force it above the field.
   const rect = input.getBoundingClientRect();
   const panelHeight = Math.min(box.scrollHeight || 168, 168);
   box.style.setProperty("position", "fixed", "important");
   box.style.setProperty("left", rect.left + "px", "important");
   box.style.setProperty("width", rect.width + "px", "important");
   box.style.setProperty("top", Math.max(8, rect.top - panelHeight - 6) + "px", "important");
   box.style.setProperty("bottom", "auto", "important");
   box.style.setProperty("z-index", "2147483000", "important");
 }

  function getSelectedWorkChips(containerId) {
    const chips = document.querySelectorAll(`#${containerId} .chip-btn.selected`);
    return Array.from(chips).map((c) => c.dataset.work);
  }

  function clearWorkChips(containerId) {
    document.querySelectorAll(`#${containerId} .chip-btn`).forEach((c) => {
      c.classList.remove("selected");
    });
  }



const duplicateEntryApprovals = new Set();
function duplicateEntrySignature(entry) {
  return JSON.stringify({type:entry.type||"",dateKey:entry.dateKey||"",staffId:entry.staffId||"",customerName:normalizeKey(entry.customerName||""),associate:normalizeKey(entry.agentName||entry.associateName||""),workDetails:(Array.isArray(entry.workDetails)?entry.workDetails:[]).map(value=>normalizeKey(value)).sort(),status:entry.status||"",amount:Number(entry.amount)||0,bglAmount:Number(entry.bglAmount)||0,bglDeposit:Number(entry.bglDeposit)||0,welfare:Number(entry.welfare)||0,fuel:Number(entry.fuel)||0,stationery:Number(entry.stationery)||0,total:Number(entry.total)||0});
}
function confirmDuplicateEntryBeforeSave(entry, entries, formId) {
  const signature=duplicateEntrySignature(entry);
  if(duplicateEntryApprovals.has(signature)){duplicateEntryApprovals.delete(signature);return false;}
  if(!entries.some(existing=>existing&&existing.id!==entry.id&&duplicateEntrySignature(existing)===signature))return false;
  openConfirm("A similar entry already exists for this date. Do you still want to save this entry?",()=>{
    duplicateEntryApprovals.add(signature);
    const form=document.getElementById(formId);
    if(form&&typeof form.requestSubmit==="function")form.requestSubmit();else duplicateEntryApprovals.delete(signature);
  });
  return true;
}

function handleAgentEntrySubmit(e) {
    e.preventDefault();
    const staff = getCurrentStaff();
    if (!staff) return;

    const customerName = document.getElementById("agentCustomerName").value.trim();
    const workDetails = getSelectedWorkChips("agentWorkChips");
    const agentInput = document.getElementById("agentNameInput");
    const agentName = String(agentInput && agentInput.value || "").trim();

    const activeStatusBtn = document.querySelector("#agentStatusGroup .status-btn.active");
    const status = activeStatusBtn ? activeStatusBtn.dataset.status : "";

    if (!customerName) {
      showToast("Please enter Customer Name.", "error");
      return;
    }

    if (workDetails.length === 0) {
      showToast("Please select at least one Work Detail.", "error");
      return;
    }

    if (!status) {
      showToast("Please select Entry Status.", "error");
      return;
    }

    if (!agentName) {
      showToast("Please enter Associate name.", "error");
      return;
    }

    const selectedAgentKey = normalizeKey(agentName);
    const registeredAgentName = getRegisteredAgentName(agentName);
    // A staff member may enter a new Associate name directly. Register it
    // automatically on successful submission, without changing existing records.
    const finalAssociateName = canonicalAssociateName(registeredAgentName || agentName);
    if (["xxx", "yyy", "zzz"].includes(normalizeKey(finalAssociateName))) {
      showToast("XXX, YYY ও ZZZ আর ব্যবহার করা যাবে না।", "error");
      return;
    }
    const now = new Date();
    const entry = {
      id: uid(),
      type: "agent",
      customerName,
      workDetails: [workDetails[0]],
      agentName: finalAssociateName,
      status,
      timestamp: now.toISOString(),
      dateKey: todayDateKey(),
      staffId: staff.id,
      staffName: staff.name,
      bankName: staff.bankName || staff.bank || "",
      branchName: staff.branchName || staff.branch
    };

    migrateMunnaAssociateAlias();
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    if (confirmDuplicateEntryBeforeSave(entry, entries, "formAgentEntry")) return;

    if (!getRegisteredAgentName(finalAssociateName)) {
      const agents = readJSON(STORAGE_KEYS.AGENTS, {});
      const newKey = normalizeKey(finalAssociateName);
      if (!Object.values(agents).some((item) => item && normalizeKey(item.name) === newKey)) {
        const defaultRate = newKey === normalizeKey("Pranab") ? 230 : (newKey === normalizeKey("Munna P") ? 200 : 250);
        agents[newKey] = { name: finalAssociateName, rate: defaultRate };
        writeJSON(STORAGE_KEYS.AGENTS, agents);
      }
    }

    entries.unshift(entry);
    writeJSON(STORAGE_KEYS.ENTRIES, entries);

    document.getElementById("formAgentEntry").reset();
    if (agentInput) agentInput.value = "";
    const agentSuggestionBox = document.getElementById("agentNameSuggestions");
    if (agentSuggestionBox) { agentSuggestionBox.innerHTML = ""; agentSuggestionBox.classList.add("hidden"); }
    clearWorkChips("agentWorkChips");

    document.querySelectorAll("#agentStatusGroup .status-btn").forEach((b) => {
      b.classList.remove("active");
    });

    updateCounters();
    populateAgentDatalist();
    showToast("Associate Entry saved on this device · Pending Cloud Sync.");
  }

  function handleBankEntrySubmit(e) {
    e.preventDefault();
    const staff = getCurrentStaff();
    if (!staff) return;

    const customerName = document.getElementById("bankCustomerName").value.trim();
    const customerMobile = document.getElementById("bankCustomerMobile").value.trim();
    const workDetails = getSelectedWorkChips("bankWorkChips");
    const amountRaw = document.getElementById("bankAmount").value;
    const amount = Number(amountRaw);
    const remarks = document.getElementById("bankRemarks").value.trim();

    if (!customerName) {
      showToast("Please enter Customer Name.", "error");
      return;
    }
    if (customerMobile && !/^[0-9]{10}$/.test(customerMobile)) {
      showToast("Enter a valid 10-digit mobile number, or leave it blank.", "error");
      return;
    }
    if (workDetails.length === 0) {
      showToast("Please select at least one Work Detail.", "error");
      return;
    }
    if (amountRaw === "" || Number.isNaN(amount) || amount < 0) {
      showToast("Please enter a valid Amount.", "error");
      return;
    }

    const now = new Date();
    const entry = {
      id: uid(),
      type: "bank",
      customerName,
      customerMobile,
      workDetails,
      amount,
      remarks,
      timestamp: now.toISOString(),
      dateKey: todayDateKey(),
      staffId: staff.id,
      staffName: staff.name,
      bankName: staff.bankName || staff.bank || "",
      branchName: staff.branchName || staff.branch
    };

    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    if (confirmDuplicateEntryBeforeSave(entry, entries, "formBankEntry")) return;
    entries.unshift(entry);
    writeJSON(STORAGE_KEYS.ENTRIES, entries);

    document.getElementById("formBankEntry").reset();
    clearWorkChips("bankWorkChips");
    updateCounters();
    showToast("Bank Entry saved on this device · Pending Cloud Sync.");
  }

  let currentBglSlipName = "";
  let currentBglSlipData = "";
  let currentBglSlipLoading = false;

  function handleBglFileChange(e) {
    const file = e.target.files && e.target.files[0];
    const preview = document.getElementById("bglSlipPreview");
    if (!file) {
      currentBglSlipName = "";
      currentBglSlipData = "";
      currentBglSlipLoading = false;
      preview.classList.add("hidden");
      preview.textContent = "";
      return;
    }
    currentBglSlipName = "";
    currentBglSlipData = "";
    currentBglSlipLoading = false;
    preview.classList.add("hidden");
    preview.textContent = "";
    if (!(file.type.startsWith("image/") || file.type === "application/pdf")) {
      e.target.value = "";
      showToast("Attach an image or PDF slip.", "error");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      e.target.value = "";
      showToast("BGL slips must be 5 MB or smaller. Please compress larger files.", "error");
      return;
    }
    currentBglSlipName = file.name;
    preview.textContent = `Attached: ${file.name}`;
    preview.classList.remove("hidden");
    currentBglSlipLoading = true;
    const reader = new FileReader();
    reader.onload = () => {
      currentBglSlipData = String(reader.result || "");
      currentBglSlipLoading = false;
    };
    reader.onerror = () => {
      currentBglSlipData = "";
      currentBglSlipLoading = false;
      currentBglSlipName = "";
      preview.classList.add("hidden");
      showToast("Could not read the BGL slip attachment.", "error");
    };
    reader.readAsDataURL(file);
  }

  function updateBglDuePreview() {
    const amount = Number(document.getElementById("bglAmount")?.value) || 0;
    const deposit = Number(document.getElementById("bglDeposit")?.value) || 0;
    const due = Math.max(0, amount - deposit);
    const output = document.getElementById("bglDuePreview");
    if (output) output.textContent = formatMoney(due);
  }

  function handleBglEntrySubmit(e) {
    e.preventDefault();
    const staff = getCurrentStaff();
    if (!staff) return;
    if (currentBglSlipLoading) {
      showToast("Wait for the BGL slip to finish loading before submitting.", "error");
      return;
    }
    if (document.getElementById("bglSlipFile").files.length && !currentBglSlipData) {
      showToast("The BGL slip could not be attached. Choose the file again.", "error");
      return;
    }

    // BGL slips are mandatory. Prevent saving without an attached, fully loaded file.
    if(!currentBglSlipData || !currentBglSlipName){
      showToast("BGL Slip photo or PDF is required. Attach a slip before saving.", "error");
      document.getElementById("bglSlipFile")?.focus();
      return;
    }

    const bglAmountRaw = document.getElementById("bglAmount").value;
    const bglDepositRaw = document.getElementById("bglDeposit").value;

    const bglAmount = Number(bglAmountRaw);
    const bglDeposit = Number(bglDepositRaw);

    if (bglAmountRaw === "" || Number.isNaN(bglAmount) || bglAmount < 0) {
      showToast("Please enter a valid BGL Amount.", "error");
      return;
    }
    if (bglDepositRaw === "" || Number.isNaN(bglDeposit) || bglDeposit < 0) {
      showToast("Please enter a valid BGL Deposit.", "error");
      return;
    }
    const now = new Date();
    const entry = {
      id: uid(),
      type: "bgl",
      bglAmount,
      bglDeposit,
      slipName: currentBglSlipName || "No Slip Attached",
      slipData: currentBglSlipData || "",
      timestamp: now.toISOString(),
      dateKey: todayDateKey(),
      staffId: staff.id,
      staffName: staff.name,
      bankName: staff.bankName || staff.bank || "",
      branchName: staff.branchName || staff.branch
    };

    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    if (confirmDuplicateEntryBeforeSave(entry, entries, "formBglEntry")) return;
    entries.unshift(entry);
    try {
      writeJSON(STORAGE_KEYS.ENTRIES, entries);
    } catch (err) {
      showToast(`Could not save BGL entry: ${err && err.message ? err.message : String(err)}`, "error");
      return;
    }

    // Send the attached slip directly to Telegram; no photo is uploaded to D1.
    if(entry.slipData && sessionStorage.getItem(CLOUD_SESSION_KEY)){
      fetch("/api/bgl-slip",{
        method:"POST",
        headers:{"Content-Type":"application/json","Authorization":"Bearer "+sessionStorage.getItem(CLOUD_SESSION_KEY)},
        body:JSON.stringify({slipData:entry.slipData,slipName:entry.slipName,bglAmount:entry.bglAmount,bglDeposit:entry.bglDeposit})
      }).then(async response=>{
        if(!response.ok)throw new Error((await response.json()).message||"Telegram upload failed");
      }).catch(error=>{
        showToast("BGL slip Telegram upload failed: "+String(error.message||error),"error");
      });
    }
    document.getElementById("formBglEntry").reset();
    currentBglSlipName = "";
    currentBglSlipData = "";
    currentBglSlipLoading = false;
    document.getElementById("bglSlipPreview").classList.add("hidden");
    updateCounters();
    showToast("BGL Entry saved on this device · Pending Cloud Sync.");
  }

  function updateExpenseTotal() {
    const values = ["expenseWelfare", "expenseFuel", "expenseStationery"].map((id) => {
      const el = document.getElementById(id);
      return Math.max(0, Number(el.value) || 0);
    });
    document.getElementById("expenseTotalAmount").textContent = formatMoney(values.reduce((sum, value) => sum + value, 0));
  }

  function handleExpenseEntrySubmit(e) {
    e.preventDefault();
    const staff = getCurrentStaff();
    if (!staff) return;
    const welfareRaw = document.getElementById("expenseWelfare").value.trim();
    const fuelRaw = document.getElementById("expenseFuel").value.trim();
    const stationeryRaw = document.getElementById("expenseStationery").value.trim();
    const welfare = welfareRaw === "" ? 0 : Number(welfareRaw);
    const fuel = fuelRaw === "" ? 0 : Number(fuelRaw);
    const stationery = stationeryRaw === "" ? 0 : Number(stationeryRaw);
    const amounts = [welfare, fuel, stationery];
    if (
        amounts.some((amount) => !Number.isFinite(amount) || amount < 0 || amount > 9999 || !Number.isInteger(amount))) {
      showToast("Each expense must be a whole amount from ₹0 to ₹9,999.", "error");
      return;
    }
    const total = welfare + fuel + stationery;
    if (total <= 0) {
      showToast("Enter an amount in at least one expense category.", "error");
      return;
    }
    const selectedDate = document.getElementById("expenseEntryDate").value;
    if (!selectedDate) {
      showToast("Please select the expense date.", "error");
      return;
    }
    const expenseDate = new Date(`${selectedDate}T12:00:00`);
    const entry = {
      id: uid(),
      type: "expense",
      welfare,
      fuel,
      stationery,
      total,
      timestamp: expenseDate.toISOString(),
      dateKey: selectedDate,
      staffId: staff.id,
      staffName: staff.name,
      bankName: staff.bankName || staff.bank || "",
      branchName: staff.branchName || staff.branch
    };
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    if (confirmDuplicateEntryBeforeSave(entry, entries, "formExpenseEntry")) return;
    entries.unshift(entry);
    try {
      writeJSON(STORAGE_KEYS.ENTRIES, entries);
    } catch (err) {
      showToast(`Could not save Expenses: ${err && err.message ? err.message : String(err)}`, "error");
      return;
    }
    document.getElementById("formExpenseEntry").reset();
    document.getElementById("expenseEntryDate").value = todayDateKey();
    ["expenseWelfare", "expenseFuel", "expenseStationery"].forEach((id) => {
      document.getElementById(id).value = "";
    });
    updateExpenseTotal();
    updateCounters();
    showToast("Expenses saved on this device · Pending Cloud Sync.");
  }

  // ---------- View Tab Logic ----------
  let crystalRecordType = "all";
  function crystalCanEdit(entry, user) {
    return !!user && (String(user.role).toUpperCase()==="ADMIN" || (String(user.role).toUpperCase()==="STAFF" && !!entry.staffId && !!user.id && String(entry.staffId)===String(user.id)));
  }
  function renderCrystalRecord(e) {
    const user = getCurrentStaff(), admin=String(user?.role).toUpperCase()==="ADMIN";
    const canEdit=crystalCanEdit(e,user);
    const rejected=e.status==="Rejected";
    const title=e.customerName || (e.type==="bgl"?"BGL":e.type==="expense"?"Expenses":"Entry");
    const work=(Array.isArray(e.workDetails)?e.workDetails:[e.workDetails]).filter(Boolean).join(", ");
    const entryDate = String(e.dateKey || e.date || e.createdAt || "").slice(0, 10);
    const dateLabel = /^\d{4}-\d{2}-\d{2}$/.test(entryDate) ? entryDate.split("-").reverse().join("/") : "Date unavailable";
    const detail=e.type==="agent"?[work,e.agentName]:e.type==="bank"?[work]:e.type==="bgl"?["Amount "+formatMoney(e.bglAmount),"Deposit "+formatMoney(e.bglDeposit)]:["Total "+formatMoney(e.total)];
    return '<article class="crystal-record '+(rejected?"record-rejected":e.type==="agent"?"record-executed":"record-"+e.type)+'"'+(canEdit?' data-card-edit="'+escapeHtml(e.id)+'" tabindex="0" role="button" aria-label="Open actions for '+escapeHtml(title)+'" style="cursor:pointer"':'')+'><strong style="font-size:18px;font-weight:850;line-height:1.2">'+escapeHtml(title)+'</strong><span class="crystal-entry-date" style="font-size:12px;font-weight:750;color:#f4ce73">Date: '+escapeHtml(dateLabel)+'</span>'+ (e.type==="agent"?'<span style="font-size:12px;line-height:1.25;overflow-wrap:anywhere">'+escapeHtml(detail.filter(Boolean).join(" • "))+'</span>':detail.filter(Boolean).map(v=>'<span>'+escapeHtml(v)+'</span>').join(""))+'<div class="crystal-record-actions"'+(admin?' style="display:none!important"':'')+'>'+(admin?'<button type="button" data-edit-entry="'+escapeHtml(e.id)+'">Edit</button>':'')+(admin?'<button type="button" data-delete-entry="'+escapeHtml(e.id)+'">Delete</button>':'')+(e.slipData?'<button type="button" data-download-slip="'+escapeHtml(e.id)+'">Slip</button>':'')+'</div></article>';
  }
  document.addEventListener("click", event=>{
    const target=event.target instanceof Element?event.target:null;
    if(!target || target.closest("button,a,input,select,textarea")) return;
    const card=target.closest(".crystal-record[data-card-edit]");
    if(card) activateCrystalCard(card);
  });
  document.addEventListener("keydown", event=>{
    const card=event.target instanceof Element?event.target.closest(".crystal-record[data-card-edit]"):null;
    if(card && event.target===card && (event.key==="Enter"||event.key===" ")){
      event.preventDefault(); activateCrystalCard(card);
    }
  });
  function activateCrystalCard(card) {
    if (!card.closest("#adminViewDeskHost")) { editEntryRecord(card.dataset.cardEdit); return; }
    const actions=card.querySelector(".crystal-record-actions");
    if(!actions) return;
    const open=actions.style.getPropertyValue("display")==="flex";
    card.closest("#adminViewDeskHost").querySelectorAll(".crystal-record-actions").forEach(el=>el.style.setProperty("display","none","important"));
    if(!open) actions.style.setProperty("display","flex","important");
  }
  const compactAdminRecordsStyle=document.createElement("style");
  compactAdminRecordsStyle.textContent=`
    html body #adminPanelModal#adminPanelModal #adminViewDeskHost#adminViewDeskHost .crystal-record {
      min-height:0!important;height:auto!important;padding:7px 9px!important;gap:3px!important;
      border-radius:12px!important;justify-content:flex-start!important;
    }
    html body #adminPanelModal#adminPanelModal #adminViewDeskHost#adminViewDeskHost .crystal-record.record-executed {border-left:5px solid #12a574!important}
    html body #adminPanelModal#adminPanelModal #adminViewDeskHost#adminViewDeskHost .crystal-record.record-rejected {border-left:5px solid #e33b50!important}
    html body #adminPanelModal#adminPanelModal #adminViewDeskHost#adminViewDeskHost .crystal-record>strong {font-size:15px!important;line-height:1.15!important;margin:0!important}
    html body #adminPanelModal#adminPanelModal #adminViewDeskHost#adminViewDeskHost .crystal-record>span {font-size:11px!important;line-height:1.2!important;margin:0!important}
    html body #adminPanelModal#adminPanelModal #adminViewDeskHost#adminViewDeskHost .crystal-record-actions {gap:5px!important;margin:2px 0 0!important;min-height:0!important}
    html body #adminPanelModal#adminPanelModal #adminViewDeskHost#adminViewDeskHost .crystal-record-actions button {min-height:25px!important;padding:3px 8px!important;font-size:11px!important}
    html body #adminPanelModal#adminPanelModal #adminViewDeskHost#adminViewDeskHost #totalEntriesContainer {gap:6px!important;grid-auto-rows:auto!important;align-items:start!important}
  `;
  document.head.appendChild(compactAdminRecordsStyle);
  function getFilteredTotalEntries() {
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const dateFilter = document.getElementById("filterEntryDate").value;
    const search = document.getElementById("filterEntrySearch").value.trim().toLowerCase();

    return entries.filter((e) => {
      // Default View shows today's entries; a search spans all dates.
      if (!search && dateFilter && e.dateKey !== dateFilter) return false;
      if (crystalRecordType !== "all" && e.type !== crystalRecordType) return false;
      if (search) {
        const hay = [
          e.type,
          e.type === "agent" ? "Associate" : e.type === "expense" ? "Expenses" : e.type === "bgl" ? "BGL" : e.type === "bank" ? "Bank" : "",
          e.customerName,
          e.agentName,
          e.staffName,
          e.staffId,
          e.bankName,
          e.branchName,
          (e.workDetails || []).join(" "),
          e.status
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
  }

  function getEntryHistorySnapshot(entry) {
    const common = { dateKey: entry.dateKey || "" };
    if (entry.type === "agent") return { ...common, customerName: entry.customerName || "", agentName: entry.agentName || "", workDetails: Array.isArray(entry.workDetails) ? entry.workDetails.slice() : [], status: entry.status || "" };
    if (entry.type === "bank") return { ...common, customerName: entry.customerName || "", workDetails: Array.isArray(entry.workDetails) ? entry.workDetails.slice() : [], amount: Number(entry.amount) || 0 };
    if (entry.type === "bgl") return { ...common, bglAmount: Number(entry.bglAmount) || 0, bglDeposit: Number(entry.bglDeposit) || 0 };
    if (entry.type === "expense") return { ...common, welfare: Number(entry.welfare) || 0, fuel: Number(entry.fuel) || 0, stationery: Number(entry.stationery) || 0, total: Number(entry.total) || 0 };
    return common;
  }

  function renderEntryHistoryHTML(entry) {
    const history = Array.isArray(entry.editHistory) ? entry.editHistory : [];
    if (!history.length) return "";
    const labels = { dateKey: "Entry Date", customerName: "Customer", agentName: "Associate", workDetails: "Work Details", status: "Status", amount: "Amount", bglAmount: "BGL Amount", bglDeposit: "BGL Deposit", welfare: "Welfare", fuel: "Fuel", stationery: "Stationery", total: "Total" };
    const records = history.slice().reverse().map((item) => {
      const before = item.previousData || {};
      const after = item.newData || {};
      const changes = Object.keys(after).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
      const rows = changes.map((key) => {
        const valueText = (value) => Array.isArray(value) ? value.join(", ") : String(value ?? "—");
        return '<div class="entry-history-change"><strong>' + escapeHtml(labels[key] || key) + ':</strong> <span>' + escapeHtml(valueText(before[key])) + '</span> <span aria-hidden="true">→</span> <strong>' + escapeHtml(valueText(after[key])) + '</strong></div>';
      }).join("");
      return '<div class="entry-history-record"><div class="entry-meta">' + escapeHtml(formatDateTime(item.editedAt)) + ' · ' + escapeHtml(item.editedByName || "Unknown") + ' (' + escapeHtml(item.editedByRole || "Staff") + ')</div>' + (rows || '<div class="entry-meta">No field changes recorded.</div>') + '</div>';
    }).join("");
    return '<details class="entry-history"><summary>View Edit History (' + history.length + ')</summary>' + records + '</details>';
  }

  function renderEntryCardHTML(e) {
    const badgeClass =
      e.type === "agent" ? "badge-agent" : e.type === "bank" ? "badge-bank" : e.type === "expense" ? "badge-expense" : "badge-bgl";
    const typeLabel =
      e.type === "agent" ? "Associate Entry" : e.type === "bank" ? "Bank Entry" : e.type === "expense" ? "Expenses" : "BGL Entry";

    const current = getCurrentStaff();
    const canEdit = crystalCanEdit(e,current);
    const canDelete = current && String(current.role || "").toUpperCase() === "ADMIN";
    let bodyHtml = "";
    let associateBylineHtml = "";
    if (e.type === "agent") {
      const stClass = e.status === "Rejected" ? "badge-rejected" : "badge-executed";
      associateBylineHtml = `<div class="associate-entry-byline">By: ${escapeHtml(e.staffName)} (${escapeHtml((readJSON(STORAGE_KEYS.STAFF, []).find((member) => normalizeKey(member.id) === normalizeKey(e.staffId)) || {}).customId || e.staffId)}) • ${escapeHtml(e.bankName)} - ${escapeHtml(e.branchName)}</div>`;
      bodyHtml = `
        <div class="associate-entry-grid">
          <div class="associate-entry-cell"><strong>Customer:</strong> ${escapeHtml(e.customerName)}</div>
          <div class="associate-entry-cell"><strong>Work:</strong> ${escapeHtml((e.workDetails || []).join(", "))}</div>
          <div class="associate-entry-action">${canEdit ? `<button type="button" class="btn btn-outline btn-xs" data-edit-entry="${escapeHtml(e.id)}">Edit</button>` : ""}</div>
          <div class="associate-entry-cell"><strong>Associate:</strong> ${escapeHtml(e.agentName)}</div>
          <div class="associate-entry-cell"><strong>Status:</strong> <span class="badge ${stClass}">${escapeHtml(e.status)}</span></div>
          <div class="associate-entry-action">${canDelete ? `<button type="button" class="btn btn-outline btn-xs" data-delete-entry="${escapeHtml(e.id)}">Delete</button>` : ""}</div>
        </div>
      `;
    } else if (e.type === "bank") {
      bodyHtml = `
        <div><strong>Customer:</strong> ${escapeHtml(e.customerName)}</div>
        <div><strong>Work:</strong> ${escapeHtml((e.workDetails || []).join(", "))}</div>
        <div><strong>Amount:</strong> ${formatMoney(e.amount)}</div>
      `;
    } else if (e.type === "expense") {
      bodyHtml = `
        <div><strong>Welfare:</strong> ${formatMoney(e.welfare)} &nbsp;|&nbsp; <strong>Fuel:</strong> ${formatMoney(e.fuel)}</div>
        <div><strong>Stationery:</strong> ${formatMoney(e.stationery)} &nbsp;|&nbsp; <strong>Total:</strong> ${formatMoney(e.total)}</div>
      `;
    } else {
      bodyHtml = `
        <div><strong>BGL Amount:</strong> ${formatMoney(e.bglAmount)} &nbsp;|&nbsp; <strong>Deposit:</strong> ${formatMoney(e.bglDeposit)}</div>
        ${Number(e.expenses) > 0 ? `<div><strong>Legacy BGL Expenses:</strong> ${formatMoney(e.expenses)}</div>` : ""}
        <div><strong>Slip:</strong> ${escapeHtml(e.slipName || "None")}</div>
        ${e.slipData ? `<button type="button" class="btn btn-outline btn-xs" data-download-slip="${escapeHtml(e.id)}">Download Slip</button>` : ""}
      `;
    }

    const actionHtml = e.type !== "agent" && canEdit ? `
      <div class="entry-actions">
        <button type="button" class="btn btn-outline btn-xs" data-edit-entry="${escapeHtml(e.id)}">Edit</button>
        ${canDelete ? `<button type="button" class="btn btn-outline btn-xs" data-delete-entry="${escapeHtml(e.id)}">Delete</button>` : ""}
      </div>` : "";

    return `
      <div class="entry-item ${e.type === "agent" ? "associate-entry-card" : ""}">
        ${e.type === "agent" ? `
          <div class="associate-entry-heading-line">
            <span class="associate-entry-date">${escapeHtml(formatDateTime(e.timestamp))}</span>
            ${associateBylineHtml}
            <span class="associate-entry-caption"><span class="badge ${badgeClass}">${typeLabel}</span></span>
          </div>
        ` : `
          <div class="entry-top"><span class="badge ${badgeClass}">${typeLabel}</span><span class="entry-meta">${escapeHtml(formatDateTime(e.timestamp))}</span></div>
        `}
        <div class="entry-body">
          ${bodyHtml}
          ${e.type === "agent" ? "" : `<div class="entry-meta">By: ${escapeHtml(e.staffName)} (${escapeHtml((readJSON(STORAGE_KEYS.STAFF, []).find((member) => normalizeKey(member.id) === normalizeKey(e.staffId)) || {}).customId || e.staffId)}) &bull; ${escapeHtml(e.bankName)} - ${escapeHtml(e.branchName)}</div>`}
          ${renderEntryHistoryHTML(e)}
          ${actionHtml}
        </div>
      </div>
    `;
  }

  function saveEditedEntryRecord(original, updated, current, role) {
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const index = entries.findIndex((item) => String(item.id) === String(original.id));
    if (index < 0) {
      showToast("Entry not found. Please refresh and try again.", "error");
      return false;
    }
    const latestOriginal = entries[index];
    const previousData = getEntryHistorySnapshot(latestOriginal);
    const newData = getEntryHistorySnapshot(updated);
    if (JSON.stringify(previousData) !== JSON.stringify(newData)) {
      const historyItem = {
        editedAt: new Date().toISOString(),
        editedById: current.id || current.mobileNumber || "",
        editedByName: current.name || "Unknown",
        editedByRole: role,
        previousData,
        newData
      };
      updated.editHistory = [...(Array.isArray(latestOriginal.editHistory) ? latestOriginal.editHistory : []), historyItem];
    } else {
      updated.editHistory = Array.isArray(latestOriginal.editHistory) ? latestOriginal.editHistory : [];
    }
    entries[index] = updated;
    writeJSON(STORAGE_KEYS.ENTRIES, entries);
    updateCounters();
    refreshAllViews();
    populateTodayAssociateExportSelect(updated.type === "agent" ? updated.agentName : "");
    const associateReportSelect = document.getElementById("todayAssociateSelect");
    if (associateReportSelect && updated.type === "agent" && updated.agentName) {
      associateReportSelect.value = String(updated.agentName).trim();
    }
    showToast("Entry updated on this device · Pending Cloud Sync.");
    return true;
  }

  function convertPlaceholderEntries(placeholder, associateName, current, role, editedOriginal, editedUpdated) {
    const key = String(placeholder || "").trim().toUpperCase();
    if (role !== "ADMIN" || !getRegisteredAgentName(associateName)) {
      showToast("Only Admin can convert placeholder entries to a registered Associate.", "error");
      return false;
    }
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    let converted = 0;
    const now = new Date().toISOString();
    const updatedEntries = entries.map((item) => {
      if (item.type !== "agent" || String(item.agentName || "").trim().toUpperCase() !== key) return item;
      const next = item.id === editedOriginal.id
        ? { ...item, ...editedUpdated, agentName: associateName }
        : { ...item, agentName: associateName };
      const previousData = getEntryHistorySnapshot(item);
      const newData = getEntryHistorySnapshot(next);
      const historyItem = {
        editedAt: now,
        editedById: current.id || current.mobileNumber || "",
        editedByName: current.name || "Unknown",
        editedByRole: role,
        previousData,
        newData
      };
      next.editHistory = [...(Array.isArray(item.editHistory) ? item.editHistory : []), historyItem];
      converted++;
      return next;
    });
    if (!converted) {
      showToast("No entries found under " + key + ".", "error");
      return false;
    }
    writeJSON(STORAGE_KEYS.ENTRIES, updatedEntries);
    updateCounters();
    refreshAllViews();
    populateTodayAssociateExportSelect(associateName);
    const associateReportSelect = document.getElementById("todayAssociateSelect");
    if (associateReportSelect) associateReportSelect.value = String(associateName).trim();
    showToast(converted + " " + key + " entries converted to " + associateName + ". " + key + " is available again.");
    return true;
  }

  function openAgentEntryEditModal(original, current, role) {
    const agents = readJSON(STORAGE_KEYS.AGENTS, {});
    const names = [...new Map(Object.values(agents).filter((a) => a && String(a.name || "").trim())
      .map((a) => [normalizeKey(a.name), String(a.name).trim()])).values()].sort((a,b) => a.localeCompare(b));
    const works = ["NEW", "BIO", "NAME", "DOB", "GEN", "MOB"];
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.id = "agentEntryEditModal";
    overlay.innerHTML = '<div class="modal-card"><div class="modal-header"><h3>Edit Associate Entry</h3></div>' +
      '<form id="agentEntryEditForm" class="admin-form-box">' +
      '<div class="form-group"><label for="editAgentCustomer">Customer Name *</label><input id="editAgentCustomer" type="text" required maxlength="120"></div>' +
      '<div class="form-group"><label for="editAgentWork">Work *</label><select id="editAgentWork" required>' + works.map((w) => '<option value="' + w + '">' + w + '</option>').join("") + '</select></div>' +
      '<div class="form-group"><label for="editAgentAssociate">Associate Name *</label><select id="editAgentAssociate" required>' + names.map((n) => '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + '</option>').join("") + '</select></div>' +
      '<div class="form-group"><label for="editAgentStatus">Status *</label><select id="editAgentStatus" required><option value="Executed">Executed</option><option value="Rejected">Rejected</option></select></div>' +
      '<p class="hint">Entry date will remain unchanged: ' + escapeHtml(original.dateKey || "") + '</p>' +
      '<div class="form-actions-row"><button type="submit" class="btn btn-primary">Submit</button><button type="button" id="cancelAgentEntryEdit" class="btn btn-outline">Cancel</button></div>' +
      '</form></div>';
    document.body.appendChild(overlay);
    const form = overlay.querySelector("#agentEntryEditForm");
    form.querySelector("#editAgentCustomer").value = original.customerName || "";
    form.querySelector("#editAgentWork").value = (original.workDetails || [])[0] || "NEW";
    form.querySelector("#editAgentAssociate").value = getRegisteredAgentName(original.agentName) || names[0] || "";
    form.querySelector("#editAgentStatus").value = original.status === "Rejected" ? "Rejected" : "Executed";
    const close = () => overlay.remove();
    overlay.querySelector("#cancelAgentEntryEdit").addEventListener("click", close);
    overlay.addEventListener("click", (event) => { if (event.target === overlay) close(); });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const customerName = form.querySelector("#editAgentCustomer").value.trim();
      const work = form.querySelector("#editAgentWork").value;
      const associateName = form.querySelector("#editAgentAssociate").value;
      const status = form.querySelector("#editAgentStatus").value;
      const registered = getRegisteredAgentName(associateName);
      if (!customerName || !registered || !works.includes(work) || !["Executed", "Rejected"].includes(status)) {
        showToast("Please check all edit fields.", "error");
        return;
      }
      const updated = { ...original, customerName, workDetails: [work], agentName: registered, status };
      if (saveEditedEntryRecord(original, updated, current, role)) close();
    });
  }

  function editEntryRecord(entryId) {
    const current = getCurrentStaff();
    const role = String(current && current.role || "").toUpperCase();
    if (!current || !["STAFF", "ADMIN"].includes(role)) {
      showToast("You do not have permission to edit entries.", "error");
      return;
    }
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const index = entries.findIndex((item) => String(item.id) === String(entryId));
    if (index < 0) {
      showToast("Entry not found. Please sync and try again.", "error");
      return;
    }
    const original = entries[index];
    if (!crystalCanEdit(original,current)) { showToast("You may edit only your own entries.","error"); return; }
    const updated = { ...original };
    const ask = (label, value) => window.prompt(label, String(value ?? ""));
    const cancelled = (value) => value === null;
    const validAmount = (value, label, allowBlank = false) => {
      if (allowBlank && value.trim() === "") return 0;
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0) {
        showToast("Please enter a valid " + label + ".", "error");
        return null;
      }
      return number;
    };

    if (original.type === "agent") {
      openAgentEntryEditModal(original, current, role);
      return;
    } else if (original.type === "bank") {
      const customer = ask("Customer Name", original.customerName);
      if (cancelled(customer)) return;
      const work = ask("Work Details (comma separated)", (original.workDetails || []).join(", "));
      if (cancelled(work)) return;
      const amountText = ask("Amount (₹)", original.amount);
      if (cancelled(amountText)) return;
      const amount = validAmount(amountText, "Amount");
      if (amount === null || !customer.trim() || !work.trim()) {
        if (amount !== null) showToast("Customer Name and Work Details are required.", "error");
        return;
      }
      updated.customerName = customer.trim();
      updated.workDetails = work.split(",").map((item) => item.trim()).filter(Boolean);
      updated.amount = amount;
    } else if (original.type === "bgl") {
      const amountText = ask("BGL Amount (₹)", original.bglAmount);
      if (cancelled(amountText)) return;
      const depositText = ask("BGL Deposit (₹)", original.bglDeposit);
      if (cancelled(depositText)) return;
      const amount = validAmount(amountText, "BGL Amount");
      if (amount === null) return;
      const deposit = validAmount(depositText, "BGL Deposit");
      if (deposit === null) return;
      updated.bglAmount = amount;
      updated.bglDeposit = deposit;
    } else if (original.type === "expense") {
      const welfareText = ask("Welfare (₹)", original.welfare);
      if (cancelled(welfareText)) return;
      const fuelText = ask("Fuel (₹)", original.fuel);
      if (cancelled(fuelText)) return;
      const stationeryText = ask("Stationery (₹)", original.stationery);
      if (cancelled(stationeryText)) return;
      const welfare = validAmount(welfareText, "Welfare", true);
      if (welfare === null || !Number.isInteger(welfare) || welfare > 9999) return showToast("Each expense must be a whole amount from ₹0 to ₹9,999.", "error");
      const fuel = validAmount(fuelText, "Fuel", true);
      if (fuel === null || !Number.isInteger(fuel) || fuel > 9999) return showToast("Each expense must be a whole amount from ₹0 to ₹9,999.", "error");
      const stationery = validAmount(stationeryText, "Stationery", true);
      if (stationery === null || !Number.isInteger(stationery) || stationery > 9999) return showToast("Each expense must be a whole amount from ₹0 to ₹9,999.", "error");
      if (welfare + fuel + stationery <= 0) return showToast("At least one expense amount must be greater than zero.", "error");
      updated.welfare = welfare;
      updated.fuel = fuel;
      updated.stationery = stationery;
      updated.total = welfare + fuel + stationery;
    } else {
      showToast("This entry type cannot be edited.", "error");
      return;
    }

    // Entry date is preserved; editing never changes the original work date.
    saveEditedEntryRecord(original, updated, current, role);

  }

  function deleteEntryRecord(entryId) {
    const current = getCurrentStaff();
    if (!current || String(current.role || "").toUpperCase() !== "ADMIN") {
      showToast("Only Admin can delete entries.", "error");
      return;
    }
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const entry = entries.find((item) => String(item.id) === String(entryId));
    if (!entry) {
      showToast("Entry not found.", "error");
      return;
    }
    openConfirm("Permanently delete this entry? This cannot be undone.", async () => {
      let result;try{result=await callCloudApi("deleteEntry",{id:entryId});}catch(error){showToast(error.message||"Delete failed","error");return;}
      const latest = readJSON(STORAGE_KEYS.ENTRIES, []);
      const next = latest.filter((item) => String(item.id) !== String(entryId));
      if (next.length === latest.length) {
        showToast("Entry not found.", "error");
        return;
      }
      writeJSON(STORAGE_KEYS.ENTRIES, next);
      updateCounters();
      refreshAllViews();
      showToast(result.sheetSync?.pending||result.sheetSync?.busy?"Entry deleted from D1. Sheet sync pending.":"Entry deleted from D1. Check Sheet1.");
    });
  }

  let totalViewLimit = 50;
  let totalViewFilterKey = "";
  function renderTotalView() {
    const allEntries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const today = todayDateKey();
    const todayEntries = allEntries.filter((entry) => entry.dateKey === today);
    const todayCount = todayEntries.length;
    const todayRejectedCount = todayEntries.filter((entry) => String(entry.status || "").toLowerCase() === "rejected").length;
    const allRejectedCount = allEntries.filter((entry) => String(entry.status || "").toLowerCase() === "rejected").length;
    const todayCountEl = document.getElementById("viewTodayEntryCount");
    const todayRejectedCountEl = document.getElementById("viewTodayRejectedCount");
    const allCountEl = document.getElementById("viewAllEntryCount");
    const allRejectedCountEl = document.getElementById("viewAllRejectedCount");
    if (todayCountEl) todayCountEl.textContent = String(todayCount);
    if (todayRejectedCountEl) todayRejectedCountEl.textContent = String(todayRejectedCount);
    if (allCountEl) allCountEl.textContent = String(allEntries.length);
    if (allRejectedCountEl) allRejectedCountEl.textContent = String(allRejectedCount);

    const filtered = getFilteredTotalEntries().sort((a, b) => {
      const timeA = new Date(a.timestamp || a.dateKey || 0).getTime() || 0;
      const timeB = new Date(b.timestamp || b.dateKey || 0).getTime() || 0;
      return timeB - timeA;
    });
    const filterKey = [document.getElementById("filterEntryDate").value, document.getElementById("filterEntrySearch").value, crystalRecordType].join("|");
    if (filterKey !== totalViewFilterKey) { totalViewFilterKey = filterKey; totalViewLimit = 50; }
    const container = document.getElementById("totalEntriesContainer");
    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state">No entries found for the selected filter.</div>`;
    } else {
      container.innerHTML = filtered.slice(0, totalViewLimit).map(renderCrystalRecord).join("") + (filtered.length > totalViewLimit ? '<button type="button" id="showMoreEntriesBtn" class="btn btn-outline btn-block">Show more entries</button>' : "");
      bindEntryActionButtons(container);
      const more = container.querySelector("#showMoreEntriesBtn");
      if (more) more.addEventListener("click", () => { totalViewLimit += 50; renderTotalView(); });
    }
  }

  function renderAgentWiseView() {
    const filterEl = document.getElementById("viewAgentFilter");
    const fromDateEl = document.getElementById("viewAgentFromDate");
    const toDateEl = document.getElementById("viewAgentToDate");
    const summaryContainer = document.getElementById("agentWiseSummaryContainer");
    const entriesContainer = document.getElementById("agentWiseEntriesContainer");
    // Older Associate-view filters are not present in the current View page.
    // Skip this legacy renderer safely when those controls are unavailable.
    if (!filterEl || !fromDateEl || !toDateEl || !summaryContainer || !entriesContainer) return;

    const statsMap = getAgentStatsMap();
    const prevSelected = filterEl.value || "ALL";

    const today = todayDateKey();
    const sortedAgents = Object.values(statsMap).sort((a, b) => {
      const aWorkedToday = a.entries.some((entry) => entry.dateKey === today);
      const bWorkedToday = b.entries.some((entry) => entry.dateKey === today);
      return Number(bWorkedToday) - Number(aWorkedToday) || a.name.localeCompare(b.name);
    });
    filterEl.innerHTML = `<option value="ALL">All Assoc.</option>` +
      sortedAgents.map((a) => {
        const workedToday = a.entries.some((entry) => entry.dateKey === today);
        const label = workedToday ? `● ${a.name}` : a.name;
        return `<option value="${escapeHtml(a.key)}" ${workedToday ? 'class="agent-work-today" style="color:#16834a;font-weight:700;background:#e8f7ee"' : ''}>${escapeHtml(label)}</option>`;
      }).join("");
    if (prevSelected === "ALL" || statsMap[prevSelected]) {
      filterEl.value = prevSelected;
    }

    const selectedKey = filterEl.value;
    const fromDate = fromDateEl.value;
    const toDate = toDateEl.value;
    const displayAgents = selectedKey === "ALL" ? sortedAgents : (statsMap[selectedKey] ? [statsMap[selectedKey]] : []);

    if (displayAgents.length === 0) {
      summaryContainer.innerHTML = `<div class="empty-state">No associate entries recorded yet.</div>`;
      entriesContainer.innerHTML = "";
      return;
    }

    summaryContainer.innerHTML = displayAgents
      .map((a) => `
        <div class="agent-card">
          <div class="entry-top">
            <strong>${escapeHtml(a.name)}</strong>
            <span class="badge badge-agent">Rate: ${formatMoney(a.rate)}/work</span>
          </div>
          <div class="agent-metrics">
            <div class="metric-pill"><span>Total Entries</span><strong>${a.totalEntries}</strong></div>
            <div class="metric-pill"><span>Rejected Count</span><strong>${a.rejectedCount}</strong></div>
            <div class="metric-pill"><span>Valid / Payable</span><strong>${a.validCount}</strong></div>
            <div class="metric-pill"><span>Total Amount</span><strong>${formatMoney(a.totalAmount)}</strong></div>
            <div class="metric-pill"><span>Payment Paid</span><strong>${formatMoney(a.paidAmount)}</strong></div>
            <div class="metric-pill"><span>Remaining Due</span><strong class="due-highlight">${formatMoney(a.dueAmount)}</strong></div>
          </div>
        </div>
      `)
      .join("");

    const matchingEntries = [];
    displayAgents.forEach((a) => {
      a.entries.forEach((entry) => {
        if (fromDate && (!entry.dateKey || entry.dateKey < fromDate)) return;
        if (toDate && (!entry.dateKey || entry.dateKey > toDate)) return;
        matchingEntries.push(entry);
      });
    });
    matchingEntries.sort((x, y) => new Date(y.timestamp) - new Date(x.timestamp));

    if (matchingEntries.length === 0) {
      entriesContainer.innerHTML = `<div class="empty-state">No work entries for this associate yet.</div>`;
    } else {
      entriesContainer.innerHTML = matchingEntries.map(renderEntryCardHTML).join("");
      bindEntryActionButtons(entriesContainer);
    }
  }

  function renderViewTab() {
    populateTodayAssociateExportSelect();
    const isTotal = !document.getElementById("viewTotalPanel").classList.contains("hidden");
    if (isTotal) {
      renderTotalView();
    } else {
      renderAgentWiseView();
    }
  }

  // ---------- JPG Export for WhatsApp ----------
  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("The report image could not be generated."));
      }, type, quality);
    });
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        const separator = dataUrl.indexOf(",");
        if (separator < 0) reject(new Error("The report file could not be encoded."));
        else resolve(dataUrl.slice(separator + 1));
      };
      reader.onerror = () => reject(new Error("The report file could not be read."));
      reader.readAsDataURL(blob);
    });
  }

  function createPdfBlob(canvas) {
    const JsPDF = window.jspdf && window.jspdf.jsPDF;
    if (!JsPDF) throw new Error("The bundled PDF library could not be loaded.");

    const pdf = new JsPDF({ orientation: "portrait", unit: "pt", format: "a4", compress: true });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 24;
    const contentWidth = pageWidth - margin * 2;
    const scale = contentWidth / canvas.width;
    const sourcePageHeight = Math.floor((pageHeight - margin * 2) / scale);

    for (let sourceY = 0, page = 0; sourceY < canvas.height; sourceY += sourcePageHeight, page += 1) {
      const sliceHeight = Math.min(sourcePageHeight, canvas.height - sourceY);
      const pageCanvas = document.createElement("canvas");
      pageCanvas.width = canvas.width;
      pageCanvas.height = sliceHeight;
      const pageContext = pageCanvas.getContext("2d");
      if (!pageContext) throw new Error("The PDF page could not be prepared.");
      pageContext.fillStyle = "#ffffff";
      pageContext.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      pageContext.drawImage(canvas, 0, sourceY, canvas.width, sliceHeight, 0, 0, canvas.width, sliceHeight);

      if (page > 0) pdf.addPage();
      pdf.addImage(
        pageCanvas.toDataURL("image/jpeg", 0.94),
        "JPEG",
        margin,
        margin,
        contentWidth,
        sliceHeight * scale,
        undefined,
        "FAST"
      );
    }

    return pdf.output("blob");
  }

  async function saveOrShareExport(blob, filename, title) {
    const capacitor = window.Capacitor;
    const isNative = Boolean(capacitor && typeof capacitor.isNativePlatform === "function" && capacitor.isNativePlatform());
    const filesystem = capacitor && capacitor.Plugins && capacitor.Plugins.Filesystem;
    const share = capacitor && capacitor.Plugins && capacitor.Plugins.Share;

    if (isNative && filesystem && typeof filesystem.writeFile === "function" && share && typeof share.share === "function") {
      const file = await filesystem.writeFile({
        path: filename,
        data: await blobToBase64(blob),
        directory: "CACHE",
        recursive: true
      });
      if (!file || !file.uri) throw new Error("PNG file could not be prepared for sharing.");
      await share.share({ title, text: filename, url: file.uri, dialogTitle: title });
      showToast("PNG ready. Choose Save or Download from the share menu.");
      return;
    }

    // Android browsers/WebViews may block the download attribute; use native share sheet when supported.
    if (typeof navigator !== "undefined" && typeof navigator.share === "function" && typeof File === "function") {
      try {
        const file = new File([blob], filename, { type: blob.type || "image/png" });
        if (typeof navigator.canShare !== "function" || navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title, text: filename });
          showToast("PNG ready to save or share.");
          return;
        }
      } catch (shareError) {
        if (shareError && shareError.name === "AbortError") return;
      }
    }

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast("PNG export prepared. Check your Downloads folder.");
  }

  async function exportCanvas(canvas, filename, format) {
    try {
      const pdf = format === "pdf";
      const png = format === "png";
      const blob = pdf
        ? createPdfBlob(canvas)
        : await canvasToBlob(canvas, png ? "image/png" : "image/jpeg", png ? undefined : 0.95);
      const baseName = filename.replace(/\.(jpg|png)$/i, "");
      const exportName = `${baseName}.${pdf ? "pdf" : png ? "png" : "jpg"}`;
      await saveOrShareExport(blob, exportName, `${pdf ? "PDF" : png ? "PNG" : "JPG"} report`);
    } catch (error) {
      const detail = error && error.message ? ` ${error.message}` : "";
      showToast(`Export failed.${detail}`, "error");
    }
  }

  async function downloadReportPdfDirect() {
    const button = document.getElementById("downloadReportPdfBtn");
    const report = document.getElementById("tabReports");
    if (!report || typeof window.html2canvas !== "function") {
      throw new Error("PDF library or Entry Report is unavailable.");
    }
    if (button && button.dataset.exporting === "1") return;
    if (button) {
      button.dataset.exporting = "1";
      button.disabled = true;
      button.textContent = "Preparing PDF...";
    }
    try {
      const canvas = await window.html2canvas(report, {
        backgroundColor: "#ffffff",
        scale: Math.max(1, Math.min(2, 30000 / Math.max(report.scrollHeight || report.offsetHeight || 1, report.scrollWidth || report.offsetWidth || 1))),
        useCORS: false,
        allowTaint: false,
        logging: false
      });
      const blob = createPdfBlob(canvas);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "AS_Entry_Report_" + todayDateKey() + ".pdf";
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast("Entry Report PDF downloaded. Check your Downloads folder.");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = "Download PDF";
        delete button.dataset.exporting;
      }
    }
  }

  async function exportHtmlCanvas(element, filename, format, requestedScale = 2) {
    try {
      if (typeof window.html2canvas !== "function") {
        throw new Error("The bundled report image library could not be loaded.");
      }
      const canvas = await window.html2canvas(element, {
        backgroundColor: "#ffffff",
        scale: Math.max(1, Math.min(Number(requestedScale) || 2, 30000 / Math.max(element.scrollHeight || element.offsetHeight || 1, element.scrollWidth || element.offsetWidth || 1))),
        useCORS: false,
        allowTaint: false,
        logging: false
      });
      await exportCanvas(canvas, filename, format);
    } catch (error) {
      const detail = error && error.message ? ` ${error.message}` : "";
      showToast(`Export failed.${detail}`, "error");
    }
  }

  function drawReportHeader(ctx, width, title, subtitle) {
    ctx.fillStyle = "#003366";
    ctx.fillRect(0, 0, width, 95);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 26px sans-serif";
    ctx.fillText("AS INFOTECH - AADHAAR DESK", 24, 38);
    ctx.font = "bold 18px sans-serif";
    ctx.fillText(title, 24, 65);
    ctx.font = "13px sans-serif";
    ctx.fillStyle = "#dbeafe";
    ctx.fillText(subtitle, 24, 85);
  }

  async function exportCustomAssociateStylePng() {
    const today = todayDateKey();
    const selectedKey = document.getElementById("customReportAssociateSelect")?.value || "ALL";
    const period = document.getElementById("customReportPeriod")?.value || "today";
    const todayDate = new Date(today + "T12:00:00");
    const weekStart = new Date(todayDate);
    weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
    const monthStart = new Date(todayDate.getFullYear(), todayDate.getMonth(), 1);
    const toKey = (date) => date.getFullYear() + "-" + String(date.getMonth()+1).padStart(2,"0") + "-" + String(date.getDate()).padStart(2,"0");
    const startKey = period === "weekly" ? toKey(weekStart) : period === "monthly" ? toKey(monthStart) : today;
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []).filter(entry => {
      if (entry.type !== "agent") return false;
      const dateKey = String(entry.dateKey || "");
      if (period === "today" && dateKey !== today) return false;
      if (period === "weekly" && (dateKey < startKey || dateKey > today)) return false;
      if (period === "monthly" && (dateKey < startKey || dateKey > today)) return false;
      if (selectedKey !== "ALL" && normalizeKey(entry.agentName) !== selectedKey) return false;
      return true;
    }).sort((a,b) => String(a.dateKey || "").localeCompare(String(b.dateKey || "")) || new Date(a.timestamp || 0)-new Date(b.timestamp || 0));
    if (!entries.length) { showToast("No entries found for this report.", "error"); return; }

    const selectedName = selectedKey === "ALL" ? "ALL ENTRIES" : (entries[0].agentName || "—");
    const staffId = entries[0].staffId || "";
    const staff = readJSON(STORAGE_KEYS.STAFF, []).find(item => normalizeKey(item.id) === normalizeKey(staffId) || normalizeKey(item.mobileNumber) === normalizeKey(staffId)) || {};
    const staffName = entries[0].staffName || staff.name || "—";
    const staffMobile = staff.mobileNumber || entries[0].staffMobileNumber || "—";
    const dateText = period === "today" ? new Date(today+"T00:00:00").toLocaleDateString("en-IN",{day:"2-digit",month:"long",year:"numeric"}) : period === "weekly" ? "THIS WEEK" : period === "monthly" ? "THIS MONTH" : "ALL ENTRIES · ALL DATES";

    const width = 794, margin = 30, gap = 18, colWidth = (width - margin*2 - gap)/2;
    const splitAt = Math.ceil(entries.length / 2);
    const left = entries.slice(0, splitAt), right = entries.slice(splitAt);
    const measureCanvas = document.createElement("canvas");
    const measure = measureCanvas.getContext("2d");
    if (!measure) { showToast("Could not prepare the report PNG.", "error"); return; }
    const rowFont = "bold 14px Arial, sans-serif";
    measure.font = rowFont;
    const wrapText = (value, maxWidth) => {
      const words = String(value || "—").trim().split(/\s+/);
      const lines = [];
      let line = "";
      words.forEach(word => {
        const test = line ? line + " " + word : word;
        if (line && measure.measureText(test).width > maxWidth) { lines.push(line); line = word; }
        else line = test;
      });
      if (line) lines.push(line);
      return lines.length ? lines : ["—"];
    };
    const rowData = entries.map((entry, index) => ({
      entry,
      serial: String(index + 1).padStart(2, "0") + ".",
      customer: String(entry.customerName || "—").trim(),
      details: (entry.workDetails || []).join(", ") || "—",
      height: 38,
      rejected: String(entry.status || "Executed").toLowerCase() === "rejected"
    }));
    const leftRows = rowData.slice(0, splitAt), rightRows = rowData.slice(splitAt);
    const rowsHeight = Math.max(leftRows.reduce((sum,row)=>sum+row.height,0), rightRows.reduce((sum,row)=>sum+row.height,0));
    const headerTop = 274, sectionH = 38, tableTop = headerTop + sectionH;
    const footerH = 190, height = Math.max(1123, tableTop + rowsHeight + footerH + 35);
    const canvas = document.createElement("canvas");
    canvas.width = width * 2; canvas.height = height * 2;
    const ctx = canvas.getContext("2d");
    if (!ctx) { showToast("Could not prepare the report PNG.", "error"); return; }
    ctx.scale(2,2);

    ctx.fillStyle = "#f1f5f9"; ctx.fillRect(0,0,width,height);
    ctx.fillStyle = "#ffffff"; ctx.fillRect(16,16,width-32,height-32);

    // Subtle repeated brand watermark and a larger centered logo watermark.
    ctx.save();
    ctx.globalAlpha = 0.045;
    ctx.fillStyle = "#31547b";
    ctx.font = "bold 19px Arial, sans-serif";
    for (let wy = 390; wy < height - footerH; wy += 150) {
      for (let wx = -40; wx < width + 100; wx += 280) {
        ctx.save(); ctx.translate(wx, wy); ctx.rotate(-Math.PI/7);
        ctx.fillText("AS Aadhaar Desk", 0, 0); ctx.restore();
      }
    }
    const logo = document.getElementById("brandLogo");
    if (logo && logo.complete && logo.naturalWidth > 0) {
      const wmSize = 250, ratio = Math.min(wmSize/logo.naturalWidth, wmSize/logo.naturalHeight);
      ctx.globalAlpha = 0.055;
      ctx.drawImage(logo, (width-wmSize*ratio)/2, Math.max(390,(height-footerH)/2-wmSize*ratio/2), wmSize*ratio, wmSize*ratio);
    }
    ctx.restore();

    // Header
    const brandLogo = document.getElementById("brandLogo");
    if (brandLogo && brandLogo.complete && brandLogo.naturalWidth > 0) {
      const ratio = Math.min(78/brandLogo.naturalWidth, 78/brandLogo.naturalHeight);
      const logoW = brandLogo.naturalWidth*ratio, logoH = brandLogo.naturalHeight*ratio;
      ctx.drawImage(brandLogo, (width-logoW)/2, 28, logoW, logoH);
    }
    ctx.textAlign = "center";
    ctx.fillStyle = "#123b70"; ctx.font = "bold 25px Arial, sans-serif";
    ctx.fillText("AS Aadhaar Desk", width/2, 132);
    ctx.fillStyle = "#17365d"; ctx.font = "bold 19px Arial, sans-serif";
    ctx.fillText("SERVICE ACTIVITY REPORT", width/2, 166);
    ctx.fillStyle = "#102b4e"; ctx.font = "bold 34px Arial, sans-serif";
    ctx.fillText(selectedName.toUpperCase(), width/2, 211);
    ctx.fillStyle = "#52647a"; ctx.font = "15px Arial, sans-serif";
    ctx.fillText("Date: " + dateText, width/2, 239);
    ctx.font = "bold 15px Arial, sans-serif";
    ctx.fillText(String(staffName || "—") + " • " + String(staffMobile || "—"), width/2, 261);

    const drawColumn = (items, x) => {
      ctx.fillStyle = "#123b70";
      ctx.beginPath(); ctx.roundRect(x, headerTop, colWidth, sectionH, 7); ctx.fill();
      ctx.fillStyle = "#ffffff"; ctx.font = "bold 15px Arial, sans-serif";
      ctx.textAlign = "center"; ctx.fillText("CUSTOMER DETAILS", x + colWidth/2, headerTop + 25);
      let y = tableTop;
      items.forEach(row => {
        ctx.fillStyle = "rgba(255,255,255,0.82)";
        ctx.fillRect(x, y, colWidth, row.height);
        ctx.strokeStyle = "#dbe3ee"; ctx.lineWidth = 0.8;
        ctx.beginPath(); ctx.moveTo(x, y + row.height); ctx.lineTo(x + colWidth, y + row.height); ctx.stroke();
        // Three aligned fields: name left, work centered, status right.
        // The complete row uses one status color, not just the status label.
        ctx.fillStyle = row.rejected ? "#dc2626" : "#15803d";
        ctx.font = rowFont;
        const baseY = y + 24;
        ctx.textAlign = "left";
        ctx.fillText(row.serial + " " + row.customer, x + 10, baseY, colWidth * 0.47);
        ctx.textAlign = "center";
        ctx.fillText(row.details, x + colWidth * 0.66, baseY, colWidth * 0.32);
        ctx.textAlign = "right";
        ctx.fillText(row.rejected ? "Rej" : "Exe", x + colWidth - 10, baseY, 42);
        y += row.height;
      });
    };
    drawColumn(leftRows, margin);
    drawColumn(rightRows, margin + colWidth + gap);

    // Preserve the existing report footer wording and helpline.
    const foot = height - footerH + 8;
    ctx.fillStyle = "#eff6ff";
    ctx.fillRect(margin, foot, width-margin*2, footerH-28);
    ctx.textAlign = "center";
    ctx.fillStyle = "#123b70"; ctx.font = "bold 22px Arial, sans-serif";
    ctx.fillText("THANK YOU FOR WORKING WITH US!", width/2, foot+42);
    ctx.fillStyle = "#334155"; ctx.font = "17px Arial, sans-serif";
    ctx.fillText("We truly appreciate your support and cooperation.", width/2, foot+76);
    ctx.fillText("We are committed to serving your customers with care, accuracy and professionalism.", width/2, foot+105);
    ctx.fillText("Together, we deliver a smooth and reliable Aadhaar service experience.", width/2, foot+134);
    ctx.fillStyle = "#16a34a"; ctx.beginPath(); ctx.arc(width/2-170, foot+177, 19, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = "#ffffff"; ctx.font = "bold 20px Arial, sans-serif"; ctx.fillText("☎", width/2-170, foot+184);
    ctx.fillStyle = "#14532d"; ctx.font = "bold 21px Arial, sans-serif"; ctx.fillText("WhatsApp Helpline: 9144607467", width/2+85, foot+184);
    ctx.textAlign = "left";

    const filename = "AS_" + selectedName.replace(/[^a-z0-9]+/gi,"_") + "_" + period + "_" + today + ".png";
    try {
      const blob = await canvasToBlob(canvas, "image/png");
      const reportFile = new File([blob], filename, { type: "image/png" });
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [reportFile] })) {
        const rejectedCount = entries.filter(entry => String(entry.status || "Executed").toLowerCase() === "rejected").length;
        const displayStaffName = String(staffName || "—").trim().replace(/^\p{L}/u, ch => ch.toUpperCase());
        const shareMessage = "Share by :- " + displayStaffName + " • " + staffMobile +
          "\nDate :- " + dateText +
          "\nEntry :- Total - " + String(entries.length).padStart(2, "0") + " • Reject " + String(rejectedCount).padStart(2, "0");
        await navigator.share({ files: [reportFile], title: "AS Aadhaar Desk Service Activity Report", text: shareMessage });
        showToast("High-quality 2× PNG report ready. Select WhatsApp and send it to your contact.");
      } else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url; link.download = filename; link.style.display = "none";
        document.body.appendChild(link); link.click(); link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 5000);
        showToast("This browser cannot share PNG files directly. Report downloaded instead.", "error");
      }
    } catch (error) {
      showToast("Report sharing failed. " + (error?.message || ""), "error");
    }
  }
  function exportTotalEntryJpg(scope = "all") {
    const today = todayDateKey();
    const selectedAssociate = document.getElementById("customReportAssociateSelect")?.value || "ALL";
    const selectedType = document.getElementById("customReportTypeSelect")?.value || "ALL";
    const dateMode = document.getElementById("customReportDateMode")?.value || scope || "today";
    const filtered = readJSON(STORAGE_KEYS.ENTRIES, []).filter((entry) => {
      if (dateMode === "today" && entry.dateKey !== today) return false;
      if (selectedType !== "ALL" && entry.type !== selectedType) return false;
      if (selectedAssociate !== "ALL" && (entry.type !== "agent" || normalizeKey(entry.agentName) !== selectedAssociate)) return false;
      return true;
    });
    const statsMap = getAgentStatsMap();
    const staff = getCurrentStaff();
    const width = 1000, rowHeight = 44, tableTop = 210, footerHeight = 250;
    let associateCnt = 0, validCnt = 0, rejectedCnt = 0, payable = 0;
    let bankCnt = 0, bankAmt = 0, bglCnt = 0, bglAmt = 0, bglDep = 0, bglExp = 0, expenseTotal = 0;
    filtered.forEach(e => {
      if (e.type === "agent") {
        associateCnt++;
        if (e.status === "Rejected") rejectedCnt++;
        else { validCnt++; payable += statsMap[normalizeKey(e.agentName)]?.rate || 0; }
      } else if (e.type === "bank") { bankCnt++; bankAmt += Number(e.amount) || 0; }
      else if (e.type === "bgl") { bglCnt++; bglAmt += Number(e.bglAmount)||0; bglDep += Number(e.bglDeposit)||0; bglExp += Number(e.expenses)||0; }
      else if (e.type === "expense") expenseTotal += Number(e.total)||0;
    });
    const height = tableTop + 36 + filtered.length * rowHeight + footerHeight;
    const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) { showToast("Could not prepare the PDF report.", "error"); return; }
    ctx.fillStyle="#fff"; ctx.fillRect(0,0,width,height);
    const staffLine = staff ? `ALL-ALL | STAFF: ${staff.name} | GENERATED: ${new Date().toLocaleString("en-IN")}` : `ALL-ALL | GENERATED: ${new Date().toLocaleString("en-IN")}`;
    drawReportHeader(ctx,width,"TOTAL ENTRY REPORT",staffLine);
    ctx.fillStyle="#f1f5f9"; ctx.fillRect(20,110,width-40,78);
    ctx.fillStyle="#0f172a"; ctx.font="bold 15px sans-serif";
    ctx.fillText(`TOTAL: ${filtered.length}   ASSOCIATE: ${associateCnt} (${validCnt} VALID / ${rejectedCnt} REJECTED)   PAYABLE: ${formatMoney(payable)}`,34,136);
    ctx.font="13px sans-serif";
    ctx.fillText(`BANK: ${bankCnt} (${formatMoney(bankAmt)})   BGL: ${bglCnt}   AMOUNT: ${formatMoney(bglAmt)}   DEPOSIT: ${formatMoney(bglDep)}   LEGACY EXP: ${formatMoney(bglExp)}   EXPENSES: ${formatMoney(expenseTotal)}`,34,160);
    let y=tableTop;
    ctx.fillStyle="#0055a5"; ctx.fillRect(20,y,width-40,36);
    ctx.fillStyle="#fff"; ctx.font="bold 14px sans-serif";
    ctx.fillText("TYPE",32,y+23); ctx.fillText("CUSTOMER / DETAILS",150,y+23); ctx.fillText("WORK DETAILS",530,y+23); ctx.fillText("WORK STATUS / AMOUNT",760,y+23); y+=36;
    ctx.font="13px sans-serif";
    filtered.forEach((e,i)=>{
      const isRejected=e.type==="agent" && e.status==="Rejected";
      const isExecuted=e.type==="agent" && e.status==="Executed";
      ctx.fillStyle=isRejected?"#fee2e2":isExecuted?"#dcfce7":(i%2?"#f8fafc":"#fff");
      ctx.fillRect(20,y,width-40,rowHeight);
      ctx.strokeStyle="#dbe3ee"; ctx.strokeRect(20,y,width-40,rowHeight);
      ctx.fillStyle=isRejected?"#991b1b":isExecuted?"#166534":"#1e293b";
      ctx.fillText(String(e.type==="agent"?"ASSOCIATE":e.type==="bank"?"BANK":e.type==="bgl"?"BGL":"EXPENSE").toUpperCase(),32,y+27);
      if(e.type==="agent" || e.type==="bank"){
        ctx.fillText(String(e.customerName||"—").slice(0,42),150,y+27);
        ctx.fillText((e.workDetails||[]).join(", ").slice(0,30),530,y+27);
        ctx.fillText(e.type==="bank"?formatMoney(e.amount):String(e.status||"—"),760,y+27);
      } else if(e.type==="bgl"){
        ctx.fillText(`AMOUNT ${formatMoney(e.bglAmount)}`,150,y+27);
        ctx.fillText(`DEPOSIT ${formatMoney(e.bglDeposit)}`,530,y+27);
        ctx.fillText(`EXP ${formatMoney(e.expenses)}`,760,y+27);
      } else {
        ctx.fillText(String(e.category||e.description||"Expenses").slice(0,42),150,y+27);
        ctx.fillText("EXPENSE DETAILS",530,y+27);
        ctx.fillText(formatMoney(e.total),760,y+27);
      }
      y+=rowHeight;
    });
    y+=20;
    ctx.fillStyle="#eff6ff"; ctx.fillRect(20,y,width-40,70); ctx.strokeStyle="#bfdbfe"; ctx.strokeRect(20,y,width-40,70);
    ctx.fillStyle="#1e3a8a"; ctx.font="bold 15px sans-serif"; ctx.fillText("BGL DETAILS",34,y+25);
    ctx.font="13px sans-serif"; ctx.fillText(`BGL Entries: ${bglCnt}   Amount: ${formatMoney(bglAmt)}   Deposit: ${formatMoney(bglDep)}   Legacy Expenses: ${formatMoney(bglExp)}`,34,y+49);
    y+=82;
    ctx.fillStyle="#fff7ed"; ctx.fillRect(20,y,width-40,60); ctx.strokeStyle="#fed7aa"; ctx.strokeRect(20,y,width-40,60);
    ctx.fillStyle="#9a3412"; ctx.font="bold 15px sans-serif"; ctx.fillText("EXPENSES DETAILS",34,y+24);
    ctx.font="13px sans-serif"; ctx.fillText(`Expense Records: ${filtered.filter(e=>e.type==="expense").length}   Total Expenses: ${formatMoney(expenseTotal)}`,34,y+46);
    exportCanvas(canvas,`AS_${scope === "today" ? "Todays" : "All"}_Entry_Report_${todayDateKey()}.pdf`,"pdf");
  }


  // All Associate PDF: all dates, associate records only.
  async function exportAllAssociatePdf() {
    const entries = readJSON(STORAGE_KEYS.ENTRIES, [])
      .filter((entry) => entry.type === "agent")
      .sort((a, b) => String(a.dateKey || "").localeCompare(String(b.dateKey || "")) ||
        String(a.agentName || "").localeCompare(String(b.agentName || "")) ||
        new Date(a.timestamp) - new Date(b.timestamp));
    if (!entries.length) { showToast("No associate entries found.", "error"); return; }
    const width = 1200, margin = 28, rowHeight = 54, top = 170, footer = 55;
    const height = top + entries.length * rowHeight + footer;
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) { showToast("Could not prepare the Associate PDF.", "error"); return; }
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, width, height);
    drawReportHeader(ctx, width, "ALL ASSOCIATE ENTRY REPORT",
      "ALL DATES  |  TOTAL RECORDS: " + entries.length);
    const widths = [135, 220, 260, 300, 175];
    const headers = ["Date", "Associate", "Customer Name", "Work Details", "Work Status"];
    let x = margin, y = top;
    ctx.fillStyle = "#123b70"; ctx.fillRect(margin, y, width - margin * 2, 48);
    ctx.fillStyle = "#fff"; ctx.font = "bold 17px sans-serif";
    headers.forEach((label, i) => { ctx.fillText(label, x + 10, y + 30); x += widths[i]; });
    entries.forEach((entry, index) => {
      y = top + 48 + index * rowHeight;
      const rejected = entry.status === "Rejected";
      ctx.fillStyle = rejected ? "#fee2e2" : (index % 2 ? "#f8fafc" : "#fff");
      ctx.fillRect(margin, y, width - margin * 2, rowHeight);
      ctx.strokeStyle = "#dbe3ee"; ctx.strokeRect(margin, y, width - margin * 2, rowHeight);
      ctx.fillStyle = rejected ? "#991b1b" : "#166534";
      ctx.font = "15px sans-serif"; x = margin;
      const date = entry.dateKey ? new Date(entry.dateKey + "T00:00:00").toLocaleDateString("en-IN") : "—";
      const vals = [date, entry.agentName || "—", entry.customerName || "—",
        (entry.workDetails || []).join(", ") || "—", entry.status || "Executed"];
      vals.forEach((value, i) => {
        let shown = String(value);
        while (shown.length > 4 && ctx.measureText(shown).width > widths[i] - 18) shown = shown.slice(0, -2) + "…";
        ctx.fillText(shown, x + 10, y + 32); x += widths[i];
      });
    });
    await exportCanvas(canvas, "AS_All_Associate_Entry_Report.pdf", "pdf");
  }


  function populateTodayAssociateExportSelect(preferredName = "") {
    const select = document.getElementById("todayAssociateSelect");
    if (!select) return;
    const today = todayDateKey();
    const names = [...new Set(readJSON(STORAGE_KEYS.ENTRIES, []).filter((entry) =>
      entry.type === "agent" && entry.dateKey === today).map((entry) => String(entry.agentName || "").trim()).filter(Boolean))]
      .sort((a,b) => a.localeCompare(b));
    const previous = String(preferredName || select.value || "").trim();
    select.innerHTML = '<option value="">Select</option>' +
      names.map((name) => '<option value="' + escapeHtml(name) + '">' + escapeHtml(name) + '</option>').join("");
    if (names.includes(previous)) select.value = previous;
  }

  async function exportTodaysAssociateJpg() {
    // Rebuild the Associate dropdown from the current saved entries at download time.
    // This prevents an old rendered list from hiding an entry reassigned by Edit.
    populateTodayAssociateExportSelect();
    const today = todayDateKey();
    const select = document.getElementById("todayAssociateSelect");
    const selectedName = select ? select.value : "";
    if (!selectedName) { showToast("Please select an Associate first.", "error"); return; }
    const all = readJSON(STORAGE_KEYS.ENTRIES, []).filter((entry) =>
      entry.type === "agent" && entry.dateKey === today && normalizeKey(entry.agentName) === normalizeKey(selectedName)
    ).sort((a,b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0));
    if (!all.length) { showToast("No entries found for this Associate today.", "error"); return; }
    const staffId = all[0].staffId || "";
    const staff = readJSON(STORAGE_KEYS.STAFF, []).find((item) =>
      normalizeKey(item.id) === normalizeKey(staffId) || normalizeKey(item.mobileNumber) === normalizeKey(staffId)) || {};
    const staffName = all[0].staffName || staff.name || "—";
    const staffMobile = staff.mobileNumber || entries[0].staffMobileNumber || all[0].staffMobileNumber || "—";
    const dateText = new Date(today + "T00:00:00").toLocaleDateString("en-IN",{day:"2-digit",month:"long",year:"numeric"});
    const width=720,margin=24,gap=14,colWidth=(width-margin*2-gap)/2,pad=8,headH=40,rowGap=6;
    const specs=[{title:"NAME",width:145},{title:"DETAILS",width:colWidth-28-145}];
    const measure=document.createElement("canvas").getContext("2d");
    if(!measure){showToast("Could not prepare the Associate PNG.","error");return;}
    const wrap=(value,max)=>{const words=String(value||"—").split(/\s+/),lines=[];let line="";words.forEach(word=>{const test=line?line+" "+word:word;if(line&&measure.measureText(test).width>max){lines.push(line);line=word;}else line=test;});if(line)lines.push(line);return lines.length?lines:["—"];};
    measure.font="14px Arial, sans-serif";
    const heights=all.map(e=>Math.max(56,Math.max(wrap((e.customerName||"—"),specs[0].width-32).length,wrap((e.workDetails||[]).join(", ")||"—",specs[1].width-18).length)*23+22));
    const left=all.filter((_,i)=>i%2===0),right=all.filter((_,i)=>i%2===1),lh=heights.filter((_,i)=>i%2===0),rh=heights.filter((_,i)=>i%2===1);
    const tableH=Math.max(lh.reduce((a,b)=>a+b+rowGap,0),rh.reduce((a,b)=>a+b+rowGap,0)),tableTop=286,footerH=230;
    const height=Math.max(1280,tableTop+headH+tableH+footerH+30),canvas=document.createElement("canvas");canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext("2d");if(!ctx){showToast("Could not prepare the Associate PNG.","error");return;}
    ctx.fillStyle="#f1f5f9";ctx.fillRect(0,0,width,height);ctx.fillStyle="#fff";ctx.fillRect(18,18,width-36,height-36);
    ctx.fillStyle="#0b2b52";ctx.fillRect(18,18,width-36,155);
    const logo=document.getElementById("brandLogo");
    if(logo&&logo.complete&&logo.naturalWidth>0){ctx.fillStyle="#fff";ctx.beginPath();ctx.roundRect(42,42,104,104,18);ctx.fill();const ratio=Math.min(82/logo.naturalWidth,82/logo.naturalHeight),w=logo.naturalWidth*ratio,h=logo.naturalHeight*ratio;ctx.drawImage(logo,42+(104-w)/2,42+(104-h)/2,w,h);}
    ctx.fillStyle="#fff";ctx.textAlign="left";ctx.font="bold 30px Arial, sans-serif";ctx.fillText("AS AADHAAR DESK",172,86);
    ctx.fillStyle="#dbeafe";ctx.font="16px Arial, sans-serif";ctx.fillText("ASSOCIATE WORK REPORT",174,122);
    ctx.textAlign="right";ctx.font="15px Arial, sans-serif";ctx.fillText(dateText,width-52,92);
    ctx.textAlign="left";ctx.fillStyle="#0f172a";ctx.font="bold 24px Arial, sans-serif";ctx.fillText(selectedName,margin,222);
    ctx.textAlign="right";ctx.fillStyle="#123b70";ctx.font="bold 19px Arial, sans-serif";ctx.fillText("TOTAL ENTRIES: "+all.length,width-margin,222);
    ctx.textAlign="left";ctx.fillStyle="#64748b";ctx.font="14px Arial, sans-serif";ctx.fillText("Date: "+dateText+"   |   Staff: "+staffName+"   |   Staff Mobile: "+staffMobile,margin,258);
    const drawCol=(items,rows,x,first)=>{
      ctx.fillStyle="#123b70";ctx.fillRect(x,tableTop,colWidth,headH);ctx.fillStyle="#fff";ctx.font="bold 15px Arial, sans-serif";ctx.textAlign="left";
      let cx=x+pad;specs.forEach(sp=>{ctx.fillText(sp.title,cx+5,tableTop+30);cx+=sp.width;});let y=tableTop+headH;
      items.forEach((entry,i)=>{const h=rows[i],bad=String(entry.status||"Executed").toLowerCase()==="rejected";
        ctx.fillStyle=bad?"#fee2e2":"#dcfce7";ctx.fillRect(x,y,colWidth,h);ctx.strokeStyle=bad?"#fca5a5":"#86efac";ctx.strokeRect(x,y,colWidth,h);
        ctx.fillStyle=bad?"#991b1b":"#166534";ctx.font="bold 15px Arial, sans-serif";cx=x+pad;
        ctx.fillStyle="#475569";ctx.font="bold 13px Arial, sans-serif";ctx.fillText(String(first+i+1),cx+2,y+23);cx+=22;
        measure.font="14px Arial, sans-serif";const a=wrap(entry.customerName||"—",specs[0].width-32),b=wrap((entry.workDetails||[]).join(", ")||"—",specs[1].width-12);
        ctx.fillStyle=bad?"#991b1b":"#166534";ctx.font="14px Arial, sans-serif";a.forEach((v,n)=>ctx.fillText(v,cx+4,y+23+n*19));cx+=specs[0].width;b.forEach((v,n)=>ctx.fillText(v,cx+4,y+23+n*19));
        ctx.fillStyle=bad?"#991b1b":"#166534";ctx.font="bold 12px Arial, sans-serif";ctx.textAlign="right";ctx.fillText(bad?"REJ":"EXE",x+colWidth-8,y+h-8);ctx.textAlign="left";y+=h+rowGap;});
    };
    drawCol(left,lh,margin,0);drawCol(right,rh,margin+colWidth+gap,1);
    const foot=height-footerH+8;ctx.fillStyle="#eff6ff";ctx.fillRect(margin,foot,width-margin*2,footerH-28);
    ctx.textAlign="center";ctx.fillStyle="#123b70";ctx.font="bold 22px Arial, sans-serif";ctx.fillText("THANK YOU FOR WORKING WITH US!",width/2,foot+42);
    ctx.fillStyle="#334155";ctx.font="17px Arial, sans-serif";ctx.fillText("We truly appreciate your support and cooperation.",width/2,foot+76);
    ctx.fillText("We are committed to serving your customers with care, accuracy and professionalism.",width/2,foot+105);
    ctx.fillText("Together, we deliver a smooth and reliable Aadhaar service experience.",width/2,foot+134);
    ctx.fillStyle="#16a34a";ctx.beginPath();ctx.arc(width/2-170,foot+177,19,0,Math.PI*2);ctx.fill();
    ctx.fillStyle="#fff";ctx.font="bold 20px Arial, sans-serif";ctx.fillText("☎",width/2-170,foot+184);
    ctx.fillStyle="#14532d";ctx.font="bold 21px Arial, sans-serif";ctx.fillText("WhatsApp Helpline: 9144607467",width/2+85,foot+184);
    ctx.textAlign="left";
    await exportCanvas(canvas,"AS_"+selectedName.replace(/[^a-z0-9]+/gi,"_")+"_Today_"+today+".png","png");
  }

  async function exportAgentWiseJpg() {
    const statsMap = getAgentStatsMap();
    const selectedKey = document.getElementById("viewAgentFilter").value || "ALL";
    const sorted = Object.values(statsMap).sort((a, b) => a.name.localeCompare(b.name));
    const selectedAgent = selectedKey === "ALL" ? null : statsMap[selectedKey];
    if (selectedKey !== "ALL" && !selectedAgent) {
      showToast("Select an associate before downloading.", "error");
      return;
    }

    const fromDate = document.getElementById("viewAgentFromDate").value;
    const toDate = document.getElementById("viewAgentToDate").value;
    if (fromDate && toDate && fromDate > toDate) {
      showToast("From Date cannot be later than To Date.", "error");
      return;
    }

    const allEntries = readJSON(STORAGE_KEYS.ENTRIES, []).filter((entry) => {
      if (entry.type !== "agent") return false;
      if (selectedAgent && normalizeKey(entry.agentName) !== selectedAgent.key) return false;
      if (fromDate && (!entry.dateKey || entry.dateKey < fromDate)) return false;
      if (toDate && (!entry.dateKey || entry.dateKey > toDate)) return false;
      return true;
    }).sort((a, b) => {
      const dateCompare = String(a.dateKey || "").localeCompare(String(b.dateKey || ""));
      return dateCompare || new Date(a.timestamp) - new Date(b.timestamp);
    });

    if (!allEntries.length) {
      showToast("No associate entries found for the selected filter.", "error");
      return;
    }

    const staffRecords = readJSON(STORAGE_KEYS.STAFF, []);
    const staffSummary = [];
    allEntries.forEach((entry) => {
      const member = staffRecords.find((item) =>
        (entry.staffId && normalizeKey(item.id) === normalizeKey(entry.staffId)) ||
        (!entry.staffId && entry.staffName && normalizeKey(item.name) === normalizeKey(entry.staffName))
      );
      const name = entry.staffName || member?.name || "";
      const mobile = member?.mobileNumber || entry.staffMobile || "";
      if (!name && !mobile) return;
      const key = normalizeKey(name) + "|" + String(mobile);
      if (!staffSummary.some((item) => item.key === key)) staffSummary.push({ key, name: name || "Staff", mobile: mobile || "—" });
    });
    const currentStaff = getCurrentStaff();
    if (!staffSummary.length && currentStaff) staffSummary.push({ key: normalizeKey(currentStaff.name), name: currentStaff.name, mobile: currentStaff.mobileNumber || "—" });

    const agentNames = [...new Set(allEntries.map((entry) => entry.agentName).filter(Boolean))];
    const headingAgent = selectedAgent ? selectedAgent.name : (agentNames.length === 1 ? agentNames[0] : "All Associates");
    const dateLabel = fromDate && toDate
      ? (fromDate === toDate ? new Date(fromDate + "T00:00:00").toLocaleDateString("en-IN") : new Date(fromDate + "T00:00:00").toLocaleDateString("en-IN") + " - " + new Date(toDate + "T00:00:00").toLocaleDateString("en-IN"))
      : fromDate ? "From " + new Date(fromDate + "T00:00:00").toLocaleDateString("en-IN")
      : toDate ? "Up to " + new Date(toDate + "T00:00:00").toLocaleDateString("en-IN")
      : "All Dates";

    // Portrait receipt sized for comfortable viewing on a mobile screen.
    const width = 900;
    const margin = 28;
    const tableWidth = width - margin * 2;
    const rowHeight = 58;
    const staffLineCount = Math.max(1, Math.ceil(staffSummary.length / 2));
    const tableTop = 258 + staffLineCount * 30;
    const footerHeight = 170;
    const height = tableTop + 48 + allEntries.length * rowHeight + footerHeight;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      showToast("Could not prepare the JPG report.", "error");
      return;
    }
    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(16, 16, width - 32, height - 32);
    ctx.strokeStyle = "#dbe3ee";
    ctx.lineWidth = 2;
    ctx.strokeRect(16, 16, width - 32, height - 32);

    // Official app logo from the repository.
    try {
      const logo = new Image();
      logo.src = "as-infotech-logo.png";
      await new Promise((resolve, reject) => {
        logo.onload = resolve;
        logo.onerror = reject;
      });
      const maxLogoW = 150, maxLogoH = 100;
      const ratio = Math.min(maxLogoW / logo.width, maxLogoH / logo.height);
      const logoW = logo.width * ratio, logoH = logo.height * ratio;
      ctx.drawImage(logo, (width - logoW) / 2, 32, logoW, logoH);
    } catch (_) {
      // Keep the receipt usable if the logo asset cannot be loaded.
      ctx.fillStyle = "#123b70";
      ctx.font = "bold 30px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("A.S INFOTECH", width / 2, 78);
      ctx.textAlign = "left";
    }

    ctx.textAlign = "center";
    ctx.fillStyle = "#123b70";
    ctx.font = "bold 30px sans-serif";
    const headingText = headingAgent + " - " + dateLabel + " - " + allEntries.length + " Entries";
    ctx.fillText(headingText, width / 2, 178, width - 64);

    ctx.fillStyle = "#64748b";
    ctx.font = "bold 19px sans-serif";
    const maxStaffWidth = width - 72;
    const staffLines = [];
    const staffList = staffSummary.length ? staffSummary : [{ name: "—", mobile: "—" }];
    for (let i = 0; i < staffList.length; i += 2) {
      staffLines.push(staffList.slice(i, i + 2).map((staff) => staff.name + "  " + staff.mobile).join("     |     "));
    }
    staffLines.forEach((line, index) => ctx.fillText(line, width / 2, 218 + index * 30, maxStaffWidth));

    ctx.strokeStyle = "#cbd5e1";
    ctx.beginPath();
    ctx.moveTo(36, tableTop - 14);
    ctx.lineTo(width - 36, tableTop - 14);
    ctx.stroke();

    const drawTable = (x, firstIndex, count) => {
      const colWidths = [62, 230, 280, 272];
      const headers = ["Sl. No.", "Customer Name", "Work Details", "Work Status"];
      let colX = x;
      ctx.fillStyle = "#123b70";
      ctx.fillRect(x, tableTop, tableWidth, 48);
      ctx.font = "bold 18px sans-serif";
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "left";
      headers.forEach((header, index) => {
        ctx.fillText(header, colX + 10, tableTop + 30);
        colX += colWidths[index];
      });

      for (let row = 0; row < count; row++) {
        const entry = allEntries[firstIndex + row];
        const y = tableTop + 48 + row * rowHeight;
        const rejected = entry.status === "Rejected";
        const rowColor = rejected ? "#dc2626" : "#15803d";
        ctx.fillStyle = row % 2 === 0 ? "#ffffff" : "#f8fafc";
        ctx.fillRect(x, y, tableWidth, rowHeight);
        ctx.strokeStyle = "#dbe3ee";
        ctx.strokeRect(x, y, tableWidth, rowHeight);
        ctx.fillStyle = rowColor;
        ctx.font = "bold 18px sans-serif";
        ctx.textAlign = "left";
        const values = [
          String(firstIndex + row + 1),
          String(entry.customerName || "—"),
          (entry.workDetails || []).join(", ") || "—",
          String(entry.status || "Executed").toUpperCase()
        ];
        colX = x;
        values.forEach((value, index) => {
          const maxWidth = colWidths[index] - 18;
          let display = value;
          while (display.length > 3 && ctx.measureText(display).width > maxWidth) display = display.slice(0, -2) + "…";
          ctx.fillText(display, colX + 10, y + 26);
          colX += colWidths[index];
        });
      }
    };

    drawTable(margin, 0, allEntries.length);

    const footerY = tableTop + 48 + allEntries.length * rowHeight + 28;
    ctx.strokeStyle = "#cbd5e1";
    ctx.beginPath();
    ctx.moveTo(54, footerY - 12);
    ctx.lineTo(width - 54, footerY - 12);
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.fillStyle = "#15803d";
    ctx.beginPath();
    ctx.arc(width / 2 - 118, footerY + 16, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 21px sans-serif";
    ctx.fillText("☎", width / 2 - 118, footerY + 23);
    ctx.fillStyle = "#15803d";
    ctx.font = "bold 23px sans-serif";
    ctx.fillText("HELPDESK", width / 2 + 2, footerY + 24);
    ctx.fillStyle = "#123b70";
    ctx.font = "bold 29px sans-serif";
    ctx.fillText("9144607467", width / 2, footerY + 56);
    ctx.fillStyle = "#475569";
    ctx.font = "bold 19px sans-serif";
    ctx.fillText("Thank you for working with us.", width / 2, footerY + 84);
    ctx.font = "17px sans-serif";
    ctx.fillText("We value your trust and are committed to serving your customers", width / 2, footerY + 106);
    ctx.fillText("with friendly, reliable and professional support.", width / 2, footerY + 126);
    ctx.textAlign = "left";

    const safeAgent = headingAgent.replace(/[^a-z0-9_-]+/gi, "_");
    const safeDate = (fromDate || toDate || todayDateKey()).replace(/[^0-9-]/g, "");
    await exportCanvas(canvas, "AS_Associate_Entry_" + safeAgent + "_" + safeDate + ".jpg", "jpg");
  }

  // Create a standalone PNG acknowledgement for exactly one payment record.
  async function downloadAssociateSummarySlip() {
    const select = document.getElementById("associateSlipSelect");
    const selected = select ? (select.value || "__ALL__") : "__ALL__";
    const periodSelect = document.getElementById("associateSlipPeriod");
    const period = periodSelect ? periodSelect.value : "all";
    const today = new Date();
    let start = "", end = "", periodLabel = "All Time";
    if (period === "daily") {
      start = end = dateKeyForDate(today);
      periodLabel = "Daily · " + start;
    } else if (period === "weekly") {
      const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      const day = monday.getDay();
      monday.setDate(monday.getDate() - (day === 0 ? 6 : day - 1));
      const saturday = new Date(monday);
      saturday.setDate(monday.getDate() + 5);
      start = dateKeyForDate(monday);
      end = dateKeyForDate(saturday);
      periodLabel = "Weekly · " + start + " to " + end;
    } else if (period === "monthly") {
      const range = monthRange(today.getFullYear(), today.getMonth());
      start = range.start;
      end = range.end;
      periodLabel = "Monthly · " + today.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    }

    const statsMap = getAgentStatsMap();
    const all = Object.values(statsMap).sort((a, b) => a.name.localeCompare(b.name));
    const periodEntries = readJSON(STORAGE_KEYS.ENTRIES, []).filter((entry) =>
      entry.type === "agent" && dateInRange(entry.dateKey || "", start, end)
    );
    const periodPayments = readJSON(STORAGE_KEYS.PAYMENTS, []).filter((payment) =>
      dateInRange(payment.dateKey || "", start, end)
    );
    const associatesForPeriod = all.map((agent) => {
      const entries = periodEntries.filter((entry) => normalizeKey(entry.agentName) === agent.key);
      const payments = periodPayments.filter((payment) =>
        (payment.agentKey || normalizeKey(payment.agentName)) === agent.key
      );
      const paidAmount = payments.filter((payment) => payment.type !== "waiver")
        .reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
      const waivedAmount = payments.filter((payment) => payment.type === "waiver")
        .reduce((sum, payment) => sum + (Number(payment.waivedAmount) || 0), 0);
      const validEntries = entries.filter((entry) => entry.status !== "Rejected");
      const totalAmount = validEntries.reduce((sum, entry) => sum + getEntryAmount(entry, statsMap), 0);
      return {
        ...agent,
        totalEntries: entries.length,
        totalAmount,
        paidAmount,
        waivedAmount,
        dueAmount: Math.max(0, totalAmount - paidAmount - waivedAmount)
      };
    });
    const associates = (selected === "__ALL__" ? associatesForPeriod : associatesForPeriod.filter((item) => item.key === selected))
      .filter((item) => period === "all" || item.totalEntries > 0 || item.paidAmount > 0 || item.waivedAmount > 0);
    if (!associates.length) { showToast("No Associate records found for the selected period.", "error"); return; }

    const navy = "#123b70", ink = "#17324f", muted = "#64748b", line = "#dce5f0";
    const money = (value) => formatMoney(Math.max(0, Number(value) || 0));
    const totals = associates.reduce((sum, a) => {
      sum.entries += Number(a.totalEntries) || 0;
      sum.amount += Number(a.totalAmount) || 0;
      sum.paid += Number(a.paidAmount) || 0;
      sum.due += Math.max(0, Number(a.dueAmount) || 0);
      sum.waived += Number(a.waivedAmount) || 0;
      return sum;
    }, { entries: 0, amount: 0, paid: 0, due: 0, waived: 0 });

    const isAll = selected === "__ALL__";
    const rowHeight = isAll ? 76 : 104;
    const headerHeight = 250;
    const bodyTop = 292;
    const bodyBottom = isAll ? 430 + associates.length * rowHeight : 1010;
    const canvas = document.createElement("canvas");
    canvas.width = 1400;
    canvas.height = Math.max(1120, bodyBottom + 170);
    const ctx = canvas.getContext("2d");
    if (!ctx) { showToast("Could not prepare the PNG slip.", "error"); return; }

    ctx.fillStyle = "#f2f6fc";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = navy;
    ctx.fillRect(0, 0, canvas.width, headerHeight);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.font = "bold 54px sans-serif";
    ctx.fillText("A.S INFOTECH", 700, 82);
    ctx.font = "bold 30px sans-serif";
    ctx.fillText("AS AADHAAR DESK", 700, 132);
    ctx.fillStyle = "#dceaff";
    ctx.font = "bold 34px sans-serif";
    ctx.fillText((isAll ? "ALL ASSOCIATES" : "ASSOCIATE") + " " + (period === "all" ? "SUMMARY SLIP" : period.toUpperCase() + " SLIP"), 700, 202);

    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = line;
    ctx.lineWidth = 3;
    ctx.fillRect(55, bodyTop, 1290, canvas.height - bodyTop - 115);
    ctx.strokeRect(55, bodyTop, 1290, canvas.height - bodyTop - 115);

    const drawText = (text, x, y, font, color = ink, align = "left") => {
      ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align;
      ctx.fillText(String(text), x, y);
    };
    const drawRule = (y) => {
      ctx.strokeStyle = line; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(95, y); ctx.lineTo(1305, y); ctx.stroke();
    };

    drawText(periodLabel, 700, 330, "bold 20px sans-serif", muted, "center");

    if (!isAll) {
      const a = associates[0];
      drawText("ASSOCIATE NAME", 105, 365, "bold 22px sans-serif", muted);
      drawText(a.name, 105, 414, "bold 40px sans-serif", navy);
      const status = Number(a.dueAmount) > 0 ? "DUE OUTSTANDING" :
        (Number(a.waivedAmount) > 0 ? "SETTLED WITH WAIVER" : "FULLY PAID");
      ctx.fillStyle = Number(a.dueAmount) > 0 ? "#fff1f0" : "#e9f8ef";
      ctx.fillRect(105, 450, 1190, 62);
      drawText(status, 700, 490, "bold 24px sans-serif",
        Number(a.dueAmount) > 0 ? "#a12c25" : "#087443", "center");

      const rows = [
        ["TOTAL ENTRIES", String(Number(a.totalEntries) || 0)],
        ["TOTAL ENTRY AMOUNT", money(a.totalAmount)],
        ["PAYMENT RECEIVED", money(a.paidAmount)]
      ];
      if (Number(a.dueAmount) > 0) rows.push(["DUE BALANCE", money(a.dueAmount)]);
      if (Number(a.waivedAmount) > 0) rows.push(["DUE WAIVED", money(a.waivedAmount)]);
      let y = 600;
      rows.forEach(([label, value]) => {
        drawText(label, 110, y, "bold 22px sans-serif", muted);
        drawText(value, 1285, y, "bold 30px sans-serif", navy, "right");
        drawRule(y + 34);
        y += 105;
      });
    } else {
      drawText("ASSOCIATE-WISE ACCOUNT SUMMARY", 100, 355, "bold 25px sans-serif", navy);
      const cols = [
        { label: "ASSOCIATE", x: 100, align: "left" },
        { label: "ENTRIES", x: 570, align: "right" },
        { label: "ENTRY AMOUNT", x: 790, align: "right" },
        { label: "PAYMENT", x: 1000, align: "right" },
        { label: "DUE", x: 1150, align: "right" },
        { label: "WAIVED", x: 1300, align: "right" }
      ];
      ctx.fillStyle = "#eaf1fa"; ctx.fillRect(80, 385, 1240, 58);
      cols.forEach(col => drawText(col.label, col.x, 422, "bold 16px sans-serif", navy, col.align));
      let y = 490;
      associates.forEach((a, index) => {
        if (index % 2 === 0) { ctx.fillStyle = "#f8fbff"; ctx.fillRect(80, y - 39, 1240, rowHeight); }
        let name = String(a.name || "Associate");
        while (name.length > 3 && ctx.measureText(name).width > 420) name = name.slice(0, -2) + "…";
        drawText(name, 100, y, "bold 19px sans-serif", ink);
        drawText(String(Number(a.totalEntries) || 0), 570, y, "bold 18px sans-serif", ink, "right");
        drawText(money(a.totalAmount), 790, y, "bold 18px sans-serif", ink, "right");
        drawText(money(a.paidAmount), 1000, y, "bold 18px sans-serif", ink, "right");
        drawText(Number(a.dueAmount) > 0 ? money(a.dueAmount) : "—", 1150, y, "bold 18px sans-serif", Number(a.dueAmount) > 0 ? "#b42318" : muted, "right");
        drawText(Number(a.waivedAmount) > 0 ? money(a.waivedAmount) : "—", 1300, y, "bold 18px sans-serif", Number(a.waivedAmount) > 0 ? "#8a5a00" : muted, "right");
        drawRule(y + 30);
        y += rowHeight;
      });
      ctx.fillStyle = "#eaf1fa"; ctx.fillRect(80, y - 40, 1240, 70);
      drawText("TOTAL", 100, y + 3, "bold 20px sans-serif", navy);
      drawText(String(totals.entries), 570, y + 3, "bold 19px sans-serif", navy, "right");
      drawText(money(totals.amount), 790, y + 3, "bold 19px sans-serif", navy, "right");
      drawText(money(totals.paid), 1000, y + 3, "bold 19px sans-serif", navy, "right");
      drawText(totals.due > 0 ? money(totals.due) : "—", 1150, y + 3, "bold 19px sans-serif", navy, "right");
      drawText(totals.waived > 0 ? money(totals.waived) : "—", 1300, y + 3, "bold 19px sans-serif", navy, "right");
    }

    drawText("A.S INFOTECH  •  INTERNAL ACCOUNT STATEMENT", 700, canvas.height - 72, "bold 21px sans-serif", navy, "center");
    drawText("This is an internal statement, not a bank-issued receipt.", 700, canvas.height - 38, "18px sans-serif", muted, "center");
    const safeName = isAll ? "All_Associates" : String(associates[0].name || "Associate").replace(/[^a-z0-9_-]+/gi, "_");
    await exportCanvas(canvas, "Associate_Summary_" + safeName + "_" + period + ".png", "png");
  }
  // ---------- Payment Tab Logic ----------
  // Payment opening balance starts on 21 Dec 2026. Historical records remain untouched.
  function getPaymentStatsMap() {
    // The opening balance is zero before 21 Dec 2026; source records are not changed.
    const cutoff = "2026-12-21";
    // Payment must not depend on the legacy ledger calculator: an exception
    // there previously left the entire Payment panel at its static zero state.
    const stats = {};
    const registered = readJSON(STORAGE_KEYS.AGENTS, {});
    if (registered && typeof registered === "object") {
      Object.entries(registered).forEach(([storedKey, item]) => {
        const record = item && typeof item === "object" ? item : {};
        const name = String(record.name || record.agentName || storedKey).trim();
        const key = normalizeKey(name);
        if (!key || ["xxx", "yyy", "zzz"].includes(key)) return;
        const rate = Number(record.rate);
        stats[key] = { key, name, rate: Number.isFinite(rate) && rate > 0 ? rate : 0,
          totalEntries: 0, rejectedCount: 0, legacyCount: 0, validCount: 0,
          totalAmount: 0, paidAmount: 0, waivedAmount: 0, dueAmount: 0, entries: [] };
      });
    }
    const rawEntries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const payments = readJSON(STORAGE_KEYS.PAYMENTS, []);
    const dateOf = (record) => {
      const raw = String(record?.dateKey || record?.date || record?.timestamp || record?.createdAt || "").trim();
      if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
      const match = raw.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
      if (match) return match[3] + "-" + match[2].padStart(2, "0") + "-" + match[1].padStart(2, "0");
      const parsed = Date.parse(raw);
      return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : "";
    };
    const fallbackRate = (name) => {
      const key = normalizeKey(name);
      return key === "pranab" ? 230 : (key === "munna" || key === "munna p" ? 200 : 250);
    };
    // Rebuild the Payment-only period totals directly from saved entries.
    // Do not rely on legacy settlement flags or historical due totals.
    Object.values(stats).forEach((associate) => {
      associate.totalEntries = 0;
      associate.rejectedCount = 0;
      associate.legacyCount = 0;
      associate.validCount = 0;
      associate.totalAmount = 0;
      associate.paidAmount = 0;
      associate.waivedAmount = 0;
      associate.dueAmount = 0;
    });
    (Array.isArray(rawEntries) ? rawEntries : []).forEach((entry) => {
      if (!entry || !["agent", "associate"].includes(String(entry.type || "").trim().toLowerCase())) return;
      if (dateOf(entry) < cutoff) return;
      const name = String(entry.agentName || entry.associateName || "").trim();
      const key = normalizeKey(name);
      if (!key || ["xxx", "yyy", "zzz"].includes(key)) return;
      if (!stats[key]) {
        stats[key] = { key, name, rate: fallbackRate(name), totalEntries: 0,
          rejectedCount: 0, legacyCount: 0, validCount: 0, totalAmount: 0,
          paidAmount: 0, waivedAmount: 0, dueAmount: 0, entries: [] };
      }
      const associate = stats[key];
      associate.totalEntries++;
      if (["rejected", "reject"].includes(String(entry.status || "").trim().toLowerCase())) {
        associate.rejectedCount++;
      } else {
        associate.validCount++;
      }
    });
    Object.values(stats).forEach((associate) => {
      const rate = Number(associate.rate) > 0 ? Number(associate.rate) : fallbackRate(associate.name);
      associate.totalAmount = associate.validCount * rate;
    });
    (Array.isArray(payments) ? payments : []).forEach((payment) => {
      if (!payment || dateOf(payment) < cutoff) return;
      const key = normalizeKey(payment.agentKey || payment.agentName || payment.associateName);
      const associate = stats[key];
      if (!associate) return;
      if (payment.type === "waiver") associate.waivedAmount += Number(payment.waivedAmount) || 0;
      else associate.paidAmount += Number(payment.amount) || 0;
    });
    Object.values(stats).forEach((associate) => {
      associate.dueAmount = Math.max(0, associate.totalAmount - associate.paidAmount - associate.waivedAmount);
    });
    return stats;
  }

  function renderPaymentSnapshot() {
    const key = document.getElementById("payAgentSelect").value;
    const box = document.getElementById("payAgentSnapshot");
    if (!key) {
      box.classList.add("hidden");
      box.innerHTML = "";
      const waiveAction = document.getElementById("payAgentWaiveAction");
      if (waiveAction) waiveAction.innerHTML = "";
      return;
    }
    const statsMap = getPaymentStatsMap();
    const s = statsMap[key];
    if (!s) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    box.innerHTML = `
      <div><strong>${escapeHtml(s.name)}</strong> &bull; Rate: ${formatMoney(s.rate)}/work</div>
      <div>Total: ${s.totalEntries} | Rejected: ${s.rejectedCount} | Valid: ${s.validCount}</div>
      <div>Total Amount: <strong>${formatMoney(s.totalAmount)}</strong> | Paid: <strong>${formatMoney(s.paidAmount)}</strong></div>
      <div>Already Waived: <strong>${formatMoney(s.waivedAmount)}</strong></div>
      <div>Remaining Due: <strong class="due-highlight">${formatMoney(Math.max(0, s.dueAmount))}</strong></div>
    `;
    const waiveAction = document.getElementById("payAgentWaiveAction");
    if (waiveAction) waiveAction.innerHTML = "";
    // Always prefill the selected Associate's current due amount.
    const amountInput = document.getElementById("payAmount");
    if (amountInput) {
      const dueValue = Math.max(0, Number(s.dueAmount) || 0);
      amountInput.value = dueValue.toFixed(2).replace(/\.00$/, "");
    }
  }

  function renderPaymentTab() {
    const statsMap = getPaymentStatsMap();
    // Read-only diagnostics: distinguish empty data from date filtering or stale deployment.
    const sourceEntries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const sourceAgents = readJSON(STORAGE_KEYS.AGENTS, {});
    const sourceCount = Array.isArray(sourceEntries) ? sourceEntries.length : 0;
    const agentCount = sourceAgents && typeof sourceAgents === "object" ? Object.keys(sourceAgents).length : 0;
    const activeCount = Object.values(statsMap).filter(a => Number(a.totalEntries) > 0).length;
    const diagnosticText = "Payment data check: Entries " + sourceCount +
      " | Associates " + agentCount + " | New-period associates " + activeCount +
      " | Version P-20261221-4";
    // Payment UI must list only currently registered Associates. Historical
    // entries/payments for deleted test Associates remain stored for audit,
    // but their names are hidden from active Payment selections and summaries.
    // Include associates recovered from historical entries as well as the current registry.
    // This prevents a temporarily empty/stale registry from hiding all Payment choices.
    const registeredAssociateKeys = new Set(Object.values(statsMap).map((associate) => normalizeKey(associate.name)));
    const sorted = Object.values(statsMap)
      .filter((associate) => registeredAssociateKeys.has(normalizeKey(associate.name)))
      .sort((a, b) => a.name.localeCompare(b.name));

    const select = document.getElementById("payAgentSelect");
    const prev = select.value;
    const dueAssociates = sorted.filter((a) => Number(a.dueAmount) > 0);
    const totals=document.getElementById("crystalPaymentTotals");
    if (totals) {
      let diagnostic = document.getElementById("paymentDataDiagnostic");
      if (!diagnostic) {
        diagnostic = document.createElement("p");
        diagnostic.id = "paymentDataDiagnostic";
        diagnostic.style.cssText = "font-size:12px;opacity:.85;margin:8px 0;overflow-wrap:anywhere";
        totals.insertAdjacentElement("afterend", diagnostic);
      }
      diagnostic.textContent = diagnosticText;
    }
    if(totals) totals.innerHTML='<article><span>Collected</span><strong>'+formatMoney(sorted.reduce((n,a)=>n+(Number(a.paidAmount)||0),0))+'</strong></article><article><span>Outstanding Due</span><strong>'+formatMoney(dueAssociates.reduce((n,a)=>n+(Number(a.dueAmount)||0),0))+'</strong></article>';
    select.innerHTML = `<option value="">Select</option>` +
      sorted.map((a) => `<option value="${escapeHtml(a.key)}">${escapeHtml(a.name)} — Due: ${formatMoney(a.dueAmount)}</option>`).join("");
    if (prev && sorted.some((a) => a.key === prev)) {
      select.value = prev;
    } else {
      select.value = "";
    }
    renderPaymentSnapshot();

    const slipSelect = document.getElementById("associateSlipSelect");
    if (slipSelect) {
      const previousSlipSelection = slipSelect.value;
      slipSelect.innerHTML = '<option value="">Select Assoc.</option><option value="__ALL__">All Assoc.</option>' +
        sorted.map((a) => '<option value="' + escapeHtml(a.key) + '">' + escapeHtml(a.name) + '</option>').join("");
      if ([...slipSelect.options].some((option) => option.value === previousSlipSelection)) {
        slipSelect.value = previousSlipSelection;
      }
    }

    const waiveCard = document.getElementById("adminWaiveCard");
    const waiveSelect = document.getElementById("adminWaiveAssociateSelect");
    const waiveButton = document.getElementById("adminWaiveSelectedBtn");
    if (waiveCard) waiveCard.classList.toggle("hidden", !isAdminPaymentManager());
    if (waiveSelect) {
      const previousWaiveSelection = waiveSelect.value;
      const dueForWaiver = sorted.filter((a) => Number(a.dueAmount) > 0);
      waiveSelect.innerHTML = '<option value="">Select</option>' +
        dueForWaiver.map((a) => '<option value="' + escapeHtml(a.key) + '">' + escapeHtml(a.name) + ' — Due: ' + formatMoney(a.dueAmount) + '</option>').join("");
      if (dueForWaiver.some((a) => a.key === previousWaiveSelection)) waiveSelect.value = previousWaiveSelection;
      const waiveAmountField = document.getElementById("adminWaiveAmount");
      if (waiveButton) waiveButton.disabled = !(waiveSelect.value && waiveAmountField && Number(waiveAmountField.value) > 0);
    }

    const summaryEl = document.getElementById("paymentAgentsSummary");
    const associatesWithDue = sorted.filter((a) => Number(a.totalEntries) > 0 || Number(a.paidAmount) > 0 || Number(a.dueAmount) > 0);
    if (associatesWithDue.length === 0) {
      summaryEl.innerHTML = `<div class="empty-state">No outstanding dues.</div>`;
    } else {
      summaryEl.innerHTML = `
        <div class="payment-table-wrap">
          <table class="payment-data-table">
            <thead><tr><th>Name</th><th>Entry</th><th>Amount</th><th>Paid</th><th>Due</th></tr></thead>
            <tbody>${associatesWithDue.map((a, index) => `
              <tr><td class="payment-name-cell">${String(index + 1).padStart(2, "0")}. ${escapeHtml(a.name)}</td><td>${Number(a.totalEntries) || 0}</td><td>${formatMoney(a.totalAmount)}</td><td>${formatMoney(a.paidAmount)}</td><td class="payment-due-value">${formatMoney(a.dueAmount)}</td></tr>
            `).join("")}</tbody>
          </table>
        </div>`;
    }

    const payments = readJSON(STORAGE_KEYS.PAYMENTS, [])
      .filter((payment) => String(payment.dateKey || payment.timestamp || "").slice(0, 10) >= "2026-12-21" && registeredAssociateKeys.has(normalizeKey(payment.agentName)));
    const historyEl = document.getElementById("paymentHistoryList");
    if (payments.length === 0) {
      historyEl.innerHTML = `<div class="empty-state">No payments recorded yet.</div>`;
    } else {
      historyEl.innerHTML = `
        <div class="payment-table-wrap">
          <table class="payment-data-table payment-history-table">
            <thead><tr><th>Name</th><th>Date</th><th>By</th><th>Amount</th></tr></thead>
            <tbody>${payments.slice().sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).map((p, index) => `
              <tr>
                <td class="payment-name-cell">${String(index + 1).padStart(2, "0")}. ${escapeHtml(p.agentName || "-")}</td>
                <td>${escapeHtml((() => { const d = new Date(p.timestamp); return Number.isNaN(d.getTime()) ? p.timestamp : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }); })())}</td>
                <td>${p.type === "waiver" ? "Admin (Waiver)" : escapeHtml(p.staffName || "-")}</td>
                <td class="payment-history-amount"><strong>${p.type === "waiver" ? "Waived " + formatMoney(p.waivedAmount) : formatMoney(p.amount)}</strong>${isAdminPaymentManager() && p.type !== "waiver" ? ` <button type="button" class="btn btn-outline btn-xs payment-edit-compact" data-admin-edit-payment="${escapeHtml(p.id)}">Edit</button>` : ""}${p.note ? `<span class="payment-history-note">${escapeHtml(p.note)}</span>` : ""}</td>
              </tr>
            `).join("")}</tbody>
          </table>
        </div>`;
    }
  }

  function getAgentBranchBreakdown(statsMap = getAgentStatsMap()) {
    const entries = readJSON(STORAGE_KEYS.ENTRIES, []);
    const payments = readJSON(STORAGE_KEYS.PAYMENTS, []);
    const grouped = new Map();
    const agentEntries = new Map();
    entries.forEach((entry) => {
      const bank = entry.bankName || "Unknown bank";
      const branch = entry.branchName || "Unknown branch";
      const key = `${normalizeKey(bank)}|${normalizeKey(branch)}`;
      if (!grouped.has(key)) grouped.set(key, { bank, branch, entries: 0, amount: 0, due: 0, paid: 0 });
      const group = grouped.get(key);
      group.entries += 1;
      group.amount += getEntryAmount(entry, statsMap);
      if (entry.type === "agent" && entry.status !== "Rejected") {
        const agentKey = normalizeKey(entry.agentName);
        if (!agentEntries.has(agentKey)) agentEntries.set(agentKey, []);
        agentEntries.get(agentKey).push({ entry, group });
      }
    });

    agentEntries.forEach((agentWork, agentKey) => {
      const agentPayments = payments
        .filter((payment) => (payment.agentKey || normalizeKey(payment.agentName)) === agentKey)
        .reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
      agentWork.sort((a, b) => new Date(a.entry.timestamp) - new Date(b.entry.timestamp));
      let remainingPayments = agentPayments;
      agentWork.forEach(({ entry, group }) => {
        const workAmount = entry.legacySettled === true ? 0 : getEntryAmount(entry, statsMap);
        const allocated = Math.min(workAmount, remainingPayments);
        group.paid += allocated;
        group.due += workAmount - allocated;
        remainingPayments -= allocated;
      });
    });
    return Array.from(grouped.values()).sort((a, b) =>
      `${a.bank} ${a.branch}`.localeCompare(`${b.bank} ${b.branch}`)
    );
  }

  function renderDueTab() {
    populateCustomReportAssociateSelect();
    renderCustomReportAssociateDetails();
    const crystalLedger=document.getElementById("crystalLedgerAssociate");
    if(crystalLedger){
      const previous=crystalLedger.value;
      crystalLedger.innerHTML='<option value="">Select Associate</option>'+Object.values(getAgentStatsMap()).filter(a=>a&&a.name&&a.testOnly!==true).sort((a,b)=>a.name.localeCompare(b.name)).map(a=>'<option value="'+escapeHtml(a.key)+'">'+escapeHtml(a.name)+'</option>').join("");
      if([...crystalLedger.options].some(o=>o.value===previous))crystalLedger.value=previous;
    }
    const select = document.getElementById("associateLedgerSelect");
    const branchContainer = document.getElementById("bankBranchDueList");
    if (!select) return;
    try {
      const deletedKeys = new Set(readJSON("as_deleted_associate_keys", []).map(normalizeKey));
      const statsMap = getAgentStatsMap();
      // The live registry can temporarily be empty/stale after cloud refresh.
      // Build the picker from the merged stats map so historical Associates remain selectable.
      const agents = Object.values(statsMap)
        .filter((agent) => agent && agent.name &&
          agent.testOnly !== true &&
          !deletedKeys.has(normalizeKey(agent.name)))
        .sort((a, b) => a.name.localeCompare(b.name));
      const previous = select.value;
      select.innerHTML = '<option value="">Select Assoc.</option>' + agents.map((agent) =>
        '<option value="' + escapeHtml(agent.key) + '">' + escapeHtml(agent.name) + '</option>'
      ).join("");
      if (agents.some((agent) => agent.key === previous)) select.value = previous;
      if (branchContainer) {
        const branchGroups = getAgentBranchBreakdown(statsMap);
        branchContainer.innerHTML = branchGroups.length ? branchGroups.map(group => `
          <div class="entry-item"><div class="entry-top"><strong>${escapeHtml(group.bank)} · ${escapeHtml(group.branch)}</strong><span>${group.entries} entries</span></div>
          <div class="agent-metrics"><div class="metric-pill"><span>Work amount</span><strong>${formatMoney(group.amount)}</strong></div>
          <div class="metric-pill"><span>Associate due (oldest work first)</span><strong>${formatMoney(group.due)}</strong></div></div></div>`).join("") : '<div class="empty-state">No bank or branch entries recorded yet.</div>';
      }
    } catch (error) {
      console.error("Associate ledger selector failed:", error);
      select.innerHTML = '<option value="">Assoc. list could not load</option>';
    }
  }

  let activeAssociateLedgerKey = "";

  function formatLedgerBankName(value) {
    const raw = String(value || "—").trim();
    return raw
      .replace(/UNIONBANKOFINDIA/gi, "UNION BANK OF INDIA")
      .replace(/STATEBANKOFINDIA/gi, "STATE BANK OF INDIA")
      .replace(/PUNJABNATIONALBANK/gi, "PUNJAB NATIONAL BANK")
      .replace(/BANKOFINDIA/gi, "BANK OF INDIA")
      .replace(/CENTRALBANKOFINDIA/gi, "CENTRAL BANK OF INDIA")
      .replace(/INDIANBANK/gi, "INDIAN BANK")
      .replace(/CANARABANK/gi, "CANARA BANK")
      .replace(/HDFCBANK/gi, "HDFC BANK")
      .replace(/ICICIBANK/gi, "ICICI BANK")
      .replace(/AXISBANK/gi, "AXIS BANK");
  }

  function getAssociateLedgerItems(key) {
    const stats = getAgentStatsMap()[key];
    if (!stats) return [];
    return [
      ...stats.entries.map((entry) => ({
        timestamp: entry.timestamp, dateKey: entry.dateKey,
        customerName: entry.customerName || "—",
        bankName: entry.bankName || "", branchName: entry.branchName || "",
        bankBranch: [formatLedgerBankName(entry.bankName), entry.branchName || "—"].filter(Boolean).join(" / "),
        workDetails: Array.isArray(entry.workDetails) ? entry.workDetails : [], work: (Array.isArray(entry.workDetails) ? entry.workDetails : []).map(v=>String(v).trim().toUpperCase()).filter(Boolean).join(", ") || entry.work || entry.workType || "—",
        status: String(entry.status || "").toLowerCase() === "rejected" || String(entry.status || "").toLowerCase() === "reject" ? "REJ" : "EXE",
        totalPayment: getEntryAmount(entry, getAgentStatsMap()), paid: 0, waived: 0, rowType: "work"
      })),
      ...readJSON(STORAGE_KEYS.PAYMENTS, [])
        .filter((payment) => (payment.agentKey || normalizeKey(payment.agentName)) === key)
        .map((payment) => ({
          timestamp: payment.timestamp, dateKey: payment.dateKey,
          customerName: "—",
          bankName: payment.bankName || "", branchName: payment.branchName || "",
          bankBranch: [formatLedgerBankName(payment.bankName), payment.branchName || "—"].filter(Boolean).join(" / "),
          work: payment.type === "waiver" ? "WAIVE" : "PAYMENT",
          status: "—",
          totalPayment: 0,
          paid: payment.type === "waiver" ? 0 : (Number(payment.amount) || 0),
          waived: payment.type === "waiver" ? (Number(payment.waivedAmount) || 0) : 0,
          rowType: payment.type === "waiver" ? "waive" : "payment"
        }))
    ].sort((a,b) => new Date(a.timestamp || a.dateKey) - new Date(b.timestamp || b.dateKey));
  }

  function renderLedgerAgentOptions() {
    const select = document.getElementById("ledgerAgentSelect");
    if (!select) return;
    const search = normalizeKey(document.getElementById("ledgerAgentSearch")?.value || "");
    const previous = select.value;
    const stats = getAgentStatsMap();
    const agents = Object.values(stats)
      .filter(agent => agent && agent.name && agent.testOnly !== true && (!search || normalizeKey(agent.name).includes(search)))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    select.innerHTML = '<option value="">Select an Assoc.</option>' +
      agents.map(agent => '<option value="' + escapeHtml(agent.key) + '">' + escapeHtml(agent.name) + '</option>').join("");
    if (agents.some(agent => agent.key === previous)) select.value = previous;
  }

  function renderLedgerTab() {
    const typeSelect = document.getElementById("ledgerTypeSelect");
    const agentSelect = document.getElementById("ledgerAgentSelect");
    const staffSelect = document.getElementById("ledgerStaffSelect");
    const summary = document.getElementById("ledgerSummary");
    const transactions = document.getElementById("ledgerTransactions");
    if (!typeSelect || !agentSelect || !staffSelect || !summary || !transactions) return;

    const type = typeSelect.value || "agent";
    renderLedgerAgentOptions();
    const allStaffSalaries = getStaffSalaryStats();
    const previousStaffSelection = staffSelect.value;
    staffSelect.innerHTML = '<option value="">Select staff</option>' + allStaffSalaries.map(item =>
      '<option value="' + escapeHtml(item.staff.id) + '">' + escapeHtml(item.staff.name) + '</option>'
    ).join("");
    if (allStaffSalaries.some(item => normalizeKey(item.staff.id) === normalizeKey(previousStaffSelection))) staffSelect.value = previousStaffSelection;
    const agentSearch = document.getElementById("ledgerAgentSearch");
    if (agentSearch) {
      agentSearch.classList.toggle("hidden", type !== "agent");
      agentSearch.placeholder = type === "agent" ? "Search associate name..." : "Search staff name...";
    }
    const associatePicker = document.getElementById("ledgerAssociatePicker");
    const staffPicker = document.getElementById("ledgerStaffPicker");
    const associateModeBtn = document.getElementById("ledgerAssociateModeBtn");
    const staffModeBtn = document.getElementById("ledgerStaffModeBtn");
    if (associatePicker) associatePicker.classList.remove("hidden");
    if (staffPicker) staffPicker.classList.remove("hidden");
    if (associateModeBtn) {
      associateModeBtn.classList.toggle("btn-primary", type === "agent");
      associateModeBtn.classList.toggle("btn-outline", type !== "agent");
      associateModeBtn.setAttribute("aria-pressed", String(type === "agent"));
    }
    if (staffModeBtn) {
      staffModeBtn.classList.toggle("btn-primary", type === "staff");
      staffModeBtn.classList.toggle("btn-outline", type !== "staff");
      staffModeBtn.setAttribute("aria-pressed", String(type === "staff"));
    }

    if (type === "agent") {
      const key = agentSelect.value;
      const stats = key ? getAgentStatsMap()[key] : null;
      if (!stats) {
        summary.innerHTML = "";
        transactions.innerHTML = '<div class="empty-state">Select an associate to view the complete work and payment ledger.</div>';
        return;
      }
      const items = getAssociateLedgerItems(key);
      const totalPayment = items.reduce((sum, item) => sum + (Number(item.totalPayment) || 0), 0);
      const paid = items.reduce((sum, item) => sum + (Number(item.paid) || 0), 0);
      const waived = items.reduce((sum, item) => sum + (Number(item.waived) || 0), 0);
      const due = Math.max(0, totalPayment - paid - waived);
      summary.innerHTML = [
        renderAccountingCard("Associate", stats.name),
        renderAccountingCard("Total Payment", formatMoney(totalPayment)),
        renderAccountingCard("Paid", formatMoney(paid)),
        renderAccountingCard("Waived", formatMoney(waived)),
        renderAccountingCard("Due", formatMoney(due))
      ].join("");
      let balance = 0;
      const rows = items.map((item, index) => {
        balance += (Number(item.totalPayment) || 0) - (Number(item.paid) || 0) - (Number(item.waived) || 0);
        return '<tr><td>' + (index + 1) + '</td><td>' + escapeHtml(item.dateKey || "—") +
          '</td><td>' + escapeHtml(item.customerName || "—") + '</td><td>' + escapeHtml(item.bankBranch || "—") +
          '</td><td>' + escapeHtml(item.work || "—") + '</td><td>' + escapeHtml(item.status || "—") +
          '</td><td>' + (item.totalPayment ? formatMoney(item.totalPayment) : "—") +
          '</td><td>' + (item.paid ? formatMoney(item.paid) : "—") +
          '</td><td>' + (item.waived ? formatMoney(item.waived) : "—") +
          '</td><td>' + formatMoney(Math.max(0, balance)) + '</td></tr>';
      }).join("");
      transactions.innerHTML = items.length
        ? '<div class="table-responsive"><table><thead><tr><th>SL</th><th>Date</th><th>Customer Name</th><th>Bank / Branch</th><th>Work</th><th>Status</th><th>Total Payment</th><th>Paid</th><th>Waive</th><th>Due</th></tr></thead><tbody>' +
          rows + '</tbody><tfoot><tr><th colspan="6">TOTAL</th><th>' + formatMoney(totalPayment) +
          '</th><th>' + formatMoney(paid) + '</th><th>' + formatMoney(waived) + '</th><th>' + formatMoney(due) +
          '</th></tr></tfoot></table></div>'
        : '<div class="empty-state">No transactions recorded for this associate.</div>';
      return;
    }

    const salaries = allStaffSalaries;
    const staffId = staffSelect.value;
    const salary = salaries.find(item => normalizeKey(item.staff.id) === normalizeKey(staffId));
    if (!salary) {
      summary.innerHTML = "";
      transactions.innerHTML = '<div class="empty-state">Select a staff member to view the salary ledger.</div>';
      return;
    }
    const payments = readJSON(STORAGE_KEYS.SALARY_PAYMENTS, [])
      .filter(payment => normalizeKey(payment.staffId) === normalizeKey(staffId));
    const items = [
      ...salary.workDays.map(day => ({
        dateKey: day.dateKey || "—", customerName: "—",
        bankBranch: [day.bankName || salary.staff.bankName || salary.staff.bank || "", day.branchName || salary.staff.branchName || salary.staff.branch || ""].filter(Boolean).join(" / "),
        work: "WORKDAY", status: "EXE", earned: salary.dailyRate, paid: 0, sort: day.timestamp || day.dateKey || ""
      })),
      ...payments.map(payment => ({
        dateKey: payment.dateKey || "—", customerName: "—",
        bankBranch: [salary.staff.bankName || salary.staff.bank || "", salary.staff.branchName || salary.staff.branch || ""].filter(Boolean).join(" / "),
        work: "PAYMENT", status: "—", earned: 0, paid: Number(payment.amount) || 0, sort: payment.timestamp || payment.dateKey || ""
      }))
    ].sort((a, b) => String(a.sort).localeCompare(String(b.sort)));
    summary.innerHTML = [
      renderAccountingCard("Staff", salary.staff.name),
      renderAccountingCard("Earned", formatMoney(salary.earned)),
      renderAccountingCard("Paid", formatMoney(salary.paid)),
      renderAccountingCard("Due", formatMoney(salary.due)),
      renderAccountingCard("Advance", formatMoney(salary.advance))
    ].join("");
    let balance = 0;
    const rows = items.map((item, index) => {
      balance += (Number(item.earned) || 0) - (Number(item.paid) || 0);
      return '<tr><td>' + (index + 1) + '</td><td>' + escapeHtml(item.dateKey) +
        '</td><td>' + escapeHtml(item.customerName) + '</td><td>' + escapeHtml(item.bankBranch || "—") +
        '</td><td>' + escapeHtml(item.work) + '</td><td>' + escapeHtml(item.status) +
        '</td><td>' + (item.earned ? formatMoney(item.earned) : "—") +
        '</td><td>' + (item.paid ? formatMoney(item.paid) : "—") +
        '</td><td>—</td><td>' + formatMoney(balance) + '</td></tr>';
    }).join("");
    transactions.innerHTML = items.length
      ? '<div class="table-responsive"><table><thead><tr><th>SL</th><th>Date</th><th>Customer Name</th><th>Bank / Branch</th><th>Work</th><th>Status</th><th>Total Payment</th><th>Paid</th><th>Waive</th><th>Due</th></tr></thead><tbody>' +
        rows + '</tbody><tfoot><tr><th colspan="6">TOTAL</th><th>' + formatMoney(salary.earned) +
        '</th><th>' + formatMoney(salary.paid) + '</th><th>—</th><th>' + formatMoney(salary.due) +
        '</th></tr></tfoot></table></div>'
      : '<div class="empty-state">No salary transactions recorded for this staff member.</div>';
  }

  function renderAssociateLedger() {
    const key=activeAssociateLedgerKey;
    const stats=getAgentStatsMap()[key];
    if(!stats)return;
    const items=getAssociateLedgerItems(key);
    const totalPayment=items.reduce((s,x)=>s+(Number(x.totalPayment)||0),0);
    const paid=items.reduce((s,x)=>s+(Number(x.paid)||0),0);
    const waived=items.reduce((s,x)=>s+(Number(x.waived)||0),0);
    const due=Math.max(0,totalPayment-paid-waived);
    document.getElementById("associateLedgerTitle").textContent=stats.name;
    const branchMap=new Map();
    stats.entries.forEach(entry=>{
      const branch=[formatLedgerBankName(entry.bankName),entry.branchName||"—"].filter(Boolean).join(" / ");
      const row=branchMap.get(branch)||{count:0,rejected:0};
      if(String(entry.status||"").toLowerCase()==="rejected"||String(entry.status||"").toLowerCase()==="reject")row.rejected++;
      else row.count++;
      branchMap.set(branch,row);
    });
    document.getElementById("associateLedgerSummary").innerHTML="";
    document.getElementById("associateLedgerBranchSummary").innerHTML=branchMap.size
      ? `<h4>Bank / Branch Work Summary</h4>${[...branchMap.entries()].map(([branch,row])=>
        `<div class="associate-ledger-branch-row"><strong>${escapeHtml(branch)}</strong><div class="associate-ledger-branch-metrics"><em><small>WORK</small><b>${row.count}</b></em><em><small>REJECTED</small><b>${row.rejected}</b></em></div></div>`).join("")}`
      : '<div class="empty-state">No branch work recorded.</div>';
    let balance=0;
    const rows=items.map((item,index)=>{
      balance+=(Number(item.totalPayment)||0)-(Number(item.paid)||0)-(Number(item.waived)||0);
      return `<tr>
        <td>${index+1}</td><td>${escapeHtml(item.dateKey||"—")}</td>
        <td>${escapeHtml(item.customerName||"—")}</td><td>${escapeHtml(item.bankBranch||"—")}</td>
        <td>${escapeHtml(item.work||"—")}</td><td>${escapeHtml(item.status||"—")}</td>
        <td>${item.totalPayment?formatMoney(item.totalPayment):"—"}</td>
        <td>${item.paid?formatMoney(item.paid):"—"}</td>
        <td>${item.waived?formatMoney(item.waived):"—"}</td>
        <td>${formatMoney(Math.max(0,balance))}</td>
      </tr>`;
    }).join("");
    document.getElementById("associateLedgerTransactions").innerHTML=items.length
      ? `<div class="associate-ledger-table-wrap"><table class="associate-ledger-table">
        <thead><tr><th>SL</th><th>Date</th><th>Customer Name</th><th>Bank / Branch</th><th>Work</th><th>Status</th><th>Total Payment</th><th>Paid</th><th>Waive</th><th>Due</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><th colspan="6">TOTAL</th><th>${formatMoney(totalPayment)}</th><th>${formatMoney(paid)}</th><th>${formatMoney(waived)}</th><th>${formatMoney(due)}</th></tr></tfoot>
      </table></div>`
      : '<div class="empty-state">No transactions recorded.</div>';
  }

  async function generateUnifiedLedgerPdf(config) {
    if (!window.jspdf || !window.jspdf.jsPDF) throw new Error("PDF component did not load. Refresh the app and try again.");
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });
    const pageW=210,pageH=297,left=7,right=7,usableW=pageW-left-right;
    const navy=[23,55,95],gold=[212,175,55],black=[12,15,20],muted=[91,105,123],border=[190,204,219],pale=[235,242,249];
    const moneyNumber=value=>(Number(value)||0).toLocaleString("en-IN",{minimumFractionDigits:0,maximumFractionDigits:2});
    const safe=String(config.name||"Ledger").replace(/[^a-z0-9_-]+/gi,"_");
    let y=7,pageNo=1,balance=0,rowNo=0;
    const titles=["SL","DATE","CUSTOMER NAME","BANK - LOCATION","WORK","TOTAL PAYMENT","PAID","WAIVE","DUE"];
    const widths=[8,17,32,34,15,27,22,20,22];
    const scale=usableW/widths.reduce((a,b)=>a+b,0);
    config.columns=widths.map((w,i)=>({title:titles[i],w:w*scale}));
    let rupeeMark=null;
    const getRupeeMark=()=>{
      if(rupeeMark)return rupeeMark;
      const canvas=document.createElement("canvas");canvas.width=80;canvas.height=48;
      const ctx=canvas.getContext("2d");ctx.clearRect(0,0,80,48);
      ctx.fillStyle="#17375f";ctx.font="30px Arial, sans-serif";ctx.textBaseline="middle";ctx.fillText("₹",2,25);
      rupeeMark=canvas.toDataURL("image/png");return rupeeMark;
    };
    const drawWhatsAppMark=(x,yTop)=>{
      const canvas=document.createElement("canvas");canvas.width=96;canvas.height=96;
      const ctx=canvas.getContext("2d");ctx.fillStyle="#25D366";ctx.beginPath();ctx.arc(48,48,45,0,Math.PI*2);ctx.fill();
      ctx.strokeStyle="#fff";ctx.lineWidth=6;ctx.lineCap="round";ctx.lineJoin="round";
      ctx.beginPath();ctx.moveTo(27,70);ctx.lineTo(32,57);ctx.bezierCurveTo(20,38,35,19,52,20);ctx.bezierCurveTo(73,21,83,43,73,60);ctx.bezierCurveTo(65,74,46,78,34,69);ctx.closePath();ctx.stroke();
      ctx.beginPath();ctx.moveTo(40,35);ctx.bezierCurveTo(36,40,47,55,57,57);ctx.lineTo(63,51);ctx.lineTo(70,55);ctx.bezierCurveTo(69,65,58,69,47,63);ctx.bezierCurveTo(36,57,29,44,34,37);ctx.closePath();ctx.stroke();
      pdf.addImage(canvas.toDataURL("image/png"),"PNG",x,yTop,4.2,4.2);
    };
    const drawHeader=()=>{
      y=7;
      const logo=document.querySelector("#brandLogo")||document.querySelector(".associate-ledger-brand img");
      if(logo&&logo.complete&&logo.naturalWidth){try{const canvas=document.createElement("canvas");canvas.width=logo.naturalWidth;canvas.height=logo.naturalHeight;canvas.getContext("2d").drawImage(logo,0,0);pdf.addImage(canvas.toDataURL("image/png"),"PNG",pageW/2-7,y,14,14);}catch(_){}}
      pdf.setFont("helvetica","bold");pdf.setFontSize(14);pdf.setTextColor(...navy);pdf.text("A.S INFOTECH",pageW/2,y+18,{align:"center"});
      pdf.setFontSize(8);pdf.setTextColor(...muted);pdf.text("WORK LEDGER",pageW/2,y+23,{align:"center"});
      const contactX=pageW/2-13;drawWhatsAppMark(contactX,y+25);
      pdf.setFont("helvetica","bold");pdf.setFontSize(8);pdf.setTextColor(22,135,76);pdf.text("9144607467",contactX+5.5,y+28.2);
      pdf.setDrawColor(...navy);pdf.setLineWidth(.45);pdf.line(left,y+32,pageW-right,y+32);
      pdf.setFont("helvetica","bold");pdf.setFontSize(13);pdf.setTextColor(...navy);
      pdf.text(String(config.name||"—").slice(0,60),pageW/2,y+40,{align:"center"});
      y+=45;
      if(pageNo===1&&config.branchSummary&&config.branchSummary.length){
        const summary=config.branchSummary.slice(0,5),boxH=Math.max(10,4+summary.length*4);
        pdf.setDrawColor(...border);pdf.setFillColor(245,248,252);pdf.roundedRect(left,y,usableW,boxH,1,1,"FD");
        pdf.setFont("helvetica","bold");pdf.setFontSize(6.5);pdf.setTextColor(...navy);pdf.text("BANK - LOCATION WORK SUMMARY",left+2,y+3.5);
        summary.forEach((item,i)=>{pdf.setFont("helvetica","normal");pdf.setFontSize(6.2);pdf.setTextColor(...muted);pdf.text(String(item.label||"—").slice(0,75),left+2,y+7+i*4);pdf.setFont("helvetica","bold");pdf.setTextColor(...navy);pdf.text(String(item.count||0)+" WORKS",pageW-right-2,y+7+i*4,{align:"right"});});
        y+=boxH+2;
      }
      pdf.setFont("helvetica","bold");pdf.setFontSize(8);pdf.setTextColor(...navy);pdf.text("WORK & PAYMENT DETAILS",left,y+3);y+=5;
      drawTableHeader();
    };
    const drawTableHeader=()=>{
      let x=left;
      config.columns.forEach((col)=>{
        pdf.setFillColor(...black);pdf.setDrawColor(...gold);pdf.setLineWidth(.35);
        pdf.rect(x,y,col.w,8,"F");pdf.rect(x,y,col.w,8,"S");
        pdf.setFont("helvetica","bold");pdf.setFontSize(5.8);pdf.setTextColor(...gold);
        const lines=pdf.splitTextToSize(String(col.title).toUpperCase(),col.w-1.4).slice(0,2);
        const lineH=2.4, textY=y+(8-lines.length*lineH)/2+1.7;
        pdf.text(lines,x+col.w/2,textY,{align:"center"});x+=col.w;
      });
      y+=8;
    };
    const drawMoneyImage=(value,x,yTop,w,h,color="#17375f")=>{
      const canvas=document.createElement("canvas");canvas.width=420;canvas.height=54;
      const ctx=canvas.getContext("2d");ctx.clearRect(0,0,420,54);ctx.fillStyle=color;
      ctx.font="bold 27px Arial, sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";
      ctx.fillText("₹"+moneyNumber(value),210,27);
      pdf.addImage(canvas.toDataURL("image/png"),"PNG",x+1,yTop+1,w-2,h-2);
    };
    const drawRow=(cells,total=false,rowStatus="")=>{
      const wrapped=cells.map((v,i)=>pdf.splitTextToSize(String(v==null||v===""?"—":v),config.columns[i].w-1.8));
      const lineCount=Math.max(1,...wrapped.map(a=>a.length));
      const height=Math.max(6.4,Math.min(10,lineCount*2.35+2.6));
      if(y+height>pageH-13){pdf.addPage();pageNo++;drawHeader();}
      const rejected=["rejected","reject","rej"].includes(String(rowStatus||"").toLowerCase());
      const rowColor=total?navy:(rejected?[190,35,45]:[20,125,65]);
      const moneyColor=total?"#17375f":(rejected?"#be232d":"#147d41");
      let x=left;
      config.columns.forEach((col,i)=>{
        pdf.setDrawColor(...border);pdf.setFillColor(...(total?[245,235,205]:[255,255,255]));pdf.rect(x,y,col.w,height,"FD");
        if(i>=5&&i<=8&&cells[i]!==""&&cells[i]!==null&&cells[i]!==undefined){
          drawMoneyImage(cells[i],x,y,col.w,height,moneyColor);
        }else{
          const raw=String(cells[i]??"");
          pdf.setFont("helvetica","bold");
          pdf.setFontSize(total?6.5:(i===2||i===3?6.2:6.4));
          pdf.setTextColor(...(total?navy:rowColor));
          const lines=pdf.splitTextToSize(raw.toUpperCase(),col.w-1.4).slice(0,3);
          const lineH=2.5, textY=y+(height-lines.length*lineH)/2+1.8;
          if(raw)pdf.text(lines,x+col.w/2,textY,{align:"center"});
        }
        x+=col.w;
      });
      y+=height;
    };
    drawHeader();
    let previousBranchKey="";
    config.rows.forEach(item=>{
      rowNo++;
      const bank=String(item.bankName||"").trim(),branch=String(item.branchName||"").trim();
      const branchText=String(item.bankBranch||"").trim();
      const branchKey=(bank||branch)?(normalizeKey(bank)+"|"+normalizeKey(branch)):normalizeKey(branchText);
      const bankLabel=/union bank of india/i.test(bank)?"UBI":bank;
      const displayBranch=[bankLabel,branch].filter(Boolean).join(" - ")||branchText.replace(/\s+\/\s+/g," - ")||"—";
      if(branchKey)previousBranchKey=branchKey;
      const totalPayment=Number(item.totalPayment)||0,paid=Number(item.paid)||0,waived=Number(item.waived)||0;
      balance+=totalPayment-paid-waived;
      const workValue=Array.isArray(item.workDetails)?item.workDetails.map(v=>String(v).trim().toUpperCase()).filter(Boolean).join(", "):(item.work||item.workType||"—");
      const statusKey=String(item.status||"").toLowerCase();
      drawRow([String(rowNo),item.dateKey||"—",item.customerName||"—",displayBranch.replace(/\s+\/\s+/g," - "),workValue||"—",totalPayment?totalPayment:"",paid?paid:"",waived?waived:"",Math.max(0,balance)],false,statusKey);
    });
    drawRow(["","","","","TOTAL",config.totalPayment,config.paid,config.waived,config.due],true);
    const pages=pdf.getNumberOfPages();
    for(let p=1;p<=pages;p++){pdf.setPage(p);pdf.setFont("helvetica","normal");pdf.setFontSize(6.3);pdf.setTextColor(...muted);pdf.text("A.S INFOTECH  |  "+String(config.name||"")+"  |  9144607467",left,pageH-5);pdf.text("Page "+p+" of "+pages,pageW-right,pageH-5,{align:"right"});}
    pdf.save("AS_INFOTECH_"+safe+"_Work_Ledger.pdf");
    showToast("Work Ledger PDF downloaded successfully.","success");
  }

  async function printAssociateLedgerPdf() {
    const stats=getAgentStatsMap()[activeAssociateLedgerKey];
    if(!stats) throw new Error("Ledger details are unavailable.");
    const items=getAssociateLedgerItems(activeAssociateLedgerKey);
    const totalPayment=items.reduce((s,x)=>s+(Number(x.totalPayment)||0),0);
    const paid=items.reduce((s,x)=>s+(Number(x.paid)||0),0);
    const waived=items.reduce((s,x)=>s+(Number(x.waived)||0),0);
    const due=Math.max(0,totalPayment-paid-waived);
    const branches=new Map();
    stats.entries.forEach(e=>{
      const label=[/union bank of india/i.test(String(e.bankName||""))?"UBI":formatLedgerBankName(e.bankName),e.branchName||"—"].filter(Boolean).join(" - ");
      const row=branches.get(label)||{label,count:0};
      if(String(e.status||"").toLowerCase()!=="rejected"&&String(e.status||"").toLowerCase()!=="reject")row.count++;
      branches.set(label,row);
    });
    await generateUnifiedLedgerPdf({
      name:stats.name,rows:items,totalPayment,paid,waived,due,
      branchSummary:[...branches.values()]
    });
  }

  

  async function downloadAdminLedgerPdf() {
    const button=document.getElementById("printLedgerBtn");
    if(button&&button.dataset.exporting==="1")return;
    if(button){button.dataset.exporting="1";button.disabled=true;button.textContent="Preparing PDF…";}
    try{
      const type=document.getElementById("ledgerTypeSelect")?.value||"agent";
      if(type==="agent"){
        const key=document.getElementById("ledgerAgentSelect")?.value||"";
        if(!key)throw new Error("Please select a ledger name first.");
        if(!getAgentStatsMap()[key])throw new Error("Ledger details are unavailable.");
        activeAssociateLedgerKey=key;
        await printAssociateLedgerPdf();
        return;
      }
      const staffId=document.getElementById("ledgerStaffSelect")?.value||"";
      if(!staffId)throw new Error("Please select a staff member first.");
      const salary=getStaffSalaryStats().find(item=>normalizeKey(item.staff.id)===normalizeKey(staffId));
      if(!salary)throw new Error("Staff ledger details are unavailable.");
      const payments=readJSON(STORAGE_KEYS.SALARY_PAYMENTS,[]).filter(p=>normalizeKey(p.staffId)===normalizeKey(staffId));
      const rows=[
        ...salary.workDays.map(day=>({
          dateKey:day.dateKey||"—",customerName:"—",
          bankName:day.bankName||salary.staff.bankName||salary.staff.bank||"",branchName:day.branchName||salary.staff.branchName||salary.staff.branch||"",
          bankBranch:[day.bankName||salary.staff.bankName||salary.staff.bank||"",day.branchName||salary.staff.branchName||salary.staff.branch||""].filter(Boolean).join(" / "),
          work:"WORKDAY",status:"EXE",totalPayment:salary.dailyRate,paid:0,waived:0,sort:day.timestamp||day.dateKey||""
        })),
        ...payments.map(p=>({
          dateKey:p.dateKey||"—",customerName:"—",
          bankName:salary.staff.bankName||salary.staff.bank||"",branchName:salary.staff.branchName||salary.staff.branch||"",
          bankBranch:[salary.staff.bankName||salary.staff.bank||"",salary.staff.branchName||salary.staff.branch||""].filter(Boolean).join(" / "),
          work:"PAYMENT",status:"—",totalPayment:0,paid:Number(p.amount)||0,waived:0,sort:p.timestamp||p.dateKey||""
        }))
      ].sort((a,b)=>String(a.sort).localeCompare(String(b.sort)));
      const staffBank=salary.staff.bankName||salary.staff.bank||"";
      const branchLabel=[/union bank of india/i.test(staffBank)?"UBI":staffBank,salary.staff.branchName||salary.staff.branch||""].filter(Boolean).join(" - ")||"Staff";
      await generateUnifiedLedgerPdf({
        name:salary.staff.name,rows,totalPayment:salary.earned||0,paid:salary.paid||0,waived:0,due:Math.max(0,salary.due||0),
        branchSummary:[{label:branchLabel,count:salary.workDays.length}]
      });
    }catch(error){
      console.error("Ledger PDF export error:",error);
      showToast("PDF export failed: "+(error&&error.message?error.message:"Please try again."),"error");
    }finally{
      if(button){button.disabled=false;button.textContent="Download PDF";delete button.dataset.exporting;}
    }
  }

  function getReportData() {
    const records=accountingRecords();
    const mode=document.getElementById("reportGroupBy").value;
    const groups=new Map();
    const weekRange=function(key){const d=new Date(String(key||"")+"T12:00:00");if(Number.isNaN(d.getTime()))return "Unknown date";const m=new Date(d);m.setDate(m.getDate()-((m.getDay()+6)%7));const e=new Date(m);e.setDate(e.getDate()+6);return dateKeyForDate(m)+" - "+dateKeyForDate(e);};
    const groupKey=function(e){if(mode==="agent")return e.type==="agent"?(e.agentName||"Unknown associate"):"OTHER ENTRIES";if(mode==="bankBranch")return (e.bankName||"Unknown bank")+" - "+(e.branchName||"Unknown branch");if(mode==="monthly")return (e.dateKey||"").slice(0,7)||"Unknown date";if(mode==="weekly")return weekRange(e.dateKey);return e.dateKey||"Unknown date";};
    const ensure=function(key){if(!groups.has(key))groups.set(key,{label:key,entries:0,associateEntries:0,bankEntries:0,associateAmount:0,bankAmount:0,bglEntries:0,bglAmount:0,bglDeposit:0,expenseEntries:0,expenses:0});return groups.get(key);};
    records.entries.forEach(function(e){const g=ensure(groupKey(e));if(e.type==="agent"){g.entries++;g.associateEntries++;g.associateAmount+=getEntryAmount(e,records.statsMap);}else if(e.type==="bank"){g.entries++;g.bankEntries++;g.bankAmount+=getEntryAmount(e,records.statsMap);}else if(e.type==="bgl"){g.bglEntries++;g.bglAmount+=Number(e.bglAmount)||0;g.bglDeposit+=Number(e.bglDeposit)||0;}else if(e.type==="expense"){g.expenseEntries++;g.expenses+=Number(e.total)||0;}});
    const list=Array.from(groups.values()).map(function(g){g.totalAmount=g.associateAmount+g.bankAmount;g.bglDue=Math.max(0,g.bglAmount-g.bglDeposit);return g;}).sort(function(x,y){if(mode==="daily"||mode==="weekly"||mode==="monthly"){return String(y.label).localeCompare(String(x.label));}return x.label.localeCompare(y.label);});
    const totals={entries:0,associateEntries:0,bankEntries:0,associateAmount:0,bankAmount:0,totalAmount:0,bglAmount:0,bglDeposit:0,bglDue:0,expenses:0};
    list.forEach(function(g){Object.keys(totals).forEach(function(k){if(k!=="bglDue")totals[k]+=g[k]||0;});});
    totals.bglDue=Math.max(0,totals.bglAmount-totals.bglDeposit);
    return {entries:records.entries,groups:list,totals:totals,groupBy:mode,statsMap:records.statsMap};
  }

  function renderReportsTab() {
    const data=getReportData();if(!data)return;const t=data.totals;
    document.getElementById("reportSummaryCards").innerHTML=[
      renderAccountingCard("TOTAL ENTRY",t.entries,"Associate "+t.associateEntries+" · Bank "+t.bankEntries),
      renderAccountingCard("ASSOCIATE AMOUNT",formatMoney(t.associateAmount)),
      renderAccountingCard("BANK AMOUNT",formatMoney(t.bankAmount)),
      renderAccountingCard("TOTAL AMOUNT",formatMoney(t.totalAmount)),
      renderAccountingCard("BGL AMOUNT",formatMoney(t.bglAmount)),
      renderAccountingCard("BGL DEPOSIT",formatMoney(t.bglDeposit)),
      renderAccountingCard("BGL DUE",formatMoney(t.bglDue)),
      renderAccountingCard("TOTAL EXPENSES",formatMoney(t.expenses))
    ].join("");
    const container=document.getElementById("reportResults");
    container.innerHTML=data.groups.length?data.groups.map(function(g){return '<div class="entry-item"><div class="entry-top"><strong>'+escapeHtml(g.label)+'</strong></div><div class="agent-metrics report-group-metrics"><div class="metric-pill report-main-metric"><span>ASSOCIATE ENTRY · AMOUNT</span><strong>'+g.associateEntries+' · '+formatMoney(g.associateAmount)+'</strong></div><div class="metric-pill report-main-metric"><span>BANK ENTRY · AMOUNT</span><strong>'+g.bankEntries+' · '+formatMoney(g.bankAmount)+'</strong></div><div class="metric-pill report-main-metric"><span>TOTAL ENTRY &amp; AMOUNT</span><strong>'+g.entries+' · '+formatMoney(g.totalAmount)+'</strong></div><div class="metric-pill report-small-metric"><span>BGL DEPOSIT</span><strong>'+formatMoney(g.bglDeposit)+'</strong></div><div class="metric-pill report-small-metric"><span>TOTAL EXPENSES</span><strong>'+formatMoney(g.expenses)+'</strong></div></div></div>';}).join(""):'<div class="empty-state">No entries found.</div>';
  }

  function downloadCsv(filename, rows) {
    const csv = rows.map((row) => row.map((value) =>
      `"${String(value ?? "").replace(/"/g, '""')}"`
    ).join(",")).join("\r\n");
    const blob = new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast("Excel-compatible CSV downloaded.");
  }

  function exportReportCsv() {
    const data = getReportData();
    if (!data) return;
    const rows = [
      ["Group", "Entries", "Work amount (INR)", "Payments recorded (INR)", "Period net (INR)", "Staff work days", "Staff salary earned (INR)", "Staff salary paid (INR)"],
      ...data.groups.map((group) => [group.label, group.entries, group.amount, group.paid, group.amount - group.paid, group.workDays, group.salaryEarned, group.salaryPaid]),
      ["TOTAL", data.entries.length, data.amount, data.paid, data.amount - data.paid, data.attendance.length, data.salaryEarned, data.salaryPaid]
    ];
    downloadCsv(`AS_Accounting_Report_${data.start || "all"}_${data.end || "all"}.csv`, rows);
  }

  function exportJsonBackup() {
    const keys = Object.values(STORAGE_KEYS);
    const data = Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)]));
    const blob = new Blob([JSON.stringify({ format: "as-aadhaar-desk-backup", version: 1, createdAt: new Date().toISOString(), data }, null, 2)], {
      type: "application/json"
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `AS_Aadhaar_Desk_Backup_${todayDateKey()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast("JSON backup downloaded.");
  }

  function validateBackupData(backup) {
    if (!backup || backup.format !== "as-aadhaar-desk-backup" || !backup.data || typeof backup.data !== "object") {
      throw new Error("This is not a supported AS Aadhaar Desk backup.");
    }
    const arrayKeys = [
      STORAGE_KEYS.STAFF, STORAGE_KEYS.ENTRIES, STORAGE_KEYS.PAYMENTS,
      STORAGE_KEYS.SALARY_PAYMENTS, STORAGE_KEYS.ATTENDANCE
    ];
    arrayKeys.forEach((key) => {
      if (typeof backup.data[key] !== "string") throw new Error(`Backup data for ${key} is missing.`);
      const parsed = JSON.parse(backup.data[key]);
      if (!Array.isArray(parsed)) throw new Error(`Backup data for ${key} is invalid.`);
    });
    if (backup.data[STORAGE_KEYS.SYNCED_ENTRY_IDS] !== undefined) {
      const syncedIds = JSON.parse(backup.data[STORAGE_KEYS.SYNCED_ENTRY_IDS]);
      if (!Array.isArray(syncedIds)) throw new Error("Backup synced entry identifiers are invalid.");
    }
    [STORAGE_KEYS.AGENTS, STORAGE_KEYS.CURRENT_STAFF].forEach((key) => {
      if (backup.data[key] === null && key === STORAGE_KEYS.CURRENT_STAFF) return;
      if (typeof backup.data[key] !== "string") throw new Error(`Backup data for ${key} is missing.`);
      const parsed = JSON.parse(backup.data[key]);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Backup data for ${key} is invalid.`);
      }
    });
    return backup.data;
  }

  function restoreJsonBackup(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => showToast("Could not read the backup file.", "error");
    reader.onload = () => {
      let data;
      try {
        data = validateBackupData(JSON.parse(String(reader.result || "")));
        if (!Object.prototype.hasOwnProperty.call(data, STORAGE_KEYS.SYNCED_ENTRY_IDS)) {
          data[STORAGE_KEYS.SYNCED_ENTRY_IDS] = JSON.stringify([]);
        }
      } catch (error) {
        showToast(error.message || "The backup file is invalid.", "error");
        return;
      }
      openConfirm("Restore this backup? Current local data will be replaced.", () => {
        const previous = new Map();
        try {
          Object.values(STORAGE_KEYS).forEach((key) => {
            previous.set(key, localStorage.getItem(key));
            if (Object.prototype.hasOwnProperty.call(data, key)) {
              if (data[key] === null) localStorage.removeItem(key);
              else localStorage.setItem(key, data[key]);
            }
          });
        } catch (error) {
          previous.forEach((value, key) => {
            if (value === null) localStorage.removeItem(key);
            else localStorage.setItem(key, value);
          });
          showToast(`Could not restore backup: ${error.message || String(error)}`, "error");
          return;
        }
        initDefaults();
        updateAuthUI();
        refreshAllViews();
        showToast("Backup restored successfully.");
      });
    };
    reader.readAsText(file);
  }

  function exportLedgerCsv() {
    if (document.getElementById("ledgerTypeSelect").value === "staff") {
      const staffId = document.getElementById("ledgerStaffSelect").value;
      const salary = getStaffSalaryStats().find((item) => normalizeKey(item.staff.id) === normalizeKey(staffId));
      if (!salary) {
        showToast("Select a staff member before exporting the ledger.", "error");
        return;
      }
      const rows = [["Date", "Transaction", "Details", "Earned (INR)", "Paid (INR)", "Running balance (INR)"]];
      const items = [
        ...salary.workDays.map((day) => ({ date: day.dateKey || "", timestamp: day.timestamp, label: "Work day", details: "Daily salary earned", earned: salary.dailyRate, paid: 0 })),
        ...readJSON(STORAGE_KEYS.SALARY_PAYMENTS, [])
          .filter((payment) => normalizeKey(payment.staffId) === normalizeKey(staffId))
          .map((payment) => ({ date: payment.dateKey || "", timestamp: payment.timestamp, label: "Salary payment / advance", details: [payment.paymentMode, payment.note].filter(Boolean).join(" · "), earned: 0, paid: Number(payment.amount) || 0 }))
      ].sort((a, b) => new Date(a.timestamp || a.date) - new Date(b.timestamp || b.date));
      let balance = 0;
      items.forEach((item) => {
        balance += item.earned - item.paid;
        rows.push([item.date, item.label, item.details, item.earned, item.paid, balance]);
      });
      downloadCsv(`AS_Staff_Ledger_${salary.staff.id.replace(/[^a-z0-9_-]+/gi, "_")}_${todayDateKey()}.csv`, rows);
      return;
    }
    const key = document.getElementById("ledgerAgentSelect").value;
    const stats = getAgentStatsMap()[key];
    if (!stats) {
      showToast("Select an associate before exporting the ledger.", "error");
      return;
    }
    const rows = [["Date", "Transaction", "Details", "Debit (INR)", "Credit (INR)", "Running balance (INR)"]];
    const items = [
      ...stats.entries.map((entry) => ({
        date: entry.dateKey || "",
        timestamp: entry.timestamp,
        label: entry.status === "Rejected" ? "Rejected work" : "Work entry",
        details: `${entry.customerName || ""} ${(entry.workDetails || []).join(" ")}`.trim(),
        debit: getEntryAmount(entry),
        credit: 0
      })),
      ...readJSON(STORAGE_KEYS.PAYMENTS, [])
        .filter((payment) => (payment.agentKey || normalizeKey(payment.agentName)) === key)
        .map((payment) => ({
          date: payment.dateKey || "",
          timestamp: payment.timestamp,
          label: "Payment",
          details: payment.note || "",
          debit: 0,
          credit: Number(payment.amount) || 0
        }))
    ].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    let balance = 0;
    items.forEach((item) => {
      balance += item.debit - item.credit;
      rows.push([item.date, item.label, item.details, item.debit, item.credit, balance]);
    });
    downloadCsv(`AS_Ledger_${stats.name.replace(/[^a-z0-9_-]+/gi, "_")}_${todayDateKey()}.csv`, rows);
  }

  function printAccountingView(view) {
    document.body.dataset.printView = view;
    window.print();
    window.setTimeout(() => delete document.body.dataset.printView, 1000);
  }

  let paymentSubmitLocked = false;
  let lastPaymentSubmitSignature = "";
  let lastPaymentSubmitAt = 0;

  function isAdminPaymentManager() {
    const current = getCurrentStaff();
    return Boolean(current && current.role === "ADMIN" && sessionStorage.getItem(CLOUD_SESSION_KEY));
  }

  function editPaymentRecord(paymentId) {
    if (!isAdminPaymentManager()) { showToast("Only Admin can edit payment records.", "error"); return; }
    const payments = readJSON(STORAGE_KEYS.PAYMENTS, []);
    const payment = payments.find((item) => String(item.id) === String(paymentId));
    if (!payment || payment.type === "waiver") { showToast("Payment record not found or cannot be edited.", "error"); return; }

    const amountInput = window.prompt("Correct payment amount (₹). Enter 0 if no payment was made:", String(payment.amount ?? 0));
    if (amountInput === null) return;
    const amount = Number(amountInput);
    if (String(amountInput).trim() === "" || !Number.isFinite(amount) || amount < 0) {
      showToast("Enter a valid payment amount (0 or more).", "error"); return;
    }

    const current = getCurrentStaff();
    const updated = payments.map((item) => String(item.id) === String(paymentId)
      ? { ...item, amount, adminEditedAt: new Date().toISOString(), adminEditedBy: current.name }
      : item);
    writeJSON(STORAGE_KEYS.PAYMENTS, updated);
    refreshAllViews();
    showToast("Payment amount corrected by Admin.");
  }

  function handlePaymentSubmit(e) {
    e.preventDefault();
    if (paymentSubmitLocked) return;
    const staff = getCurrentStaff();
    if (!staff) return;

    const agentKey = document.getElementById("payAgentSelect").value;
    const amountRaw = document.getElementById("payAmount").value;
    const amount = Number(amountRaw);
    const note = "";

    if (!agentKey) {
      showToast("Please select an Associate.", "error");
      return;
    }
    if (amountRaw === "" || !Number.isFinite(amount) || amount < 0) {
      showToast("Enter a payment amount of 0 or more.", "error");
      return;
    }

    const signature = agentKey + "|" + amount.toFixed(2);
    const now = Date.now();
    if (signature === lastPaymentSubmitSignature && now - lastPaymentSubmitAt < 2500) {
      showToast("This payment was just saved. Duplicate save blocked.", "error");
      return;
    }
    paymentSubmitLocked = true;
    lastPaymentSubmitSignature = signature;
    lastPaymentSubmitAt = now;
    const submitButton = document.getElementById("submitPaymentBtn");
    if (submitButton) { submitButton.disabled = true; submitButton.textContent = "Saving…"; }

    const agents = readJSON(STORAGE_KEYS.AGENTS, {});
    const agentName = agents[agentKey] ? agents[agentKey].name : agentKey;
    const payments = readJSON(STORAGE_KEYS.PAYMENTS, []);
    payments.unshift({
      id: uid(),
      agentKey,
      agentName,
      amount,
      note,
      timestamp: new Date().toISOString(),
      dateKey: todayDateKey(),
      staffId: staff.id,
      staffMobileNumber: staff.mobileNumber || staff.id || "",
      staffName: staff.name,
      bankName: staff.bankName || staff.bank || "",
      branchName: staff.branchName || staff.branchName || staff.branch || ""
    });
    writeJSON(STORAGE_KEYS.PAYMENTS, payments);

    document.getElementById("payAmount").value = "";
    refreshAllViews();
    showToast("Payment recorded!");
    window.setTimeout(() => {
      paymentSubmitLocked = false;
      if (submitButton) { submitButton.disabled = false; submitButton.textContent = "Save Payment"; }
    }, 2500);
  }

  function handleAgentDueWaiver(agentKey) {
    if (!isAdminPaymentManager()) {
      showToast("Only the signed-in ADMIN can waive an associate due.", "error"); return;
    }
    const stats = getAgentStatsMap()[agentKey];
    const due = stats ? Math.max(0, Number(stats.dueAmount) || 0) : 0;
    if (!stats || due <= 0) { showToast("There is no outstanding due to waive.", "error"); return; }

    const amountInput = document.getElementById("adminWaiveAmount");
    const amountRaw = amountInput ? amountInput.value : "";
    const waiveAmount = Number(amountRaw);
    if (String(amountRaw).trim() === "" || !Number.isFinite(waiveAmount) || waiveAmount <= 0) {
      showToast("Enter a valid waiver amount greater than ₹0.", "error"); if (amountInput) amountInput.focus(); return;
    }
    if (waiveAmount > due) {
      showToast("Waiver cannot be greater than the outstanding due of " + formatMoney(due) + ".", "error"); if (amountInput) amountInput.focus(); return;
    }

    openConfirm("CONFIRM DUE WAIVER\nAssociate: " + stats.name + "\nWaive amount: " + formatMoney(waiveAmount) + "\nCurrent due: " + formatMoney(due) + "\nRemaining due: " + formatMoney(Math.max(0, due - waiveAmount)) + "\n\nAre you sure you want to continue? This will be permanently recorded in the ledger.", () => {
      const current = getCurrentStaff();
      if (!isAdminPaymentManager()) { showToast("Admin authorization is required.", "error"); return; }
      const latestStats = getAgentStatsMap()[agentKey];
      const latestDue = latestStats ? Math.max(0, Number(latestStats.dueAmount) || 0) : 0;
      if (latestDue <= 0) { showToast("The due has already been cleared.", "error"); return; }
      if (waiveAmount > latestDue) { showToast("The outstanding due changed. Please try again.", "error"); return; }
      const agents = readJSON(STORAGE_KEYS.AGENTS, {});
      const agentName = agents[agentKey] ? agents[agentKey].name : latestStats.name;
      const payments = readJSON(STORAGE_KEYS.PAYMENTS, []);
      payments.unshift({ id: uid(), type: "waiver", agentKey, agentName, amount: 0, waivedAmount: waiveAmount, note: "Due waived by Admin", timestamp: new Date().toISOString(), dateKey: todayDateKey(), staffId: current.id, staffName: current.name, bankName: current.bankName || current.bank || "", branchName: current.branchName || current.branch || "" });
      writeJSON(STORAGE_KEYS.PAYMENTS, payments);
      if (amountInput) amountInput.value = "";
      refreshAllViews();
      showToast("Admin waived " + formatMoney(waiveAmount) + " for " + agentName + ".");
    });
  }

  // ---------- Admin Panel Logic ----------
  let staffPhotoProcessing = false;
  let staffPhotoSelectionToken = 0;

  function resetStaffForm() {
    staffPhotoSelectionToken += 1;
    staffPhotoProcessing = false;
    document.getElementById("adminStaffForm").reset();
    document.getElementById("editStaffOriginalId").value = "";
    document.getElementById("staffPhotoData").value = "";
    document.getElementById("staffPhotoPreview").src = "";
    document.getElementById("staffPhotoPreview").classList.add("hidden");
    document.getElementById("staffPhotoHint").textContent = "A compressed photo is saved with the staff profile.";
    document.getElementById("staffBranchFields").classList.remove("hidden");
    document.getElementById("staffPinFields").classList.remove("hidden");
    document.getElementById("staffAppPin").required=true;
    document.getElementById("staffAppPin").placeholder="Enter 4-digit PIN";
    document.getElementById("staffFormHeading").textContent = "Add New Staff";
    document.getElementById("saveStaffBtn").textContent = "Add Staff";
    document.getElementById("cancelEditStaffBtn").classList.add("hidden");
    document.getElementById("staffStatusSelect").value = "Active";
    document.getElementById("staffRoleSelect").value = "STAFF";
    document.getElementById("staffSalaryRateInput").required = true;
    document.getElementById("adminStaffError").classList.add("hidden");
  }

  function compressStaffPhoto(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith("image/")) {
        reject(new Error("Choose a valid image file for the staff photo."));
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        reject(new Error("Staff photos must be 10 MB or smaller."));
        return;
      }
      const objectUrl = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(objectUrl);
        const maxDimension = 360;
        const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext("2d");
        if (!context) {
          reject(new Error("Could not prepare the staff photo."));
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        try {
          resolve(canvas.toDataURL("image/jpeg", 0.72));
        } catch (error) {
          reject(new Error(`Could not compress the staff photo: ${error.message || String(error)}`));
        }
      };
      image.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error("Could not read the selected staff photo."));
      };
      image.src = objectUrl;
    });
  }

  async function handleStaffPhotoChange(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const token = ++staffPhotoSelectionToken;
    staffPhotoProcessing = true;
    const hint = document.getElementById("staffPhotoHint");
    const preview = document.getElementById("staffPhotoPreview");
    hint.textContent = "Compressing photo…";
    try {
      const dataUrl = await compressStaffPhoto(file);
      if (token !== staffPhotoSelectionToken) return;
      document.getElementById("staffPhotoData").value = dataUrl;
      preview.src = dataUrl;
      preview.classList.remove("hidden");
      hint.textContent = "Photo ready.";
    } catch (error) {
      if (token !== staffPhotoSelectionToken) return;
      event.target.value = "";
      hint.textContent = "A compressed photo is saved with the staff profile.";
      showToast(error.message || String(error), "error");
    } finally {
      if (token === staffPhotoSelectionToken) staffPhotoProcessing = false;
    }
  }

  function renderSalaryTab() {
    const currentStaff = getCurrentStaff();
    const attendanceDate = document.getElementById("attendanceDate");
    attendanceDate.max = todayDateKey();
    if (!attendanceDate.value) attendanceDate.value = todayDateKey();
    document.getElementById("salaryAttendanceStaff").textContent = currentStaff
      ? `Attendance will be logged for ${currentStaff.name} (${currentStaff.mobileNumber}).`
      : "Log in to record attendance.";
    const attendanceForm = document.getElementById("attendanceForm");
    attendanceForm.querySelector("button[type='submit']").disabled = !currentStaff;
    const salaries = getStaffSalaryStats();
    const totalDays = salaries.reduce((sum, item) => sum + item.workDays.length, 0);
    const totalEarned = salaries.reduce((sum, item) => sum + item.earned, 0);
    const totalPaid = salaries.reduce((sum, item) => sum + item.paid, 0);
    const totalDue = salaries.reduce((sum, item) => sum + Math.max(0, item.due), 0);
    document.getElementById("salaryDailySummary").innerHTML = [
      renderAccountingCard("Staff members", salaries.length),
      renderAccountingCard("Worked days", totalDays),
      renderAccountingCard("Salary earned", formatMoney(totalEarned)),
      renderAccountingCard("Paid / advances", formatMoney(totalPaid)),
      renderAccountingCard("Salary due", formatMoney(totalDue))
    ].join("");
    document.getElementById("salaryStaffList").innerHTML = salaries.length ? salaries.map((item) => `
      <article class="admin-item salary-overview-item">
        <div class="entry-top"><strong>${escapeHtml(item.staff.name)} (${escapeHtml(item.staff.mobileNumber || item.staff.id)})</strong><span>${escapeHtml(item.staff.bankName || item.staff.bank || "")} · ${escapeHtml(item.staff.branchName || item.staff.branch || "")}</span></div>
        <div class="salary-overview-grid">
          <div><span>Daily Rate</span><strong>${formatMoney(item.dailyRate)}/day</strong></div>
          <div><span>Worked Days</span><strong>${item.workDays.length}</strong></div>
          <div><span>Earned Salary</span><strong>${formatMoney(item.earned)}</strong></div>
          <div><span>Paid / Advances</span><strong>${formatMoney(item.paid)}</strong></div>
          <div><span>Salary Due</span><strong>${formatMoney(item.due)}</strong></div>
        </div>
      </article>
    `).join("") : `<div class="empty-state">No staff members added yet.</div>`;
    document.getElementById("dailySalaryCapture").innerHTML = `<header class="salary-slip-header">
      <div><span class="eyebrow">AS INFOTECH · AADHAAR DESK</span><h3>DAILY STAFF SALARY REPORT</h3></div>
      <strong>${escapeHtml(todayDateKey())}</strong>
    </header>
    <div class="salary-slip-totals">${salaries.map((item) => `
      <div><span>${escapeHtml(item.staff.name)} · ${item.workDays.length} days × ${formatMoney(item.dailyRate)}</span>
      <strong>Earned ${formatMoney(item.earned)} · Paid ${formatMoney(item.paid)} · Due ${formatMoney(item.due)}</strong></div>
    `).join("") || `<p class="salary-slip-empty">No staff salary data is available.</p>`}</div>
    <footer>Generated ${escapeHtml(new Date().toLocaleString("en-IN"))}</footer>`;
  }

  function handleAttendanceSubmit(event) {
    event.preventDefault();
    const staff = getCurrentStaff();
    const dateKey = document.getElementById("attendanceDate").value;
    if (!staff || !dateKey || dateKey > todayDateKey()) {
      showToast("Log in and select a valid work date (not in the future).", "error");
      return;
    }
    const attendance = readJSON(STORAGE_KEYS.ATTENDANCE, []);
    if (attendance.some((day) => normalizeKey(day.staffId) === normalizeKey(staff.id) && day.dateKey === dateKey && day.worked !== false)) {
      showToast("A work day is already recorded for this date.", "error");
      return;
    }
    attendance.unshift({
      id: uid(),
      staffId: staff.id,
      staffName: staff.name,
      bankName: staff.bankName || staff.bank || "",
      branchName: staff.branchName || staff.branch,
      dateKey,
      worked: true,
      timestamp: new Date().toISOString()
    });
    try {
      writeJSON(STORAGE_KEYS.ATTENDANCE, attendance);
    } catch (error) {
      showToast(`Could not save attendance: ${error && error.message ? error.message : String(error)}`, "error");
      return;
    }
    refreshAllViews();
    showToast(`Work day recorded for ${staff.name}.`);
  }

  function updateSalaryCalculatedAmount() {
    const staffId = document.getElementById("salaryStaffSelect").value;
    const staff = readJSON(STORAGE_KEYS.STAFF, []).find((member) => normalizeKey(member.id) === normalizeKey(staffId));
    const rate = staff ? Number(staff.salaryDailyRate ?? ((Number(staff.salaryMonthly) || 0) / 30)) || 0 : 0;
    const days = Number(document.getElementById("salaryWorkedDays").value) || 0;
    const earnedNow = Math.max(0, days) * rate;
    const paidNow = Number(document.getElementById("salaryPaidAmount").value) || 0;
    const existing = getStaffSalaryStats().find((item) => normalizeKey(item.staff.id) === normalizeKey(staffId));
    const balance = (existing ? existing.due - existing.advance : 0) + earnedNow - paidNow;
    document.getElementById("salaryCalculatedAmount").textContent = "Earned salary: " + formatMoney(earnedNow);
    document.getElementById("salaryBalancePreview").textContent = balance >= 0
      ? "Remaining due after payment: " + formatMoney(balance)
      : "Advance carried forward: " + formatMoney(Math.abs(balance));
  }

  function renderInvestmentTab() {
    const records = readJSON(STORAGE_KEYS.INVESTMENTS, []).slice().sort((a,b) => String(b.dateKey||"").localeCompare(String(a.dateKey||"")) || String(b.timestamp||"").localeCompare(String(a.timestamp||"")));
    const monthKey = todayDateKey().slice(0,7);
    const total = records.reduce((sum,item)=>sum+(Number(item.amount)||0),0);
    const monthTotal = records.filter(item=>String(item.dateKey||"").slice(0,7)===monthKey).reduce((sum,item)=>sum+(Number(item.amount)||0),0);
    document.getElementById("investmentTotal").textContent = formatMoney(total);
    document.getElementById("investmentMonthTotal").textContent = formatMoney(monthTotal);
    document.getElementById("investmentCount").textContent = String(records.length);
    const host = document.getElementById("investmentHistoryList");
    host.innerHTML = records.length ? records.map(item=>`<article class="investment-history-item"><div class="investment-history-main"><strong>${escapeHtml(item.category)}</strong><span>${escapeHtml(item.dateKey)} · ${escapeHtml(item.paymentMode||"Other")}</span>${item.note?`<small>${escapeHtml(item.note)}</small>`:""}</div><strong class="investment-amount">${formatMoney(item.amount)}</strong><button type="button" class="btn btn-danger btn-xs" data-delete-investment="${escapeHtml(item.id)}">Delete</button></article>`).join("") : '<div class="empty-state">No investment records yet. Add your first investment above.</div>';
  }

  function handleInvestmentSubmit(event) {
    event.preventDefault();
    if (!adminUnlocked) { showToast("Unlock Admin before recording an investment.", "error"); return; }
    const dateKey=document.getElementById("investmentDate").value, category=document.getElementById("investmentCategory").value, amount=Number(document.getElementById("investmentAmount").value), paymentMode=document.getElementById("investmentMode").value, note=document.getElementById("investmentNote").value.trim();
    if(!dateKey||!category||!Number.isFinite(amount)||amount<=0||!paymentMode){showToast("Enter a valid date, category, amount and payment mode.","error");return;}
    const records=readJSON(STORAGE_KEYS.INVESTMENTS,[]);
    records.unshift({id:uid(),dateKey,category,amount,paymentMode,note,timestamp:new Date().toISOString(),recordedBy:(getCurrentStaff()||{}).name||"Admin"});
    try{writeJSON(STORAGE_KEYS.INVESTMENTS,records);}catch(error){showToast("Could not save investment: "+(error.message||String(error)),"error");return;}
    document.getElementById("investmentForm").reset();document.getElementById("investmentDate").value=todayDateKey();renderInvestmentTab();showToast("Investment saved successfully.");
  }

  function deleteInvestmentRecord(id) {
    const records=readJSON(STORAGE_KEYS.INVESTMENTS,[]), item=records.find(record=>record.id===id);
    if(!item){showToast("Investment record not found.","error");return;}
    openConfirm("Delete this investment record of "+formatMoney(item.amount)+"?",()=>{
      writeJSON(STORAGE_KEYS.INVESTMENTS,records.filter(record=>record.id!==id));renderInvestmentTab();showToast("Investment record deleted.");
    });
  }

  function renderStaffSalaryTab() {
    const staffList = readJSON(STORAGE_KEYS.STAFF, []);
    const staffSelect = document.getElementById("salaryStaffSelect");
    const selectedId = staffSelect.value;
    staffSelect.innerHTML = `<option value="">Select Staff</option>` +
      staffList.map((staff) => `<option value="${escapeHtml(staff.id)}">${escapeHtml(staff.name)} (${escapeHtml(staff.mobileNumber || staff.id)})</option>`).join("");
    if (staffList.some((staff) => normalizeKey(staff.id) === normalizeKey(selectedId))) staffSelect.value = selectedId;
    else if (staffList.length) staffSelect.value = staffList[0].id;

    const selectedStaff = staffList.find((staff) => normalizeKey(staff.id) === normalizeKey(staffSelect.value));
    const paymentDate = document.getElementById("salaryPaymentDate");
    if (!paymentDate.value) paymentDate.value = todayDateKey();
    updateSalaryCalculatedAmount();

    const salaries = getStaffSalaryStats(staffList);
    document.getElementById("salaryStaffSummaryList").innerHTML = salaries.length ? salaries.map((item) => `
      <div class="admin-item salary-overview-item">
        <div class="entry-top"><strong>${escapeHtml(item.staff.name)} (${escapeHtml(item.staff.mobileNumber || item.staff.id)})</strong>
          <button type="button" class="btn btn-outline btn-xs" data-salary-staff="${escapeHtml(item.staff.id)}">Manage</button>
        </div>
        <div class="salary-overview-grid">
          <div><span>Daily Rate</span><strong>${formatMoney(item.dailyRate)}/day</strong></div>
          <div><span>Worked Days</span><strong>${item.workDays.length}</strong></div>
          <div><span>Salary Earned</span><strong>${formatMoney(item.earned)}</strong></div>
          <div><span>Paid / Advances</span><strong>${formatMoney(item.paid)}</strong></div>
          <div><span>Salary Due</span><strong>${formatMoney(item.due)}</strong></div>
          <div><span>Advance Balance</span><strong>${formatMoney(item.advance)}</strong></div>
        </div>
      </div>
    `).join("") : `<div class="empty-state">No staff members added yet.</div>`;
    [
      document.querySelector("#salaryPaymentForm button[type='submit']"),
      document.getElementById("downloadSalaryJpgBtn"),
      document.getElementById("downloadSalaryPdfBtn")
    ].forEach((button) => { button.disabled = !selectedStaff; });

    const capture = document.getElementById("salarySlipCapture");
    if (!selectedStaff) {
      capture.innerHTML = `<div class="empty-state">Create a staff account to manage salary details.</div>`;
      return;
    }
    const salary = salaries.find((item) => normalizeKey(item.staff.id) === normalizeKey(selectedStaff.id));
    const payments = readJSON(STORAGE_KEYS.SALARY_PAYMENTS, [])
      .filter((payment) => normalizeKey(payment.staffId) === normalizeKey(selectedStaff.id))
      .sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
    const days = salary.workDays.slice().sort((a, b) => String(b.dateKey).localeCompare(String(a.dateKey)));
    capture.innerHTML = `
      <header class="salary-slip-header"><div><span class="eyebrow">AS INFOTECH · AADHAAR DESK</span><h3>DAILY STAFF SALARY STATEMENT</h3></div><strong>All work days</strong></header>
      <div class="salary-slip-staff"><strong>${escapeHtml(selectedStaff.name)}</strong><span>Mobile Number: ${escapeHtml(selectedStaff.mobileNumber || selectedStaff.id)}</span><span>${escapeHtml(selectedStaff.bankName || selectedStaff.bank)} · ${escapeHtml(selectedStaff.branchName || selectedStaff.branch)}</span></div>
      <div class="salary-slip-totals">
        <div><span>Daily Rate</span><strong>${formatMoney(salary.dailyRate)}/day</strong></div>
        <div><span>Worked Days × Rate</span><strong>${salary.workDays.length} × ${formatMoney(salary.dailyRate)} = ${formatMoney(salary.earned)}</strong></div>
        <div><span>Paid / Advances</span><strong>${formatMoney(salary.paid)}</strong></div>
        <div><span>Salary Due</span><strong>${formatMoney(salary.due)}</strong></div>
         <div><span>Advance Balance</span><strong>${formatMoney(salary.advance)}</strong></div>
      </div>
      <h4>Attendance &amp; Payments</h4>
      <div class="salary-slip-ledger">
        ${days.map((day) => `<div class="salary-slip-ledger-row"><strong>${escapeHtml(day.dateKey)}</strong><span>Work day recorded</span><strong>${formatMoney(salary.dailyRate)}</strong></div>`).join("")}
        ${payments.map((payment) => `<div class="salary-slip-ledger-row"><strong>${escapeHtml(payment.dateKey || "-")}</strong><span>Paid · ${escapeHtml(payment.paymentMode || "Other")}${payment.note ? ` · ${escapeHtml(payment.note)}` : ""}</span><strong>−${formatMoney(payment.amount)}</strong></div>`).join("")}
      </div>
      <footer>Generated ${escapeHtml(new Date().toLocaleString("en-IN"))}</footer>
    `;
  }

  function handleStaffSalaryPaymentSubmit(event) {
    event.preventDefault();
    if (!adminUnlocked) {
      showToast("Unlock Admin before recording salary payments.", "error");
      return;
    }
    const staffId = document.getElementById("salaryStaffSelect").value;
    const daysRaw = document.getElementById("salaryWorkedDays").value;
    const workedDays = Number(daysRaw);
    const staffForRate = readJSON(STORAGE_KEYS.STAFF, []).find((member) => normalizeKey(member.id) === normalizeKey(staffId));
    const dailyRate = staffForRate ? Number(staffForRate.salaryDailyRate ?? ((Number(staffForRate.salaryMonthly) || 0) / 30)) || 0 : 0;
    const paidRaw = document.getElementById("salaryPaidAmount").value;
    const amount = Number(paidRaw);
    const earnedAmount = workedDays * dailyRate;
    const dateKey = document.getElementById("salaryPaymentDate").value;
    const paymentMode = document.getElementById("salaryPaymentMode").value;
    const note = document.getElementById("salaryPaymentNote").value.trim();
    if (!staffId || daysRaw === "" || !Number.isInteger(workedDays) || workedDays <= 0 || dailyRate <= 0 || paidRaw === "" || !Number.isFinite(amount) || amount < 0 || !Number.isFinite(earnedAmount) || earnedAmount <= 0 || !dateKey || !paymentMode) {
      showToast("Select staff, enter valid working days and amount paid (0 or more), date, and payment mode.", "error");
      return;
    }
    const staff = readJSON(STORAGE_KEYS.STAFF, []).find((member) => normalizeKey(member.id) === normalizeKey(staffId));
    if (!staff) {
      showToast("That staff account no longer exists.", "error");
      renderStaffSalaryTab();
      return;
    }
    const payments = readJSON(STORAGE_KEYS.SALARY_PAYMENTS, []);
    const current = getCurrentStaff();
    payments.unshift({
      id: uid(), staffId: staff.id, staffName: staff.name, workedDays, earnedAmount, amount, dateKey,
      monthKey: dateKey.slice(0, 7), paymentMode, note,
      recordedBy: current ? current.name : "Admin",
      timestamp: new Date().toISOString()
    });
    try {
      writeJSON(STORAGE_KEYS.SALARY_PAYMENTS, payments);
    } catch (error) {
      showToast(`Could not save the salary payment: ${error && error.message ? error.message : String(error)}`, "error");
      return;
    }
    document.getElementById("salaryWorkedDays").value = "";
    document.getElementById("salaryPaidAmount").value = "";
    document.getElementById("salaryCalculatedAmount").textContent = "Earned salary: ₹0";
    document.getElementById("salaryBalancePreview").textContent = "Due / Advance: ₹0";
    document.getElementById("salaryPaymentNote").value = "";
    renderStaffSalaryTab();
    refreshAllViews();
    showToast(`Salary payment recorded for ${staff.name}.`);
  }

  function exportStaffSalary(format) {
    const staff = readJSON(STORAGE_KEYS.STAFF, []).find(
      (member) => normalizeKey(member.id) === normalizeKey(document.getElementById("salaryStaffSelect").value)
    );
    if (!staff) {
      showToast("Select an existing staff member before exporting.", "error");
      return;
    }
    const safeStaffId = staff.id.replace(/[^a-z0-9_-]/gi, "_");
    exportHtmlCanvas(document.getElementById("salarySlipCapture"), `AS_Staff_Salary_${safeStaffId}.jpg`, format);
  }

  function exportDailySalary(format) {
    exportHtmlCanvas(document.getElementById("dailySalaryCapture"), `AS_Daily_Staff_Salary_${todayDateKey()}.jpg`, format);
  }

  function renderAdminStaffList() {
    const staffList=readJSON(STORAGE_KEYS.STAFF,[]), container=document.getElementById("adminStaffList");
    const prior=container.querySelector("[data-staff-select]")?.value||"";
    const list=staffList.filter(s=>s.status!=="Deleted").sort((a,b)=>String(a.name||"").localeCompare(String(b.name||"")));
    const chosen=list.find(s=>normalizeKey(s.id)===normalizeKey(prior));
    container.innerHTML=`<div class="admin-item admin-master-select"><label for="adminStaffSelect">Select Staff</label><select id="adminStaffSelect" data-staff-select><option value="">-- Select Staff --</option>${list.map(s=>`<option value="${escapeHtml(s.id)}" ${chosen&&chosen.id===s.id?"selected":""}>${escapeHtml(s.name)} · ${escapeHtml(s.mobileNumber||s.id)}</option>`).join("")}</select></div>
    ${chosen?`<div class="admin-item admin-selected-profile"><div class="entry-top admin-staff-selected-heading"><strong>${escapeHtml(chosen.name)}</strong><div class="admin-item-actions"><button type="button" class="btn btn-outline btn-xs" data-edit-staff="${escapeHtml(chosen.id)}">Edit</button><button type="button" class="btn btn-danger btn-xs" data-del-staff="${escapeHtml(chosen.id)}">Delete</button><button type="button" class="btn btn-warning btn-xs" data-toggle-staff="${escapeHtml(chosen.id)}">${["Inactive","Blocked"].includes(chosen.status)?"Activate":"Inactive"}</button></div></div><div class="entry-meta">Status: ${escapeHtml(chosen.status||"Active")}</div><div class="entry-meta">Mobile: ${escapeHtml(chosen.mobileNumber||chosen.id)}</div><div class="entry-meta">Bank: ${escapeHtml(chosen.bankName||chosen.bank||"")} · Branch: ${escapeHtml(chosen.branchName||chosen.branch||"")}</div><div class="entry-meta">Daily salary rate: ${formatMoney(chosen.salaryDailyRate??((Number(chosen.salaryMonthly)||0)/30))}/day</div></div>`:`<div class="empty-state">Select a staff member to manage.</div>`}<button type="button" class="btn btn-primary btn-block admin-add-master-btn" id="adminAddStaffFromManage">＋ Add Staff</button>`;
    container.querySelector("[data-staff-select]")?.addEventListener("change",renderAdminStaffList);
    container.querySelector("#adminAddStaffFromManage")?.addEventListener("click",()=>{resetStaffForm();switchStaffManagementView("add");});
  }

  async function handleAdminStaffSubmit(e) {
    e.preventDefault();
    const errEl = document.getElementById("adminStaffError");
    errEl.classList.add("hidden");
    if (staffPhotoProcessing) {
      errEl.textContent = "Wait for the staff photo to finish compressing before saving.";
      errEl.classList.remove("hidden");
      return;
    }

    const originalId = document.getElementById("editStaffOriginalId").value.trim();
    const name = document.getElementById("staffNameInput").value.trim();
    const customId = name.replace(/[^a-zA-Z0-9]/g, "") + "67";
    document.getElementById("staffCustomIdInput").value = customId;
    const mobileNumber = normalizeMobileNumber(document.getElementById("staffMobileNumberInput").value);
    const bankName = document.getElementById("staffBankNameInput").value.trim();
    const branchName = document.getElementById("staffBranchNameInput").value.trim();
    const salaryDailyRate = Number(document.getElementById("staffSalaryRateInput").value || 0);
    const status = document.getElementById("staffStatusSelect").value || "Active";
    const role = "STAFF";
    const photo = document.getElementById("staffPhotoData").value;

    if(!originalId){
      const pinEl=document.getElementById("staffAppPin"),btn=document.getElementById("saveStaffBtn");
      btn.disabled=true;
      try{
        const result=await callCloudApi("createStaff",{name,mobileNumber,bankName,branchName,salaryDailyRate,pin:pinEl.value});
        const list=readJSON(STORAGE_KEYS.STAFF,[]).filter(s=>s.id!==result.staff.id);
        list.push(result.staff);
        writeJSON(STORAGE_KEYS.STAFF,list);
        resetStaffForm();switchStaffManagementView("manage");
        showToast("Staff created successfully.");
      }catch(error){errEl.textContent=error.message;errEl.classList.remove("hidden");}
      finally{pinEl.value="";btn.disabled=false;}
      return;
    }
    if (!customId || !name || !mobileNumber || !bankName || !branchName || !Number.isFinite(salaryDailyRate) || salaryDailyRate < 0) {
      errEl.textContent = "Name, mobile number, bank, branch and valid daily salary are required.";
      errEl.classList.remove("hidden");
      return;
    }
    if (!/^\+?\d{7,15}$/.test(mobileNumber)) {
      errEl.textContent = "Enter a valid mobile number with 7 to 15 digits.";
      errEl.classList.remove("hidden");
      return;
    }

    const currentBeforeSave = getCurrentStaff();
    const staffList = readJSON(STORAGE_KEYS.STAFF, []);
    const originalIndex = originalId
      ? staffList.findIndex((s) => normalizeKey(s.id) === normalizeKey(originalId))
      : -1;
    if (originalId && originalIndex === -1) {
      errEl.textContent = "This staff account no longer exists. Refresh the staff list and try again.";
      errEl.classList.remove("hidden");
      return;
    }
    const duplicate = staffList.some(
      (s, index) => index !== originalIndex &&
        normalizeMobileNumber(s.mobileNumber || s.id) === mobileNumber
    );
    const duplicateCustomId = staffList.some((s, index) => index !== originalIndex && normalizeKey(s.customId) === normalizeKey(customId));
    if (duplicateCustomId) {
      errEl.textContent = "This Custom Staff ID is already assigned to another staff member.";
      errEl.classList.remove("hidden");
      return;
    }
    if (duplicate) {
      errEl.textContent = `Mobile number "${mobileNumber}" is already assigned to another staff member.`;
      errEl.classList.remove("hidden");
      return;
    }

    if (originalId) {
      const pinEl=document.getElementById("staffAppPin");
      if(pinEl.value){
        if(!/^[0-9]{4}$/.test(pinEl.value)){errEl.textContent="PIN must contain exactly 4 digits.";errEl.classList.remove("hidden");return;}
        try{await callCloudApi("setStaffPin",{staffId:originalId,pin:pinEl.value});}catch(error){errEl.textContent=error.message;errEl.classList.remove("hidden");return;}finally{pinEl.value="";}
      }
      staffList[originalIndex] = {
        ...staffList[originalIndex],
        customId,
        name,
        mobileNumber,
        bankName,
        branchName,
        role,
        salaryDailyRate,
        bank: bankName,
        branch: branchName,
        status,
        photo
      };
      const originalValues = new Map(
        [STORAGE_KEYS.STAFF, STORAGE_KEYS.ATTENDANCE, STORAGE_KEYS.SALARY_PAYMENTS, STORAGE_KEYS.CURRENT_STAFF]
          .map((key) => [key, localStorage.getItem(key)])
      );
      try {
        writeJSON(STORAGE_KEYS.STAFF, staffList);
        if (currentBeforeSave && normalizeKey(currentBeforeSave.id) === normalizeKey(originalId)) {
          if (status === "Blocked") localStorage.removeItem(STORAGE_KEYS.CURRENT_STAFF);
          else writeJSON(STORAGE_KEYS.CURRENT_STAFF, {
            id: staffList[originalIndex].id,
            name,
            mobileNumber,
            bankName,
            branchName,
            bank: bankName,
            branch: branchName,
            photo
          });
        }
      } catch (error) {
        originalValues.forEach((value, key) => {
          if (value === null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
        });
        errEl.textContent = `Could not update staff: ${error.message || String(error)}`;
        errEl.classList.remove("hidden");
        return;
      }
      if (currentBeforeSave && normalizeKey(currentBeforeSave.id) === normalizeKey(originalId)) updateAuthUI();
      showToast("Staff updated successfully!");
    } else {
      staffList.push({
        id: uid(),
        customId,
        name,
        mobileNumber,
        bankName,
        branchName,
        bank: bankName,
        branch: branchName,
        salaryDailyRate,
        photo,
        status: status || "Active",
        role,
        createdAt: new Date().toISOString()
      });
      writeJSON(STORAGE_KEYS.STAFF, staffList);
      showToast("New staff created!");
    }

    resetStaffForm();
    renderAdminStaffList();
    queueCloudAutoSync(700);
  }

  
function associateDiscountPercent(rate){const n=Number(rate);return Number.isFinite(n)&&n>=0?Math.max(0,(300-n)/300*100):0;}
  function renderAdminAgentRatesTab(){
    const agents=readJSON(STORAGE_KEYS.AGENTS,{}), deleted=new Set(readJSON("as_deleted_associate_keys",[]).map(normalizeKey));
    // Rebuild missing registry rows from retained historical entries without deleting or changing entries.
    const recovered={};
    readJSON(STORAGE_KEYS.ENTRIES,[]).forEach(entry=>{
      if(!entry||entry.type!=="agent")return;
      const name=String(entry.agentName||"").trim(),key=normalizeKey(name);
      if(name&&key&&!deleted.has(key)&&!agents[key]) recovered[key]={name,rate:key===normalizeKey("Pranab")?230:key===normalizeKey("Munna P")?200:250};
    });
    const activeAgents={...agents,...recovered};
    let ratesRepaired=Object.keys(recovered).length>0;
    for(const [key,profile] of Object.entries(activeAgents)){
      if(!profile||deleted.has(normalizeKey(key)))continue;
      const n=normalizeKey(profile.name||key);
      if(!Number.isFinite(Number(profile.rate))||Number(profile.rate)<=0){
        activeAgents[key]={...profile,rate:n==="pranab"?230:(n==="munna p"||n==="munna")?200:250};
        ratesRepaired=true;
      }
    }
    if(ratesRepaired&&adminUnlocked){writeJSON(STORAGE_KEYS.AGENTS,activeAgents);queueCloudAutoSync(300);}
    const sorted=Object.entries(activeAgents).filter(([k,v])=>v&&!deleted.has(normalizeKey(k))).sort((a,b)=>String(a[1].name||a[0]).localeCompare(String(b[1].name||b[0])));
    const box=document.getElementById("adminAgentRatesList"), prior=box.querySelector("[data-associate-select]")?.value||"", chosen=sorted.find(([k])=>k===prior), editing=box.dataset.editingAssociate==="1"&&!!chosen, item=editing?chosen[1]:{};
    box.innerHTML=`<div class="admin-item admin-master-select"><label for="adminAssociateSelect">Select Assoc.</label><select id="adminAssociateSelect" data-associate-select><option value="">-- Select Assoc. --</option>${sorted.map(([k,v])=>`<option value="${escapeHtml(k)}" ${chosen&&chosen[0]===k?"selected":""}>${escapeHtml(v.name||k)}</option>`).join("")}</select></div>
    <button type="button" class="btn btn-outline btn-block admin-edit-master-btn" id="adminEditAssociateBtn" disabled>Edit Associate</button>
    ${chosen?`<div class="admin-item admin-selected-profile"><div class="entry-top"><strong>${escapeHtml(chosen[1].name||chosen[0])}</strong><span class="badge badge-agent">Rate: ${formatMoney(chosen[1].rate||0)}</span></div></div>`:"<div class='empty-state'>No associates added yet. Add your first Associate below.</div>"}
    <button type="button" class="btn btn-primary btn-block admin-add-master-btn ${editing||box.dataset.addAssociateOpen==="1"?"hidden":""}" id="adminAddAssociateBtn">＋ Add Associate</button>
    <form class="admin-form-box admin-associate-form ${editing||box.dataset.addAssociateOpen==="1"?"":"hidden"}" id="adminAssociateForm"><h4>${editing?"Edit Associate":"Add Associate"}</h4><input type="hidden" id="associateOriginalKey" value="${editing?escapeHtml(chosen[0]):""}">
    <div class="form-group"><label for="associateNameInput">Associate Name *</label><input id="associateNameInput" required value="${escapeHtml(item.name||"")}" placeholder="Enter Associate Name"></div>
    <div class="form-group"><label for="associateRateInput">Rate / Executed Entry (₹) *</label><input id="associateRateInput" type="number" min="0" step="0.01" required value="${editing?Number(item.rate||0):250}"></div>
    <div class="form-row-2"><button type="submit" class="btn btn-primary">${editing?"Update Associate":"Add Associate"}</button>${editing?'<button type="button" class="btn btn-outline" id="cancelAssociateEdit">Cancel</button>':""}</div></form>`;
    box.dataset.editingAssociate=editing?"1":"0";
    box.querySelector("#adminAddAssociateBtn")?.addEventListener("click",()=>{box.dataset.addAssociateOpen="1";renderAdminAgentRatesTab();});
    box.querySelector("[data-associate-select]")?.addEventListener("change",()=>{box.dataset.editingAssociate="0";renderAdminAgentRatesTab();});
    const associateEditBtn=box.querySelector("#adminEditAssociateBtn");
    if(associateEditBtn){associateEditBtn.disabled=!chosen;associateEditBtn.addEventListener("click",()=>{if(chosen){box.dataset.editingAssociate="1";renderAdminAgentRatesTab();}});}
    box.querySelector("[data-edit-associate]")?.addEventListener("click",()=>{box.dataset.editingAssociate="1";renderAdminAgentRatesTab();});
    box.querySelector("#cancelAssociateEdit")?.addEventListener("click",()=>{box.dataset.editingAssociate="0";box.dataset.addAssociateOpen="0";renderAdminAgentRatesTab();});
    const rate=box.querySelector("#associateRateInput");
    box.querySelector("#adminAssociateForm")?.addEventListener("submit",e=>{
      e.preventDefault();if(!adminUnlocked){showToast("Unlock Admin before saving Associate details.","error");return;}
      const name=document.getElementById("associateNameInput").value.trim(),newRate=Number(rate.value),oldKey=document.getElementById("associateOriginalKey").value,key=normalizeKey(name);
      if(!name||!Number.isFinite(newRate)||newRate<0){showToast("Enter Associate Name and a valid Rate.","error");return;}
      const data={...activeAgents};if(Object.entries(data).some(([k,v])=>k!==oldKey&&v&&normalizeKey(v.name)===key)){showToast("This Associate name already exists.","error");return;}
      if(oldKey&&oldKey!==key){const old=data[oldKey];if(!old){showToast("Associate not found.","error");return;}delete data[oldKey];data[key]={...old,name,rate:newRate,discountPercent:associateDiscountPercent(newRate)};
        writeJSON(STORAGE_KEYS.ENTRIES,readJSON(STORAGE_KEYS.ENTRIES,[]).map(x=>x&&x.type==="agent"&&normalizeKey(x.agentName)===normalizeKey(old.name)?{...x,agentName:name}:x));
        writeJSON(STORAGE_KEYS.PAYMENTS,readJSON(STORAGE_KEYS.PAYMENTS,[]).map(x=>x&&normalizeKey(x.agentKey||x.agentName)===normalizeKey(oldKey)?{...x,agentKey:key,agentName:name}:x));
      }else data[key]={...(data[key]||{}),name,rate:newRate,discountPercent:associateDiscountPercent(newRate),testOnly:false};
      writeJSON("as_deleted_associate_keys",readJSON("as_deleted_associate_keys",[]).filter(k=>normalizeKey(k)!==key&&normalizeKey(k)!==normalizeKey(oldKey)));
      writeJSON(STORAGE_KEYS.AGENTS,data);box.dataset.editingAssociate="0";box.dataset.addAssociateOpen="0";queueCloudAutoSync(300);populateAgentDatalist();refreshAllViews();renderAdminAgentRatesTab();showToast(oldKey?"Associate updated successfully.":"Associate added successfully.");
    });
  }

  function switchStaffManagementView(view) {
    const add = view === "add";
    document.querySelector(".staff-management-switch")?.classList.add("hidden");
    document.getElementById("staffAddPanel").classList.toggle("hidden", !add);
    document.getElementById("staffManagePanel").classList.toggle("hidden", add);
    if (!add) renderAdminStaffList();
  }

  const adminViewDeskOrigins = {};
  function mountAdminViewDesk() {
    const id = "tabView", node = document.getElementById(id), host = document.getElementById("adminViewDeskHost");
    if (!node || !host) return;
    if (!adminViewDeskOrigins[id]) adminViewDeskOrigins[id] = { parent: node.parentNode, next: node.nextSibling };

    // Admin View has its own delegated action listener on the actual mount host.
    // This is intentionally independent of the Staff View's original containers.
    if (host.dataset.adminEntryActionsBound !== "1") {
      host.dataset.adminEntryActionsBound = "1";
      host.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const button = target && target.closest("button[data-edit-entry], button[data-delete-entry], button[data-download-slip]");
        if (!button || !host.contains(button)) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const entryId = button.getAttribute("data-edit-entry") || button.getAttribute("data-delete-entry") || button.getAttribute("data-download-slip");
        if (!entryId) {
          showToast("Entry action could not identify this record. Refresh View and try again.", "error");
          return;
        }
        try {
          if (button.hasAttribute("data-edit-entry")) editEntryRecord(entryId);
          else if (button.hasAttribute("data-delete-entry")) deleteEntryRecord(entryId);
          else downloadBglSlip(entryId);
        } catch (error) {
          console.error("Admin View entry action failed:", error);
          showToast("Admin View action failed: " + (error && error.message ? error.message : "Please try again."), "error");
        }
      }, true);
    }

    host.appendChild(node);
    node.classList.remove("hidden");
    renderViewTab();
  }
  function mountAdminFinancePayment() {
    const id = "tabPayment", node = document.getElementById(id), host = document.getElementById("adminFinancePaymentHost");
    if (!node || !host) return;
    if (!adminViewDeskOrigins[id]) adminViewDeskOrigins[id] = { parent: node.parentNode, next: node.nextSibling };
    host.appendChild(node); node.classList.remove("hidden"); renderPaymentTab();
  }
  function restoreAdminViewDesk() {
    ["tabView","tabPayment"].forEach(id => {
      const node = document.getElementById(id), origin = adminViewDeskOrigins[id];
      if (!node || !origin || !origin.parent) return;
      if (origin.next && origin.next.parentNode === origin.parent) origin.parent.insertBefore(node, origin.next);
      else origin.parent.appendChild(node);
      node.classList.add("hidden");
    });
  }
  // Admin-only fixed viewport pagination; preserve form nodes and their event handlers.
  let adminPageIndex = 0;
  let adminPageGroups = [];
  function refreshAdminPages(reset = true) {
    const root = document.getElementById("adminPanelModal");
    const pager = document.getElementById("adminPager");
    if (!root || root.classList.contains("hidden") || !pager) return;
    root.querySelectorAll(".admin-page-hidden").forEach(el => el.classList.remove("admin-page-hidden"));
    const panels = Array.from(root.querySelectorAll(".admin-tab-content")).filter(el => !el.classList.contains("hidden") && getComputedStyle(el).display !== "none");
    const panel = panels.find(el => el.offsetHeight > 0) || panels[0];
    if (!panel) { pager.classList.add("hidden"); return; }
    const available = Math.max(100, panel.clientHeight - 12);
    const visible = el => !el.classList.contains("hidden") && getComputedStyle(el).display !== "none";
    const settings = Array.from(panel.querySelectorAll(".settings-detail-panel")).find(visible);
    let content = settings || panel;
    // Walk through single outer wrappers until actual page sections are found.
    for (let depth = 0; depth < 5; depth++) {
      const children = Array.from(content.children).filter(visible);
      if (children.length !== 1) break;
      const child = children[0];
      if (["FORM","TABLE","TBODY","SELECT","TEXTAREA"].includes(child.tagName)) break;
      if (child.scrollHeight <= available) break;
      if (child.children.length < 2) break;
      content = child;
    }
    let children = Array.from(content.children).filter(visible);
    // If one large form is the only content, page by its direct field groups,
    // keeping the submit/action controls on the final page.
    if (children.length === 1 && children[0].tagName === "FORM" && children[0].scrollHeight > available) {
      content = children[0];
      children = Array.from(content.children).filter(visible);
    }
    const pages = [[]];
    let used = 0;
    for (const el of children) {
      const height = Math.max(el.getBoundingClientRect().height, el.scrollHeight || 0) + 8;
      if (pages[pages.length - 1].length && used + height > available) {
        pages.push([]); used = 0;
      }
      pages[pages.length - 1].push(el);
      used += height;
    }
    adminPageGroups = pages;
    if (reset) adminPageIndex = 0;
    adminPageIndex = Math.max(0, Math.min(adminPageIndex, pages.length - 1));
    pages.forEach((group, i) => group.forEach(el => el.classList.toggle("admin-page-hidden", i !== adminPageIndex)));
    pager.classList.toggle("hidden", pages.length <= 1);
    document.getElementById("adminPageCount").textContent = (adminPageIndex + 1) + " / " + pages.length;
    document.getElementById("adminPagePrev").disabled = adminPageIndex === 0;
    document.getElementById("adminPageNext").disabled = adminPageIndex === pages.length - 1;
  }
  function scheduleAdminPages() { requestAnimationFrame(() => requestAnimationFrame(() => refreshAdminPages(true))); }
  document.getElementById("adminPagePrev")?.addEventListener("click", () => { adminPageIndex--; refreshAdminPages(false); });
  document.getElementById("adminPageNext")?.addEventListener("click", () => { adminPageIndex++; refreshAdminPages(false); });
  function keepAdminSubnavBelowHeading() {
    const root = document.getElementById("adminPanelModal");
    const nav = document.getElementById("adminSubNav");
    const heading = document.getElementById("adminSectionTop");
    if (root && nav && heading && heading.parentNode) heading.after(nav);
  }
  function renderAdminSubNav(groupName, activeTab) {
    const nav = document.getElementById("adminSubNav");
    if (!nav) return;
    const config = {
      management: [{id:"staff",label:"Staff"},{id:"associate",label:"Associate"}],
      finance: [{id:"payment",label:"Payment"},{id:"salary",label:"Salary"},{id:"investment",label:"Investment"}],
      reports: [{id:"daily",label:"Weekly Closing"},{id:"ledger",label:"Ledger Book"},{id:"reports",label:"Entry Reports"},{id:"withdrawal",label:"Withdrawal"}]
    };
    const items = config[groupName] || [];
    keepAdminSubnavBelowHeading();
    nav.dataset.group = groupName;
    nav.innerHTML = items.map(item => '<button type="button" class="admin-sub-nav-item" role="tab" data-admin-subtab="' + item.id + '" aria-selected="' + (item.id === activeTab) + '">' + item.label + '</button>').join("");
    const visible = items.length > 0;
    nav.classList.toggle("hidden", !visible);
    nav.style.setProperty("display", visible ? "flex" : "none", "important");
    if (visible) switchAdminSubTab(activeTab || items[0].id);
  }

  function switchAdminSubTab(tabName) {
    const nav = document.getElementById("adminSubNav");
    if (!nav) return;
    const group = nav.dataset.group || "";
    const allowed = {
      management:["staff","associate"],
      finance:["payment","salary","investment"],
      reports:["daily","ledger","reports","withdrawal"]
    };
    if (!allowed[group] || !allowed[group].includes(tabName)) return;
    nav.style.setProperty("display", "flex", "important");
    nav.classList.remove("hidden");
    nav.querySelectorAll("[data-admin-subtab]").forEach(button => {
      const active = button.dataset.adminSubtab === tabName;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    if (group === "management") {
      const staff = document.getElementById("adminTabStaff");
      const associate = document.getElementById("adminTabRates");
      const activePanel = tabName === "associate" ? associate : staff;
      keepAdminSubnavBelowHeading();
      [staff, associate].forEach(panel => {
        if (!panel) return;
        const active = (panel === staff && tabName === "staff") || (panel === associate && tabName === "associate");
        panel.classList.toggle("hidden", !active);
        panel.style.setProperty("display", active ? "block" : "none", "important");
      });
      if (tabName === "staff") renderAdminStaffList();
      if (tabName === "associate") { renderAdminAgentRatesTab(); refreshCloudAgents(true); }
    } else if (group === "finance") {
      const paymentHost = document.getElementById("adminFinancePaymentHost");
      const salary = document.getElementById("adminTabSalary");
      const salaryContent = document.getElementById("adminSalaryContent");
      const investment = document.getElementById("adminTabInvestment");
      const showSalaryShell = tabName === "payment" || tabName === "salary";
      const activeFinancePanel = showSalaryShell ? salary : investment;
      keepAdminSubnavBelowHeading();
      if (salary) { salary.classList.toggle("hidden", !showSalaryShell); salary.style.setProperty("display", showSalaryShell ? "block" : "none", "important"); }
      if (paymentHost) { paymentHost.classList.toggle("hidden", tabName !== "payment"); paymentHost.style.setProperty("display", tabName === "payment" ? "block" : "none", "important"); }
      if (salaryContent) salaryContent.classList.toggle("hidden", tabName !== "salary");
      if (investment) { investment.classList.toggle("hidden", tabName !== "investment"); investment.style.setProperty("display", tabName === "investment" ? "block" : "none", "important"); }
      if (tabName === "payment") { mountAdminFinancePayment(); renderPaymentTab(); }
      if (tabName === "salary") renderStaffSalaryTab();
      if (tabName === "investment") { const date = document.getElementById("investmentDate"); if (date && !date.value) date.value = todayDateKey(); renderInvestmentTab(); }
    } else if (group === "reports") {
      const reportsPanel = document.getElementById("adminTabReports");
      const logPanel = document.getElementById("tabLogs");
      // Keep the shared tab row directly above the active page content.
      keepAdminSubnavBelowHeading();
      // Force the complete Reports workspace and its active page visible.
      // The admin shell applies inline display:none while changing sections;
      // clearing only the hidden class on a child is not enough in every path.
      if (reportsPanel) {
        reportsPanel.classList.remove("hidden");
        reportsPanel.style.setProperty("display", "block", "important");
        reportsPanel.style.setProperty("visibility", "visible", "important");
      }
      if (logPanel) {
        logPanel.classList.remove("hidden");
        logPanel.style.setProperty("display", "block", "important");
        logPanel.style.setProperty("visibility", "visible", "important");
      }
      switchLogsView(tabName);
      const activeReportView = document.getElementById(
        ({daily:"logsDailyView", ledger:"logsLedgerView", reports:"logsReportsView", withdrawal:"logsWithdrawalView"})[tabName]
      );
      if (activeReportView) {
        activeReportView.classList.remove("hidden");
        activeReportView.style.setProperty("display", "block", "important");
        activeReportView.style.setProperty("visibility", "visible", "important");
      }
    }
    const card = document.querySelector("#adminPanelModal>.modal-card");
    if (card) card.scrollTop = 0;
    scheduleAdminPages();
  }

  function switchAdminGroup(groupName) { switchAdminTab(groupName); }
  function switchAdminTab(tabName) {
    const titles = {viewdesk:"VIEW",management:"CONTROL",finance:"PAYMENT",reports:"REPORT",logs:"LOGS",settings:"SETTING"};
    const allowed = ["viewdesk","management","finance","reports","settings"];
    if (!allowed.includes(tabName)) tabName = "viewdesk";
    document.querySelectorAll("#adminPrimaryNav [data-admingroup]").forEach(btn => btn.classList.toggle("active", btn.dataset.admingroup === tabName));
    document.getElementById("adminHomeWelcome")?.classList.add("hidden");
    document.getElementById("adminNewBackBtn")?.classList.add("hidden");
    document.getElementById("managementChoiceScreen")?.classList.add("hidden");
    const adminSubNav = document.getElementById("adminSubNav");
    if (adminSubNav) {
      adminSubNav.classList.add("hidden");
      adminSubNav.style.setProperty("display", "none", "important");
      adminSubNav.dataset.group = "";
      adminSubNav.innerHTML = "";
    }
    restoreAdminViewDesk();
    ["viewdesk","staff","rates","salary","investment","reports","settings"].forEach(name => {
      const panel = document.getElementById("adminTab"+name[0].toUpperCase()+name.slice(1));
      if (panel) {
        panel.classList.add("hidden");
        panel.style.setProperty("display", "none", "important");
      }
    });
    const logPanel = document.getElementById("tabLogs");
    logPanel?.classList.add("hidden");
    const title = document.getElementById("adminSectionTitle");
    if (title) title.textContent = titles[tabName];
    document.querySelectorAll("#adminPrimaryNav [data-admingroup]").forEach(btn => {
      btn.setAttribute("aria-current", btn.dataset.admingroup === tabName ? "page" : "false");
    });
    const adminScrollCard = document.querySelector("#adminPanelModal .modal-card");
    if (adminScrollCard) adminScrollCard.scrollTop = 0;
    keepAdminSubnavBelowHeading();
    if (tabName === "viewdesk") {
      document.getElementById("adminTabViewDesk")?.classList.remove("hidden"); document.getElementById("adminTabViewDesk")?.style.removeProperty("display"); mountAdminViewDesk();
    } else if (tabName === "management") {
      document.getElementById("adminTabStaff")?.classList.remove("hidden");
      renderAdminSubNav("management", "staff");
    } else if (tabName === "finance") {
      document.getElementById("adminTabSalary")?.classList.remove("hidden"); document.getElementById("adminTabSalary")?.style.removeProperty("display");
      renderAdminSubNav("finance", "payment");
    } else if (tabName === "reports") {
      const reportsPanel = document.getElementById("adminTabReports");
      if (reportsPanel) {
        reportsPanel.classList.remove("hidden");
        reportsPanel.style.setProperty("display", "block", "important");
        reportsPanel.style.setProperty("visibility", "visible", "important");
      }
      if (logPanel) {
        logPanel.classList.remove("hidden");
        logPanel.style.setProperty("display", "block", "important");
        logPanel.style.setProperty("visibility", "visible", "important");
      }
      renderAdminSubNav("reports", "daily");
    } else if (tabName === "settings") {
      const settingsPanel = document.getElementById("adminTabSettings");
      if (settingsPanel) {
        settingsPanel.classList.remove("hidden");
        settingsPanel.style.setProperty("display", "block", "important");
        settingsPanel.querySelectorAll("[data-settings-panel]").forEach(panel => panel.classList.add("hidden"));
        settingsPanel.querySelector(".settings-launch-grid")?.classList.remove("hidden");
        settingsPanel.querySelectorAll("[data-settings-open]").forEach(button => button.classList.remove("hidden"));
      }
      renderAdminCloudSyncStatus();
    }
    scheduleAdminPages();
  }
  function showAdminHome() { switchAdminTab("viewdesk"); }
    document.querySelectorAll("#managementChoiceScreen [data-management-choice]").forEach(btn=>{
    btn.addEventListener("click",()=>switchAdminTab(btn.dataset.managementChoice));
  });

  // Bind the back button directly; keep delegated handling only for dashboard cards.
  const adminBackHomeButton = document.getElementById("adminBackHome");
  if (adminBackHomeButton) {
    adminBackHomeButton.addEventListener("click", (event) => {
      event.preventDefault();
      showAdminHome();
    });
  }
  // Reports & Logs tabs use a capture-phase delegated handler so they remain clickable
  // even if another page-level listener fails to initialize.
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest("#adminTabReports .logs-tab-btn");
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    switchLogsView(button.dataset.logs);
  }, true);

  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const modal = document.getElementById("adminPanelModal");
    if (!modal || modal.classList.contains("hidden")) return;
    const closeButton = target.closest("#adminPanelModal #closeAdminPanelBtn");
    if (closeButton) {
      event.preventDefault();
      event.stopImmediatePropagation();
      restoreAdminViewDesk();
      // Closing Admin Panel ends the Admin session instead of exposing the Staff dashboard.
      handleLogout();
      return;
    }
    const tabButton = target.closest("#adminPanelModal .admin-tab-btn");
    if (tabButton) {
      event.preventDefault();
      event.stopImmediatePropagation();
      switchAdminTab(tabButton.dataset.admintab);
    }
  }, true);

  // ---------- Automatic Shared Cloud Refresh (all devices / roles) ----------
  let cloudSharedRefreshInFlight = false;
  let cloudSharedLastRefreshAt = 0;

  async function refreshCloudSharedData(force = false) {
    const profile = getCurrentStaff();
    if (!profile || !sessionStorage.getItem(CLOUD_SESSION_KEY) || cloudSharedRefreshInFlight) return;
    if (localStorage.getItem(CLOUD_SYNC_PENDING_KEY) === "1" || cloudAutoSyncInFlight || !navigator.onLine) return;

    const now = Date.now();
    if (!force && now - cloudSharedLastRefreshAt < 60000) return;
    cloudSharedRefreshInFlight = true;
    cloudSharedLastRefreshAt = now;
    try {
      const revision = await getSnapshotRevision();
      if (snapshotIsCurrent(profile, revision)) return;
      const result = await callCloudApi("load");
      const before = [
        STORAGE_KEYS.STAFF, STORAGE_KEYS.ENTRIES, STORAGE_KEYS.AGENTS,
        STORAGE_KEYS.PAYMENTS, STORAGE_KEYS.SALARY_PAYMENTS, STORAGE_KEYS.ATTENDANCE,
        STORAGE_KEYS.INVESTMENTS, STORAGE_KEYS.WEEKLY_FUND_EVENTS, STORAGE_KEYS.WEEKLY_CLOSINGS
      ].map((key) => localStorage.getItem(key) || "");
      if (localStorage.getItem(CLOUD_SYNC_PENDING_KEY) === "1" || cloudAutoSyncInFlight || getCurrentStaff()?.id !== profile.id) return;
      const merged = applyCloudData(result.data || {}, profile);
      rememberVerifiedSnapshot(profile, revision, result.data || {}, merged);
      const after = [
        STORAGE_KEYS.STAFF, STORAGE_KEYS.ENTRIES, STORAGE_KEYS.AGENTS,
        STORAGE_KEYS.PAYMENTS, STORAGE_KEYS.SALARY_PAYMENTS, STORAGE_KEYS.ATTENDANCE,
        STORAGE_KEYS.INVESTMENTS, STORAGE_KEYS.WEEKLY_FUND_EVENTS, STORAGE_KEYS.WEEKLY_CLOSINGS
      ].map((key) => localStorage.getItem(key) || "");
      const changed = before.some((value, index) => value !== after[index]);

      const latestProfile = merged.staff.find((member) =>
        normalizeMobileNumber(member.mobileNumber || member.id) === normalizeMobileNumber(profile.mobileNumber || profile.id)
      );
      if (latestProfile) {
        const current = readJSON(STORAGE_KEYS.CURRENT_STAFF, {});
        const updated = {
          ...current,
          name: latestProfile.name || current.name,
          bankName: latestProfile.bankName || latestProfile.bank || current.bankName || "",
          branchName: latestProfile.branchName || latestProfile.branch || current.branchName || "",
          bank: latestProfile.bankName || latestProfile.bank || current.bank || "",
          branch: latestProfile.branchName || latestProfile.branch || current.branch || "",
          photo: latestProfile.photo || current.photo || ""
        };
        if (JSON.stringify(current) !== JSON.stringify(updated)) {
          localStorage.setItem(STORAGE_KEYS.CURRENT_STAFF, JSON.stringify(updated));
          updateAuthUI();
        }
      }
      if (changed) {
        populateAgentDatalist();
        refreshAllViews();
        renderAdminStaffList();
        const ratesTab = document.getElementById("adminTabRates");
        if (ratesTab && !ratesTab.classList.contains("hidden")) renderAdminAgentRatesTab();
        const salaryTab = document.getElementById("adminTabSalary");
        if (salaryTab && !salaryTab.classList.contains("hidden")) renderStaffSalaryTab();
      }
    } catch (error) {
      console.warn("Automatic shared cloud refresh failed:", error);
    } finally {
      cloudSharedRefreshInFlight = false;
    }
  }

  // ---------- Automatic Cloud Associate Refresh ----------
  let cloudAgentRefreshInFlight = false;
  let cloudAgentLastRefreshAt = 0;

  async function refreshCloudAgents(force = false) {
    if (cloudAgentRefreshInFlight) return;
    if (!adminUnlocked || !adminSessionPin || getCurrentStaff()?.role !== "ADMIN") return;

    const now = Date.now();
    if (!force && now - cloudAgentLastRefreshAt < 60000) return;

    cloudAgentRefreshInFlight = true;
    cloudAgentLastRefreshAt = now;

    try {
      // Associate directory is already cached. Avoid full pagination when unchanged.
      const revision = await getSnapshotRevision();
      const cachedRevision = localStorage.getItem("as_agent_directory_revision_v1");
      if (revision && revision === cachedRevision &&
          localStorage.getItem(CLOUD_SYNC_PENDING_KEY) !== "1" &&
          !!readJSON(STORAGE_KEYS.AGENTS, null)) return;
      const agents = {};
      let after = "";
      do {
        const page = await callCloudApi("loadPage", { collection: "agents", after });
        if (!Array.isArray(page.rows)) throw new Error("Invalid Associate page.");
        for (const row of page.rows) {
          const value = { ...row.value };
          const key = String(value.id || row.id);
          delete value.id;
          agents[key] = value;
        }
        if (page.next && page.next === after) throw new Error("Associate pagination did not advance.");
        after = page.next || "";
      } while (after);
      if (revision && localStorage.getItem(CLOUD_SYNC_PENDING_KEY) !== "1") {
        localStorage.setItem("as_agent_directory_revision_v1", revision);
      }
      const cloudData = { agents, entries: readJSON(STORAGE_KEYS.ENTRIES, []), payments: readJSON(STORAGE_KEYS.PAYMENTS, []) };
      removeRetiredPlaceholderAssociates();
      const deletedAssociateKeys = new Set(readJSON("as_deleted_associate_keys", []));
      const remoteAgentsRaw = cloudData.agents && typeof cloudData.agents === "object" && !Array.isArray(cloudData.agents)
        ? cloudData.agents
        : {};
      const remoteAgents = Object.fromEntries(Object.entries(remoteAgentsRaw).filter(([key, value]) =>
        !deletedAssociateKeys.has(normalizeKey(key)) &&
        !["xxx", "yyy", "zzz"].includes(normalizeKey(key)) &&
        !["xxx", "yyy", "zzz"].includes(normalizeKey(value && (value.name || value.agentName)))
      ));
      const cloudEntries = (Array.isArray(cloudData.entries) ? cloudData.entries : []).filter(entry =>
        !(entry && entry.type === "agent" && (deletedAssociateKeys.has(normalizeKey(entry.agentName || entry.associateName)) || ["xxx", "yyy", "zzz"].includes(normalizeKey(entry.agentName || entry.associateName))))
      );
      const cloudPayments = (Array.isArray(cloudData.payments) ? cloudData.payments : []).filter(payment =>
        !(deletedAssociateKeys.has(normalizeKey(payment && (payment.agentKey || payment.agentName))) || ["xxx", "yyy", "zzz"].includes(normalizeKey(payment && (payment.agentKey || payment.agentName))))
      );

      // Restore shared cloud history locally as well, deduplicating by record ID.
      const localEntries = readJSON(STORAGE_KEYS.ENTRIES, []);
      const localPayments = readJSON(STORAGE_KEYS.PAYMENTS, []);
      const mergedEntries = mergeCloudRecords(cloudEntries, localEntries, (item) => String(item.id || ""));
      const mergedPayments = mergeCloudRecords(cloudPayments, localPayments, (item) => String(item.id || ""));
      if (mergedEntries.length !== localEntries.length) writeJSON(STORAGE_KEYS.ENTRIES, mergedEntries);
      if (mergedPayments.length !== localPayments.length) writeJSON(STORAGE_KEYS.PAYMENTS, mergedPayments);

      const currentAgents = readJSON(STORAGE_KEYS.AGENTS, {});
      // Recover associate names from cloud agent registry AND old agent-entry history.
      // Merge only; never erase local records or entries.
      const recoveredFromEntries = {};
      cloudEntries.forEach((entry) => {
        if (!entry || entry.type !== "agent") return;
        const name = String(entry.agentName || "").trim();
        const key = normalizeKey(name);
        if (!name || !key || remoteAgents[key] || currentAgents[key]) return;
        recoveredFromEntries[key] = { name, rate: 0 };
      });
      // While local edits are waiting to sync, never let an older cloud snapshot
      // overwrite them (for example, an Associate rename just saved by Admin).
      const hasPendingLocalChanges = localStorage.getItem(CLOUD_SYNC_PENDING_KEY) === "1";
      const mergedAgents = hasPendingLocalChanges
        ? {
            ...(remoteAgents && typeof remoteAgents === "object" && !Array.isArray(remoteAgents) ? remoteAgents : {}),
            ...recoveredFromEntries,
            ...(currentAgents && typeof currentAgents === "object" && !Array.isArray(currentAgents) ? currentAgents : {})
          }
        : {
            ...(currentAgents && typeof currentAgents === "object" && !Array.isArray(currentAgents) ? currentAgents : {}),
            ...recoveredFromEntries,
            ...remoteAgents
          };

      if (JSON.stringify(currentAgents) !== JSON.stringify(mergedAgents) || mergedEntries.length !== localEntries.length || mergedPayments.length !== localPayments.length) {
        localStorage.removeItem(LOGIN_SNAPSHOT_KEY);
        localStorage.setItem(STORAGE_KEYS.AGENTS, JSON.stringify(mergedAgents));
        populateAgentDatalist();
        refreshAllViews();

        const ratesTab = document.getElementById("adminTabRates");
        if (ratesTab && !ratesTab.classList.contains("hidden")) {
          renderAdminAgentRatesTab();
        }
      }
    } catch (error) {
      console.warn("Admin Cloud Associate refresh failed:", error);
      const ratesList = document.getElementById("adminAgentRatesList");
      if (ratesList && !ratesList.classList.contains("hidden")) {
        ratesList.insertAdjacentHTML("afterbegin", `<p class="helper-note error-msg">Cloud Associate history could not load: ${escapeHtml(error.message || "Check server Admin PIN configuration and deployment.")}</p>`);
      }
    } finally {
      cloudAgentRefreshInFlight = false;
    }
  }
  function renderAdminCloudSyncStatus() {
    const state = document.getElementById("adminCloudSyncState");
    const button = document.getElementById("adminSyncDashboardBtn");
    if (!state || !button) return;
    button.classList.remove("hidden");
    // Explicit admin-only Telegram test; no credentials are exposed to the browser.
    let telegramTest = document.getElementById("adminTelegramTestBtn");
    if (!telegramTest) {
      telegramTest = document.createElement("button");
      telegramTest.id = "adminTelegramTestBtn";
      telegramTest.type = "button";
      telegramTest.className = button.className;
      telegramTest.textContent = "TEST TELEGRAM";
      const result = document.createElement("p");
      result.id = "adminTelegramTestResult";
      button.insertAdjacentElement("afterend", telegramTest);
      telegramTest.insertAdjacentElement("afterend", result);
      telegramTest.addEventListener("click", async () => {
        telegramTest.disabled = true;
        result.textContent = "Testing Telegram...";
        try {
          const response = await callCloudApi("telegramTest", {});
          result.textContent = response.message || "Telegram accepted the test message. Check your chat.";
        } catch (error) {
          result.textContent = "Telegram test failed: " + String(error.message || error);
        } finally {
          telegramTest.disabled = false;
        }
      });
    }
    if (localStorage.getItem(CLOUD_SYNC_PENDING_KEY) === "1") {
      state.textContent = "Saved on this device · Pending Cloud Sync. Keep browser data until Synced.";
      state.classList.add("error-msg");
    } else {
      state.textContent = "Press Sync Now to check and synchronize all data.";
      state.classList.remove("error-msg");
    }
  }

  function renderAdminSyncResult() {
    const host = document.getElementById("adminSyncDashboardStatus");
    if (!host) return;
    const groups = [
      ["Staff", readJSON(STORAGE_KEYS.STAFF, []).length],
      ["Entries / View Management", readJSON(STORAGE_KEYS.ENTRIES, []).length],
      ["Associates", Object.keys(readJSON(STORAGE_KEYS.AGENTS, {})).length],
      ["Payments", readJSON(STORAGE_KEYS.PAYMENTS, []).length],
      ["Staff Salary", readJSON(STORAGE_KEYS.SALARY_PAYMENTS, []).length],
      ["Attendance", readJSON(STORAGE_KEYS.ATTENDANCE, []).length],
      ["Investments", readJSON(STORAGE_KEYS.INVESTMENTS, []).length],
      ["Weekly Fund", readJSON(STORAGE_KEYS.WEEKLY_FUND_EVENTS, []).length],
      ["Weekly Closing", readJSON(STORAGE_KEYS.WEEKLY_CLOSINGS, []).length]
    ];
    host.innerHTML = '<div class="cloud-sync-result-title">SYNC DETAILS</div>' +
      groups.map(([name, count]) => '<div class="cloud-sync-result-row"><span>' + escapeHtml(name) + '</span><strong>' + Number(count).toLocaleString() + ' records · Synced</strong></div>').join("") +
      '<div class="cloud-sync-already">✓ Already Synced</div>';
  }

  function refreshAllViews() {
    updateCounters();
    populateCustomReportAssociateSelect();
    populateAgentDatalist();
    const visible = (id) => !!document.getElementById(id)?.getClientRects().length;
    if (visible("tabView")) renderViewTab();
    if (visible("tabPayment")) renderPaymentTab();
    if (!document.getElementById("tabDashboard")?.classList.contains("hidden")) {
      try {
        renderDashboard();
      } catch (error) {
        console.error("Desk dashboard initial render failed:", error);
      }
    }
    if (visible("tabSalary")) renderSalaryTab();
    if (visible("tabDue")) renderDueTab();
    if (visible("logsLedgerView")) renderLedgerTab();
    if (visible("logsReportsView")) renderReportsTab();
    if (visible("logsDailyView") && typeof renderDailyClosingTab === "function") {
      try { renderDailyClosingTab(); } catch (error) { console.warn("Weekly management refresh skipped:", error); }
    }
  }

  async function syncAppData(options = {}) {
    const silent = Boolean(options.silent);
    const button = document.getElementById("syncNowBtn");
    if (button && !silent) {
      button.disabled = true;
      button.textContent = "Syncing…";
    }
    try {
      const staff = readJSON(STORAGE_KEYS.STAFF, []).map((member) => ({
          ...member,
          mobileNumber: member.mobileNumber || member.id,
          bankName: member.bankName || member.bank || "",
          branchName: member.branchName || member.branch || "",
          photo: member.photo || ""
        }));
      const payload = {
        version: 3,
        syncedAt: new Date().toISOString(),
        staff,
        entries: readJSON(STORAGE_KEYS.ENTRIES, []),
        agents: readJSON(STORAGE_KEYS.AGENTS, {}),
        payments: readJSON(STORAGE_KEYS.PAYMENTS, []),
        salaryPayments: readJSON(STORAGE_KEYS.SALARY_PAYMENTS, []),
        attendance: readJSON(STORAGE_KEYS.ATTENDANCE, []),
        investments: readJSON(STORAGE_KEYS.INVESTMENTS, []),
        weeklyFundEvents: readJSON(STORAGE_KEYS.WEEKLY_FUND_EVENTS, []),
        weeklyClosings: readJSON(STORAGE_KEYS.WEEKLY_CLOSINGS, [])
      };
      await callCloudApi("sync", payload);
      writeJSON(STORAGE_KEYS.SYNCED_ENTRY_IDS, readJSON(STORAGE_KEYS.ENTRIES, []).map((entry) => entry.id));
      updateCounters();
      localStorage.removeItem(CLOUD_SYNC_PENDING_KEY);
      renderAdminCloudSyncStatus();
      if (!silent) showToast("Data saved to D1 cloud.");
    } catch (error) {
      if (String(error.message || "").toLowerCase().includes("session has expired")) {
        sessionStorage.removeItem(CLOUD_SESSION_KEY);
        localStorage.removeItem(STORAGE_KEYS.CURRENT_STAFF);
        updateAuthUI();
      }
      localStorage.setItem(CLOUD_SYNC_PENDING_KEY, "1");
      renderAdminCloudSyncStatus();
      reportCloudSyncError(error);
      if (!silent) showToast(`Sync failed: ${error.message || String(error)}. It will retry automatically.`, "error");
      throw error;
    } finally {
      if (button && !silent) {
        button.disabled = false;
        button.textContent = "Sync Now";
      }
    }
  }



  async function refreshAdminBackupStatus() {
    const host = document.getElementById("adminBackupStatus");
    if (!host) return;
    host.textContent = "Checking backup status…";
    try {
      const result = await callCloudApi("adminBackupStatus");
      const info = result.data || {};
      host.textContent = info.lastBackupAt
        ? "Last backup: " + formatDateTime(info.lastBackupAt) + (info.fileName ? " · " + info.fileName : "")
        : "No Drive backup has been created yet. Run Backup Now once.";
    } catch (error) {
      host.textContent = "Backup status unavailable: " + (error.message || String(error));
    }
  }

  async function runAdminBackupNow() {
    const button = document.getElementById("runBackupNowBtn");
    const host = document.getElementById("adminBackupStatus");
    if (button) { button.disabled = true; button.textContent = "Backing up…"; }
    if (host) host.textContent = "Creating a secure Drive backup…";
    try {
      const result = await callCloudApi("adminBackupNow");
      const info = result.data || {};
      if (host) host.textContent = "Backup created: " + (info.fileName || "Google Drive backup") + " · " + formatDateTime(info.lastBackupAt);
      showToast("Google Drive backup created successfully.");
    } catch (error) {
      if (host) host.textContent = "Backup failed: " + (error.message || String(error));
      showToast("Backup failed: " + (error.message || String(error)), "error");
    } finally {
      if (button) { button.disabled = false; button.textContent = "Backup Now"; }
    }
  }

  // Server-backed admin logs. Keep report results in memory; never overwrite the live business cache.
  let adminReportLogs={loginActivity:[],auditHistory:[]};
  function renderAdminHistory(kind) {
    if (String(getCurrentStaff()?.role).toUpperCase()!=="ADMIN") return;
    const login=kind==="login", host=document.getElementById(login?"loginActivityResults":"auditHistoryResults");
    const query=(document.getElementById(login?"loginActivitySearch":"auditHistorySearch")?.value||"").trim().toLowerCase();
    if(!host) return;
    const source=adminReportLogs[login?"loginActivity":"auditHistory"];
    const rows=(Array.isArray(source)?source:[]).slice().reverse().filter(r=>JSON.stringify(r).toLowerCase().includes(query));
    host.innerHTML=rows.length?rows.map(r=>'<div class="entry-item"><strong>'+escapeHtml(r.staffName||r.staffId||"—")+' · '+escapeHtml(login?r.status:r.action)+'</strong><div class="entry-meta">'+escapeHtml(r.timestamp||"")+' · '+escapeHtml(r.role||"")+'</div><div>'+escapeHtml(login?[r.mobileNumber,r.device,r.reason].filter(Boolean).join(" · "):[r.recordType,r.recordId,r.customerName,r.associateName,r.summary].filter(Boolean).join(" · "))+'</div></div>').join(""):'<div class="empty-state">No matching activity found.</div>';
  }
  function renderLoginActivityTab(){renderAdminHistory("login");}
  function renderAuditHistoryTab(){renderAdminHistory("audit");}
  async function loadAdminReportLogs(view) {
    if(view==="daily"){renderDailyClosingTab();return;}
    if(String(getCurrentStaff()?.role).toUpperCase()!=="ADMIN")return;
    const host=document.getElementById(view==="audit"?"auditHistoryResults":"loginActivityResults");
    try{
      const response=await callCloudApi("adminReportsLoad");
      const data=response.data||{};
      adminReportLogs={loginActivity:data.loginActivity||[],auditHistory:data.auditHistory||[]};
      renderAdminHistory(view);
    }catch(error){if(host)host.innerHTML='<div class="empty-state">'+escapeHtml(error.message||"Could not load server activity.")+'</div>';showToast(error.message,"error");}
  }
  function downloadCrystalEntryReport(){
    const mode=document.getElementById("crystalReportPeriod").value, today=todayDateKey(), date=new Date(today+"T12:00:00");
    let start=today,end=today;
    if(mode==="weekly"){date.setDate(date.getDate()-(date.getDay()+6)%7);start=dateKeyForDate(date);}
    if(mode==="monthly"){date.setDate(1);start=dateKeyForDate(date);}
    if(mode==="custom"){start=document.getElementById("crystalReportStart").value;end=document.getElementById("crystalReportEnd").value;if(!start||!end||start>end){showToast("Choose valid dates.","error");return;}}
    const records=accountingRecords(start,end),rows=records.entries.slice().sort((a,b)=>String(a.dateKey).localeCompare(String(b.dateKey))),stats=records.statsMap||getAgentStatsMap();
    const pdf=new window.jspdf.jsPDF({orientation:"landscape",unit:"mm",format:"a4"});
    const cash=v=>"Rs. "+(Number(v)||0).toLocaleString("en-IN",{maximumFractionDigits:2});
    const agent=rows.filter(e=>e.type==="agent"), bank=rows.filter(e=>e.type==="bank"), bgl=rows.filter(e=>e.type==="bgl"),expenses=rows.filter(e=>e.type==="expense");
    let y=16;
    const fit=(v,w)=>String(v??"").length>75?pdf.splitTextToSize(String(v??""),w).slice(0,2):pdf.splitTextToSize(String(v??""),w).slice(0,2);
    const header=()=>{
      pdf.setFillColor(19,53,91);pdf.rect(0,0,297,26,"F");pdf.setTextColor(255,255,255);pdf.setFontSize(17);pdf.text("A.S. INFOTECH  |  ENTRY REPORT",10,11);pdf.setFontSize(10);pdf.text(start+" to "+end+"  |  "+rows.length+" records",10,20);pdf.setTextColor(20,45,75);y=36;
    };
    header();
    const sum=(list,key)=>list.reduce((n,e)=>n+(Number(e[key])||0),0);
    pdf.setFontSize(10);pdf.text("Associate: "+agent.length+" | Executed: "+agent.filter(e=>e.status!=="Rejected").length+" | Rejected: "+agent.filter(e=>e.status==="Rejected").length+" | Payable: "+cash(agent.reduce((n,e)=>n+getEntryAmount(e,stats),0)),10,y);y+=7;
    pdf.text("Bank: "+bank.length+" | Amount: "+cash(sum(bank,"amount"))+"   BGL: "+bgl.length+" | Amount: "+cash(sum(bgl,"bglAmount"))+" | Deposit: "+cash(sum(bgl,"bglDeposit"))+" | Due: "+cash(Math.max(0,sum(bgl,"bglAmount")-sum(bgl,"bglDeposit"))),10,y);y+=7;pdf.text("Expenses: "+cash(sum(expenses,"total")),10,y);y+=8;
    const widths=[11,28,22,53,30,38,27,25,33];const x=[10];widths.forEach((w,i)=>x.push(x[i]+w));
    function tableHead(){pdf.setFillColor(22,68,110);pdf.rect(10,y,267,8,"F");pdf.setTextColor(255,255,255);pdf.setFontSize(8);["SL","Date","Type","Customer / Description","Work","Associate","Status","Amount","Bank / Branch"].forEach((v,i)=>pdf.text(v,x[i]+2,y+5));pdf.setTextColor(20,45,75);y+=8;}
    tableHead();
    rows.forEach((e,i)=>{
      if(y+12>198){pdf.addPage();header();tableHead();}
      if(e.type==="agent")pdf.setFillColor(...(e.status==="Rejected"?[255,229,232]:[232,248,239]));else pdf.setFillColor(...(i%2?[244,249,254]:[255,255,255]));
      pdf.rect(10,y,267,12,"F");pdf.setFontSize(8);
      const vals=[i+1,e.dateKey,e.type==="agent"?"Associate":e.type,e.customerName||(e.type==="bgl"?"BGL deposit "+cash(e.bglDeposit):e.type==="expense"?"Expense":"—"),(e.workDetails||[]).join(", "),e.agentName||"",e.status||"",cash(e.type==="expense"?e.total:getEntryAmount(e,stats)),[e.bankName,e.branchName].filter(Boolean).join(" / ")];
      vals.forEach((v,j)=>pdf.text(fit(v,widths[j]-3),x[j]+2,y+4));y+=12;
    });
    pdf.save("AS_Entry_Report_"+start+"_to_"+end+".pdf");
  }

  // ---------- Event Wiring ----------
  document.addEventListener("DOMContentLoaded", () => {
    removeRetiredPlaceholderAssociates();
    document.querySelectorAll("[data-crystal-report]").forEach(b=>b.addEventListener("click",()=>{
      document.querySelectorAll("[data-crystal-report]").forEach(x=>x.classList.toggle("active",x===b));
      document.querySelector("#tabDue .associate-slip-card").classList.toggle("hidden",b.dataset.crystalReport!=="associate");
      document.getElementById("crystalLedger").classList.toggle("hidden",b.dataset.crystalReport!=="ledger");
      document.getElementById("crystalEntryReport").classList.toggle("hidden",b.dataset.crystalReport!=="entry");
      renderDueTab();
    }));
    document.getElementById("crystalLedgerDownload").addEventListener("click",async()=>{try{activeAssociateLedgerKey=document.getElementById("crystalLedgerAssociate").value;await printAssociateLedgerPdf();}catch(error){showToast(error.message,"error");}});
    document.getElementById("crystalReportPeriod").addEventListener("change",e=>document.getElementById("crystalReportDates").classList.toggle("hidden",e.target.value!=="custom"));
    document.getElementById("crystalReportDownload").addEventListener("click",()=>{try{downloadCrystalEntryReport();}catch(error){showToast(error.message,"error");}});
    // Bind ledger controls before optional page initializers.
    document.addEventListener("click", async (event) => {
      const associateButton = event.target.closest("#ledgerAssociateModeBtn");
      const staffButton = event.target.closest("#ledgerStaffModeBtn");
      const pdfButton = event.target.closest("#printLedgerBtn");
      if (associateButton) {
        event.preventDefault();
        document.getElementById("ledgerTypeSelect").value = "agent";
        renderLedgerTab();
      } else if (staffButton) {
        event.preventDefault();
        document.getElementById("ledgerTypeSelect").value = "staff";
        renderLedgerTab();
        try { await refreshCloudSharedData(true); renderLedgerTab(); }
        catch (error) { console.error("Ledger staff refresh failed:", error); }
      } else if (pdfButton) {
        event.preventDefault();
        printAccountingView("ledger");
      }
    }, true);
    document.addEventListener("change", async (event) => {
      if (event.target.matches("#ledgerTypeSelect")) {
        renderLedgerTab();
        if (event.target.value === "staff") {
          try { await refreshCloudSharedData(true); renderLedgerTab(); }
          catch (error) { console.error("Ledger staff refresh failed:", error); }
        }
      } else if (event.target.matches("#ledgerAgentSelect, #ledgerStaffSelect")) {
        renderLedgerTab();
      }
    }, true);
    document.getElementById("refreshBackupStatusBtn")?.addEventListener("click", refreshAdminBackupStatus);
    // Dashboard period tabs use one delegated capture handler so taps keep working
    // even if optional page initialization or nested UI listeners fail later.
    if (!document.documentElement.dataset.dashboardPeriodHandlerBound) {
      document.documentElement.dataset.dashboardPeriodHandlerBound = "1";
      document.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const button = target?.closest("#tabDashboard [data-dashboard-period]");
        if (!button) return;
        const period = button.dataset.dashboardPeriod;
        if (!["today", "weekly", "monthly", "all"].includes(period)) return;
        event.preventDefault();
        event.stopPropagation();
        document.querySelectorAll("#tabDashboard [data-dashboard-period]").forEach((item) => {
          const active = item === button;
          item.classList.toggle("is-active", active);
          item.setAttribute("aria-selected", String(active));
        });
        document.querySelectorAll("#tabDashboard [data-dashboard-panel]").forEach((panel) => {
          panel.classList.toggle("is-active", panel.dataset.dashboardPanel === period);
        });
      }, true);
    }

    document.getElementById("runBackupNowBtn")?.addEventListener("click", runAdminBackupNow);

    let pendingSuriImport = null;
    const suriImportInput = document.getElementById("suriImportJsonInput");
    const suriImportPreview = document.getElementById("suriImportPreview");
    const suriImportButton = document.getElementById("suriImportStartBtn");
    // One-click recovery path: package records already present in this browser.
    if (suriImportButton && !document.getElementById("suriLocalTransferBtn")) {
      const localTransferButton = document.createElement("button");
      localTransferButton.id = "suriLocalTransferBtn";
      localTransferButton.type = "button";
      localTransferButton.className = suriImportButton.className || "btn btn-primary";
      localTransferButton.textContent = "Transfer Existing App Data to Google Sheet";
      localTransferButton.style.marginTop = "10px";
      suriImportButton.insertAdjacentElement("afterend", localTransferButton);
      localTransferButton.addEventListener("click", async () => {
        localTransferButton.disabled = true;
        const originalLabel = localTransferButton.textContent;
        localTransferButton.textContent = "Checking local records…";
        try {
          const localEntries = readJSON(STORAGE_KEYS.ENTRIES, []);
          // Recover the Associate master list from the 1,194 historical Associate entries.
          // The deleted local Associate-rate master is not required for this verified Suri transfer.
          if (!Array.isArray(localEntries) || localEntries.length !== 1293) {
            throw new Error("এই ব্রাউজারে ১,২৯৩টি সম্পূর্ণ Entry নেই। পাওয়া গেছে: " + (Array.isArray(localEntries) ? localEntries.length : 0) + "।");
          }
          const counts = { agent: 0, bank: 0, bgl: 0 };
          const seen = new Set();
          const entries = localEntries.map((entry) => {
            if (!entry || !entry.id || seen.has(String(entry.id))) throw new Error("Entry ID অনুপস্থিত বা duplicate—transfer বন্ধ করা হয়েছে।");
            seen.add(String(entry.id));
            const type = String(entry.type || "").toLowerCase();
            if (!Object.prototype.hasOwnProperty.call(counts, type)) throw new Error("Entry type যাচাই করা যায়নি—transfer বন্ধ।");
            counts[type]++;
            if (String(entry.bankName || "").trim() !== "UNION BANK OF INDIA" ||
                String(entry.branchName || "").trim() !== "SURI BRANCH") {
              throw new Error("সব Entry-তে UNION BANK OF INDIA / SURI BRANCH নিশ্চিত নয়—কোনো ডেটা পাঠানো হয়নি।");
            }
            return entry;
          });
          if (counts.agent !== 1194 || counts.bank !== 56 || counts.bgl !== 43) {
            throw new Error("Entry breakdown মেলেনি: Agent " + counts.agent + ", Bank " + counts.bank + ", BGL " + counts.bgl + "।");
          }
          const associateNames = [...new Set(entries
            .filter((entry) => String(entry.type || "").toLowerCase() === "agent")
            .map((entry) => String(entry.agentName || entry.associateName || "").trim())
            .filter(Boolean))].sort((a, b) => a.localeCompare(b));
          const associates = associateNames.map((name) => {
            const normalized = normalizeKey(name).replace(/[^a-z0-9]/g, "");
            const rate = normalized === "pranab" ? 230 : normalized === "munnap" ? 200 : 250;
            return { name, rate };
          });
          if (associates.length !== 31) throw new Error("১,১৯৪টি Associate Entry থেকে ৩১টি আলাদা Associate নাম পাওয়া যায়নি। পাওয়া গেছে: " + associates.length + "।");
          const confirmed = window.confirm("১,২৯৩টি local Entry এবং ৩১টি Associate rate যাচাই হয়েছে। প্রথমে বর্তমান Cloud data backup নিয়ে তারপর Google Sheet-এ পাঠানো হবে। এগোবেন?");
          if (!confirmed) return;
          localTransferButton.textContent = "Creating cloud backup…";
          await callCloudApi("adminBackupNow");
          localTransferButton.textContent = "Transferring 1,293 records…";
          await callCloudApi("adminImportSuriDataset", {
            recordCount: 1293, bankName: "UNION BANK OF INDIA", branchName: "SURI BRANCH",
            entries, associates
          });
          const cloud = await callCloudApi("adminLoad");
          const data = cloud.data || {};
          const importedEntries = Array.isArray(data.entries) ? data.entries : [];
          const importedAssociates = data.agents && typeof data.agents === "object" ? Object.keys(data.agents) : [];
          if (importedEntries.length !== 1293 || importedAssociates.length !== 31) {
            throw new Error("Cloud verification failed: " + importedEntries.length + " entries, " + importedAssociates.length + " associates.");
          }
          applyingCloudData = true;
          try {
            writeJSON(STORAGE_KEYS.STAFF, data.staff || []);
            writeJSON(STORAGE_KEYS.ENTRIES, importedEntries);
            writeJSON(STORAGE_KEYS.AGENTS, data.agents || {});
            writeJSON(STORAGE_KEYS.PAYMENTS, data.payments || []);
            writeJSON(STORAGE_KEYS.SALARY_PAYMENTS, data.salaryPayments || []);
            writeJSON(STORAGE_KEYS.ATTENDANCE, data.attendance || []);
          } finally { applyingCloudData = false; }
          writeJSON(STORAGE_KEYS.SYNCED_ENTRY_IDS, importedEntries.map(item => String(item.id || "")).filter(Boolean));
          localStorage.removeItem(CLOUD_SYNC_PENDING_KEY);
          if (suriImportPreview) suriImportPreview.textContent = "SUCCESS: Cloud verification confirms 1,293 entries (1,194 Agent, 56 Bank, 43 BGL) and 31 Associates.";
          localTransferButton.textContent = "Transfer Successful · 1,293 Records";
          showToast("1,293 records verified in cloud.", "success");
          refreshAllViews();
        } catch (error) {
          if (suriImportPreview) suriImportPreview.textContent = "Transfer stopped: " + (error.message || String(error));
          localTransferButton.disabled = false;
          localTransferButton.textContent = originalLabel;
          showToast("Transfer not completed: " + (error.message || String(error)), "error");
        }
      });
    }
    suriImportInput?.addEventListener("change", async () => {
      pendingSuriImport = null;
      if (suriImportButton) suriImportButton.disabled = true;
      const file = suriImportInput.files && suriImportInput.files[0];
      if (!file) { if (suriImportPreview) suriImportPreview.textContent = "No dataset selected."; return; }
      try {
        const parsed = JSON.parse(await file.text());
        const types = { agent: 0, bank: 0, bgl: 0 };
        (Array.isArray(parsed.entries) ? parsed.entries : []).forEach(item => { if (Object.prototype.hasOwnProperty.call(types, item.type)) types[item.type]++; });
        const valid = Number(parsed.recordCount) === 1293 && parsed.entries?.length === 1293 &&
          parsed.associates?.length === 31 && parsed.bankName === "UNION BANK OF INDIA" &&
          parsed.branchName === "SURI BRANCH" && types.agent === 1194 && types.bank === 56 && types.bgl === 43;
        if (!valid) throw new Error("This file does not match the verified 1,293-entry Suri dataset.");
        pendingSuriImport = parsed;
        if (suriImportPreview) suriImportPreview.textContent = "Verified preview: 1,293 entries (1,194 Associate · 56 Bank · 43 BGL) and 31 Associate names/rates. Ready for Admin import.";
        if (suriImportButton) suriImportButton.disabled = false;
      } catch (error) {
        if (suriImportPreview) suriImportPreview.textContent = "File validation failed: " + (error.message || String(error));
      }
    });
    suriImportButton?.addEventListener("click", async () => {
      if (!pendingSuriImport) return;
      const ok = window.confirm("FINAL CONFIRMATION: This will permanently replace the current test entries with 1,293 verified Suri Branch entries and update 31 Associate rates. Staff accounts, payments, salary payments, attendance, and Admin credentials will be preserved. No backup will be created. Continue?");
      if (!ok) return;
      suriImportButton.disabled = true;
      suriImportButton.textContent = "Importing…";
      if (suriImportPreview) suriImportPreview.textContent = "Replacing test entries with validated historical records…";
      try {
        await callCloudApi("adminImportSuriDataset", pendingSuriImport);
        const cloud = await callCloudApi("adminLoad");
        const data = cloud.data || {};
        const importedEntries = Array.isArray(data.entries) ? data.entries : [];
        const importedAssociates = data.agents && typeof data.agents === "object" ? Object.keys(data.agents) : [];
        if (importedEntries.length !== 1293 || importedAssociates.length !== 31) {
          throw new Error("Import request completed, but cloud verification found " + importedEntries.length + " entries and " + importedAssociates.length + " Associates. Expected 1,293 entries and 31 Associates. Please check the D1 migration service before retrying.");
        }
        writeJSON(STORAGE_KEYS.STAFF, data.staff || []);
        writeJSON(STORAGE_KEYS.ENTRIES, importedEntries);
        writeJSON(STORAGE_KEYS.AGENTS, data.agents || {});
        writeJSON(STORAGE_KEYS.PAYMENTS, data.payments || []);
        writeJSON(STORAGE_KEYS.SALARY_PAYMENTS, data.salaryPayments || []);
        writeJSON(STORAGE_KEYS.ATTENDANCE, data.attendance || []);
        localStorage.removeItem("as_deleted_associate_keys");
        writeJSON(STORAGE_KEYS.SYNCED_ENTRY_IDS, importedEntries.map(item => String(item.id || "")).filter(Boolean));
        localStorage.removeItem(CLOUD_SYNC_PENDING_KEY);
        pendingSuriImport = null;
        suriImportInput.value = "";
        if (suriImportPreview) suriImportPreview.textContent = "Import successful. " + importedEntries.length + " historical entries and " + importedAssociates.length + " Associates loaded. Existing staff accounts, payments, salary payments, and attendance were preserved.";
        refreshAllViews();
        showToast("Suri Branch data imported successfully.");
      } catch (error) {
        if (suriImportPreview) suriImportPreview.textContent = "Import failed: " + (error.message || String(error));
        showToast("Import failed: " + (error.message || String(error)), "error");
      } finally {
        suriImportButton.disabled = !pendingSuriImport;
        suriImportButton.textContent = "Validate & Import 1,293 Entries";
      }
    });


    // Bind Payment submit first, before any optional page setup can interrupt initialization.
    const paymentForm = document.getElementById("paymentForm");
    if (paymentForm && paymentForm.dataset.submitBound !== "1") {
      paymentForm.dataset.submitBound = "1";
      paymentForm.addEventListener("submit", handlePaymentSubmit);
    }
    const paymentHistory = document.getElementById("paymentHistoryList");
    if (paymentHistory && paymentHistory.dataset.adminActionsBound !== "1") {
      paymentHistory.dataset.adminActionsBound = "1";
      paymentHistory.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const editButton = target.closest("[data-admin-edit-payment]");
        if (editButton) {
          event.preventDefault();
          editPaymentRecord(editButton.getAttribute("data-admin-edit-payment"));
        }
      });
    }

    // Capture Associate actions at document level so nested modal layers cannot swallow taps.
    document.addEventListener("click", (e) => {
      const clicked = e.target instanceof Element ? e.target : null;
      if (!clicked) return;
      const addButton = clicked.closest("#adminPanelModal [data-add-agent]");
      const deleteTestButton = clicked.closest("#adminPanelModal [data-delete-test-associate]");
      const rateButton = clicked.closest("#adminPanelModal [data-save-rate]");
      if (!addButton && !deleteTestButton && !rateButton) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      if (addButton) {
        if (!adminUnlocked) { showToast("Unlock Admin before adding an associate.", "error"); return; }
        const nameInput = document.querySelector("#adminPanelModal [data-new-agent-name]");
        const rateInput = document.querySelector("#adminPanelModal [data-new-agent-rate]");
        const name = String(nameInput ? nameInput.value : "").trim();
        const rate = Number(rateInput ? rateInput.value : 0);
        if (!name) { showToast("Please enter Associate Name.", "error"); return; }
        if (!Number.isFinite(rate) || rate < 0) { showToast("Enter a valid rate (>= 0).", "error"); return; }
        const key = normalizeKey(name);
        const agents = readJSON(STORAGE_KEYS.AGENTS, {});
        if (Object.values(agents).some(agent => agent && normalizeKey(agent.name) === key)) {
          showToast("This Associate already exists.", "error"); return;
        }
        agents[key] = { name, rate, testOnly: false };
        const deletedKeys = readJSON("as_deleted_associate_keys", []).filter(item => normalizeKey(item) !== key);
        writeJSON("as_deleted_associate_keys", deletedKeys);
        writeJSON(STORAGE_KEYS.AGENTS, agents);
        queueCloudAutoSync(300);
        showToast("Associate added: " + name);
        renderAdminAgentRatesTab();
        refreshAllViews();
        return;
      }

      if (deleteTestButton) {
        if (!adminUnlocked) { showToast("Unlock Admin before deleting the test associate.", "error"); return; }
        const key = deleteTestButton.getAttribute("data-delete-test-associate");
        const agents = readJSON(STORAGE_KEYS.AGENTS, {});
        const agent = agents[key];
        if (!agent || agent.testOnly === false) {
          showToast("Only associates created before real operations began can be deleted.", "error"); return;
        }
        if (!window.confirm('Delete test associate "' + agent.name + '" and its test entries and payments? This cannot be undone.')) return;
        writeJSON(STORAGE_KEYS.ENTRIES, readJSON(STORAGE_KEYS.ENTRIES, []).filter(entry =>
          !(entry && entry.type === "agent" && normalizeKey(entry.agentName) === key)
        ));
        writeJSON(STORAGE_KEYS.PAYMENTS, readJSON(STORAGE_KEYS.PAYMENTS, []).filter(payment =>
          normalizeKey(payment && (payment.agentKey || payment.agentName)) !== key
        ));
        const deletedKeys = new Set(readJSON("as_deleted_associate_keys", []));
        deletedKeys.add(key);
        writeJSON("as_deleted_associate_keys", Array.from(deletedKeys));
        delete agents[key];
        writeJSON(STORAGE_KEYS.AGENTS, agents);
        populateAgentDatalist();
        queueCloudAutoSync(300);
        renderAdminAgentRatesTab();
        refreshAllViews();
        showToast("Test associate and its test records deleted.");
        return;
      }

      if (rateButton) {
        if (!adminUnlocked) { showToast("Unlock Admin before changing associate rates.", "error"); return; }
        const key = rateButton.getAttribute("data-save-rate");
        const input = document.querySelector('#adminPanelModal [data-rate-input="' + CSS.escape(key) + '"]');
        const rate = Number(input ? input.value : 0);
        if (!Number.isFinite(rate) || rate < 0) { showToast("Enter a valid rate (>= 0).", "error"); return; }
        const agents = readJSON(STORAGE_KEYS.AGENTS, {});
        if (!agents[key]) { showToast("Associate not found.", "error"); return; }
        agents[key].rate = rate;
        writeJSON(STORAGE_KEYS.AGENTS, agents);
        queueCloudAutoSync(300);
        showToast("Rate updated for " + agents[key].name + ": " + formatMoney(rate));
        renderAdminAgentRatesTab();
        refreshAllViews();
      }
    }, true);
    // Bind primary navigation before optional page widgets initialize.
    document.querySelectorAll(".nav-item").forEach((btn) => {
      if (btn.dataset.navBound === "1") return;
      btn.dataset.navBound = "1";
      btn.addEventListener("click", () => switchMainTab(btn.dataset.tab));
    });
    document.querySelectorAll("[data-entry-type]").forEach((btn) => {
      if (btn.dataset.entryBound === "1") return;
      btn.dataset.entryBound = "1";
      btn.addEventListener("click", () => switchEntryMode(btn.dataset.entryType));
    });
    document.querySelectorAll("[data-entry-back]").forEach((btn) => {
      if (btn.dataset.entryBackBound === "1") return;
      btn.dataset.entryBackBound = "1";
      btn.addEventListener("click", () => switchEntryMode(null));
    });
    // Staff actions are bound first so an unrelated widget error cannot disable them.
    const staffForm = document.getElementById("adminStaffForm");
    if (staffForm) staffForm.addEventListener("submit", handleAdminStaffSubmit);
    document.getElementById("staffAddTabBtn")?.addEventListener("click", () => {resetStaffForm();switchStaffManagementView("add");});
    document.getElementById("staffManageTabBtn")?.addEventListener("click", () => switchStaffManagementView("manage"));
    document.getElementById("staffAddBackBtn")?.addEventListener("click", () => switchStaffManagementView("home"));
    document.getElementById("staffManageBackBtn")?.addEventListener("click", () => switchStaffManagementView("home"));
    const staffListContainer = document.getElementById("adminStaffList");
    if (staffListContainer) {
      document.getElementById("adminStaffList").addEventListener("click", async (e) => {
        const target = e.target.closest("[data-edit-staff], [data-set-staff-pin], [data-toggle-staff], [data-del-staff], [data-restore-staff], [data-permanent-delete-staff]");
        if (!target) return;
        const editId = target.getAttribute("data-edit-staff");
        const setPinId = target.getAttribute("data-set-staff-pin");
        const toggleId = target.getAttribute("data-toggle-staff");
        const delId = target.getAttribute("data-del-staff");
        const restoreId = target.getAttribute("data-restore-staff");
        const permanentDeleteId = target.getAttribute("data-permanent-delete-staff");
  
        if (setPinId) {
          const pin = window.prompt("Set a new 4-digit PIN for this Staff member. Do not share it in chat.");
          if (pin === null) return;
          if (!/^[0-9]{4}$/.test(pin)) { showToast("PIN must contain exactly 4 digits.", "error"); return; }
          try {
            const result = await callCloudApi("setStaffPin", { staffId: setPinId, pin });
            showToast(result.message || "Staff PIN updated successfully.");
          } catch (error) { showToast(error.message || "Could not update Staff PIN.", "error"); }
        } else if (editId) {
          const staffList = readJSON(STORAGE_KEYS.STAFF, []);
          const s = staffList.find((x) => normalizeKey(x.id) === normalizeKey(editId));
          if (!s) return;
          document.getElementById("editStaffOriginalId").value = s.id;
          document.getElementById("staffCustomIdInput").value = s.customId || (String(s.name || "").replace(/[^a-zA-Z0-9]/g, "") + "67");
          document.getElementById("staffNameInput").value = s.name;
          document.getElementById("staffMobileNumberInput").value = s.mobileNumber || s.id;
          document.getElementById("staffBankNameInput").value = s.bankName || s.bank || "";
          document.getElementById("staffBranchNameInput").value = s.branchName || s.branch || "";
          document.getElementById("staffSalaryRateInput").value = s.salaryDailyRate ?? ((Number(s.salaryMonthly) || 0) / 30);
          document.getElementById("staffStatusSelect").value = s.status || "Active";
          document.getElementById("staffRoleSelect").value = "STAFF";
          document.getElementById("staffPhotoInput").value = "";
          document.getElementById("staffPhotoData").value = s.photo || "";
          const preview = document.getElementById("staffPhotoPreview");
          preview.src = s.photo || "";
          preview.classList.toggle("hidden", !s.photo);
          document.getElementById("staffPhotoHint").textContent = s.photo
            ? "Current photo is saved. Choose another image to replace it."
            : "A compressed photo is saved with the staff profile.";
          document.getElementById("staffBranchFields").classList.remove("hidden");
          document.getElementById("staffPinFields").classList.remove("hidden");
          document.getElementById("staffAppPin").value="";
          document.getElementById("staffAppPin").placeholder="Leave blank to keep current PIN";
          document.getElementById("staffAppPin").required=false;
          document.getElementById("staffFormHeading").textContent = `Edit Staff (${s.mobileNumber || s.id})`;
          document.getElementById("saveStaffBtn").textContent = "Update Staff";
          document.getElementById("cancelEditStaffBtn").classList.remove("hidden");
          switchStaffManagementView("add");
        } else if (toggleId) {
          const staffList = readJSON(STORAGE_KEYS.STAFF, []);
          const idx = staffList.findIndex((x) => normalizeKey(x.id) === normalizeKey(toggleId));
          if (idx === -1) return;
          const newStatus = (staffList[idx].status === "Blocked" || staffList[idx].status === "Inactive") ? "Active" : "Inactive";
          staffList[idx].status = newStatus;
          writeJSON(STORAGE_KEYS.STAFF, staffList);
          updateAuthUI();
          renderAdminStaffList();
          showToast(`Staff ${staffList[idx].name} is now ${newStatus}.`);
        } else if (delId) {
          const staffToArchive = readJSON(STORAGE_KEYS.STAFF, []).find((x) => normalizeKey(x.id) === normalizeKey(delId));
          if (!staffToArchive) return;
          openConfirm(`Archive staff "${staffToArchive.name}"? Their login will be disabled, but all past entries, salary records and payment history will be preserved.`, () => {
            const staffList = readJSON(STORAGE_KEYS.STAFF, []);
            const idx = staffList.findIndex((x) => normalizeKey(x.id) === normalizeKey(delId));
            if (idx === -1) return;
            staffList[idx].status = "Deleted";
            staffList[idx].archivedAt = new Date().toISOString();
            writeJSON(STORAGE_KEYS.STAFF, staffList);
            if (normalizeKey(document.getElementById("editStaffOriginalId").value) === normalizeKey(delId)) resetStaffForm();
            updateAuthUI();
            renderAdminStaffList();
            refreshAllViews();
            queueCloudAutoSync(700);
            showToast(`Staff "${staffToArchive.name}" deleted from active staff. Past entries and salary history are preserved.`);
          });
        } else if (restoreId) {
          const staffList = readJSON(STORAGE_KEYS.STAFF, []);
          const idx = staffList.findIndex((x) => normalizeKey(x.id) === normalizeKey(restoreId));
          if (idx === -1) return;
          staffList[idx].status = "Active";
          delete staffList[idx].archivedAt;
          writeJSON(STORAGE_KEYS.STAFF, staffList);
          renderAdminStaffList();
          refreshAllViews();
          queueCloudAutoSync(700);
          showToast(`Staff "${staffList[idx].name}" restored.`);
        } else if (permanentDeleteId) {
          const archivedStaff = readJSON(STORAGE_KEYS.STAFF, []).find((x) => normalizeKey(x.id) === normalizeKey(permanentDeleteId));
          if (!archivedStaff || archivedStaff.status !== "Deleted") { showToast("Only archived staff can be permanently deleted.", "error"); return; }
          openConfirm(`Permanently delete "${archivedStaff.name}"? This removes only the staff profile. Past entries, attendance and salary history will remain saved, but cannot be restored to a staff profile.`, () => {
            const staffList = readJSON(STORAGE_KEYS.STAFF, []);
            const nextStaffList = staffList.filter((x) => normalizeKey(x.id) !== normalizeKey(permanentDeleteId));
            if (nextStaffList.length === staffList.length) return;
            writeJSON(STORAGE_KEYS.STAFF, nextStaffList);
            if (normalizeKey(document.getElementById("editStaffOriginalId").value) === normalizeKey(permanentDeleteId)) resetStaffForm();
            renderAdminStaffList();
            renderStaffSalaryTab();
            refreshAllViews();
            queueCloudAutoSync(700);
            showToast(`"${archivedStaff.name}" permanently deleted. Historical records were kept.`);
          });
        }
      });
    }
    // Custom report period dropdown and download.
    const reportPeriod = document.getElementById("customReportPeriod");
    const reportDateMode = document.getElementById("customReportDateMode");
    reportPeriod.value = "today";
    reportDateMode.value = "today";
    reportPeriod.addEventListener("change", () => {
      reportDateMode.value = reportPeriod.value;
      renderCustomReportAssociateDetails();
    });
    document.getElementById("customReportDownloadBtn").addEventListener("click", () => exportCustomAssociateStylePng());
    document.getElementById("customReportAssociateSelect").addEventListener("change", renderCustomReportAssociateDetails);
    populateCustomReportAssociateSelect();
    renderCustomReportAssociateDetails();
    initDefaults();
    populateAccountingPeriodSelectors();
    if (!sessionStorage.getItem(CLOUD_SESSION_KEY)) {
      localStorage.removeItem(STORAGE_KEYS.CURRENT_STAFF);
    }
    document.querySelectorAll(".nav-item").forEach((btn) => btn.classList.toggle("active", btn.dataset.tab === "entry"));
    updateAuthUI();
    // Restore the Admin-only workspace after a page refresh when the cloud session is still valid.
    const startupProfile = getCurrentStaff();
    if (startupProfile && startupProfile.role === "ADMIN" && sessionStorage.getItem(CLOUD_SESSION_KEY)) {
      adminUnlocked = true;
      adminSessionPin = "SESSION";
      document.getElementById("staffWelcomeScreen")?.classList.add("hidden");
      document.querySelectorAll("#mainApp .tab-panel").forEach(panel => panel.classList.add("hidden"));
      document.getElementById("tabDashboard")?.classList.add("hidden");
      document.getElementById("bottomNav")?.classList.add("hidden");
      document.getElementById("adminStartChoiceModal")?.classList.add("hidden");
      document.getElementById("adminPanelModal")?.classList.remove("hidden");
      showAdminHome();
    }
    // Resume any offline changes as soon as the connection returns.
    window.addEventListener("online", () => {
      if (localStorage.getItem(CLOUD_SYNC_PENDING_KEY)) queueCloudAutoSync(300);
    });
    window.setInterval(() => {
      if (localStorage.getItem(CLOUD_SYNC_PENDING_KEY) && navigator.onLine) queueCloudAutoSync(300);
    }, 20000);

    // Automatic two-way shared-data refresh for Admin and every Staff device.
    if (sessionStorage.getItem(CLOUD_SESSION_KEY)) {
      window.setTimeout(() => {
        refreshCloudSharedData(true);
        refreshCloudAgents(true);
      }, 500);
    }

    // Keep background checks infrequent; writes still sync immediately.
    // The shared refresh already includes Associate data, so avoid a second full read.
    window.setInterval(() => {
      if (!document.hidden && sessionStorage.getItem(CLOUD_SESSION_KEY)) {
        refreshCloudSharedData();
      }
    }, 300000);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        refreshCloudSharedData();
        refreshCloudAgents();
      }
    });

    window.addEventListener("focus", () => {
      refreshCloudSharedData();
      refreshCloudAgents();
    });

    const agentNameInput = document.getElementById("agentNameInput");
    const agentSuggestionBox = document.getElementById("agentNameSuggestions");
    if (agentNameInput) {
      agentNameInput.addEventListener("focus", () => refreshCloudAgents(true));
      agentNameInput.addEventListener("input", () => populateAgentDatalist());
      agentNameInput.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && agentSuggestionBox) agentSuggestionBox.classList.add("hidden");
      });
    }
    if (agentSuggestionBox) {
      agentSuggestionBox.addEventListener("click", (event) => {
        const item = event.target.closest("[data-associate-name]");
        const isNew = event.target.closest("[data-associate-new]");
        if (item && agentNameInput) {
          agentNameInput.value = item.dataset.associateName || "";
          agentSuggestionBox.classList.add("hidden");
        } else if (isNew && agentNameInput) {
          agentNameInput.value = String(agentNameInput.value || "").trim();
          agentSuggestionBox.classList.add("hidden");
          agentNameInput.focus();
        }
      });
    }
    document.addEventListener("click", (event) => {
      if (!event.target.closest(".associate-name-group") && agentSuggestionBox) agentSuggestionBox.classList.add("hidden");
    });
    let keyboardViewportHeight = 0;
    const editableFieldSelector = 'input:not([type="file"]), textarea, select';
    const updateKeyboardLayout = () => {
      const currentHeight = window.visualViewport?.height || window.innerHeight;
      const hasEditableFocus = document.activeElement?.matches(editableFieldSelector);
      if (!hasEditableFocus) {
        document.body.classList.remove("keyboard-open");
        keyboardViewportHeight = currentHeight;
        return;
      }

      if (keyboardViewportHeight && currentHeight < keyboardViewportHeight - 80) {
        document.body.classList.add("keyboard-open");
      } else if (keyboardViewportHeight && currentHeight >= keyboardViewportHeight - 80) {
        document.body.classList.remove("keyboard-open");
        keyboardViewportHeight = currentHeight;
      }
    };

    document.addEventListener("focusin", (event) => {
      if (!event.target.matches(editableFieldSelector)) return;
      if (!document.body.classList.contains("keyboard-open")) {
        keyboardViewportHeight = window.visualViewport?.height || window.innerHeight;
      }
      document.body.classList.add("keyboard-open");
    });
    document.addEventListener("focusout", () => {
      window.setTimeout(updateKeyboardLayout, 0);
    });
    window.visualViewport?.addEventListener("resize", updateKeyboardLayout);
    window.addEventListener("resize", updateKeyboardLayout);

    const pinField = document.getElementById("loginPin");
    pinField?.addEventListener("input", () => {
      pinField.value = pinField.value.replace(/\\D/g, "").slice(0, 4);
    });
    document.getElementById("loginForm").addEventListener("submit", handleLogin);
    const adminPrimaryNav = document.getElementById("adminPrimaryNav");
    const adminPanelOverlay = document.getElementById("adminPanelModal");
    if (adminPrimaryNav && adminPanelOverlay && adminPrimaryNav.parentElement !== adminPanelOverlay) {
      adminPanelOverlay.appendChild(adminPrimaryNav);
    }
    document.querySelectorAll("#adminPrimaryNav [data-admingroup]").forEach((button) => {
      button.addEventListener("click", () => switchAdminGroup(button.dataset.admingroup));
    });
    document.getElementById("adminSubNav")?.addEventListener("click", event => {
      const button = event.target.closest("[data-admin-subtab]");
      if (button) switchAdminSubTab(button.dataset.adminSubtab);
    });
    function openAdminCombinedLog(kind) {
      const root = document.getElementById("adminTabSettings");
      const host = document.getElementById("adminSettingsLogsHost");
      const panel = root?.querySelector('[data-settings-panel="' + kind + '"]');
      if (!root || !host || !panel) return;
      root.querySelectorAll("[data-settings-log]").forEach(btn => btn.classList.toggle("active", btn.dataset.settingsLog === kind));
      host.appendChild(panel);
      panel.classList.remove("hidden");
      root.querySelectorAll('[data-settings-panel="login"],[data-settings-panel="audit"]').forEach(other => {
        if (other !== panel) other.classList.add("hidden");
      });
      switchSettingsHistory(kind);
    }
    document.getElementById("adminTabSettings")?.addEventListener("click", event => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const openButton = target.closest("[data-settings-open]");
      const backButton = target.closest("[data-settings-back]");
      const staffButton = target.closest("[data-settings-open-staff-management]");
      const logButton = target.closest("[data-settings-log]");
      const root = document.getElementById("adminTabSettings");
      const showPanel = (name) => {
        root.querySelectorAll("[data-settings-panel]").forEach(panel => panel.classList.toggle("hidden", panel.dataset.settingsPanel !== name));
        root.querySelector(".settings-launch-grid")?.classList.toggle("hidden", Boolean(name));
      };
      if (backButton) { event.preventDefault(); showPanel(""); return; }
      if (logButton) { event.preventDefault(); openAdminCombinedLog(logButton.dataset.settingsLog); return; }
      if (staffButton) { event.preventDefault(); switchAdminTab("management"); return; }
      if (openButton) {
        event.preventDefault();
        const name = openButton.dataset.settingsOpen;
        if (!["backup","cloud","login","audit","performance","health","d1","logs"].includes(name)) return;
        showPanel(name);
        if (name === "logs") openAdminCombinedLog("login");
        if (name === "backup") refreshAdminBackupStatus();
        if (name === "cloud") renderAdminCloudSyncStatus();
        if (name === "login" || name === "audit") switchSettingsHistory(name);
        if (name === "performance") renderPerformanceMonitor();
        if (name === "health") generateSystemHealthReport();
      }
    });
    document.getElementById("runD1ReadinessBtn")?.addEventListener("click", async () => {
      const button = document.getElementById("runD1ReadinessBtn");
      const output = document.getElementById("d1ReadinessResult");
      const current = getCurrentStaff();
      if (!current || String(current.role || "").toUpperCase() !== "ADMIN" || !sessionStorage.getItem(CLOUD_SESSION_KEY)) {
        if (output) output.textContent = "Admin session required. Please log in again as Admin.";
        return;
      }
      if (button) { button.disabled = true; button.textContent = "Checking…"; }
      if (output) output.textContent = "Running read-only D1 verification. Please wait…";
      try {
        const response = await callCloudApi("adminD1PrimaryReadiness", null);
        const report = response.data || {};
        const checks = report.collectionChecks || {};
        const rows = Object.keys(checks).map(name => {
          const item = checks[name] || {};
          return name + ": Sheets " + Number(item.source || 0) + " / D1 " + Number(item.d1 || 0) + " — " + (item.matches ? "MATCH" : "MISMATCH");
        });
        const safety = report.safetyChecks || {};
        const lines = [
          report.readyForCutoverReview ? "RESULT: READY FOR CUTOVER REVIEW" : "RESULT: NOT READY — KEEP CURRENT BACKEND",
          "Entries preserved (1,322): " + (report.entryCountPreserved ? "PASS" : "FAIL"),
          ...rows,
          "Entries contain no slipData: " + (safety.entriesWithoutSlipData ? "PASS" : "FAIL"),
          "Staff records contain no credential fields: " + (safety.staffWithoutCredentialFields ? "PASS" : "FAIL"),
          "Agent records contain no agentKey: " + (safety.agentsWithoutAgentKey ? "PASS" : "FAIL"),
          "Google Sheets changed: " + (report.sourceSheetChanged ? "YES" : "NO"),
          "D1 changed: " + (report.d1Changed ? "YES" : "NO"),
          "D1 Primary enabled: " + (report.d1PrimaryEnabled ? "YES" : "NO"),
          report.note || ""
        ];
        if (output) output.textContent = lines.join(" | ");
      } catch (error) {
        if (output) output.textContent = "CHECK FAILED: " + String(error && error.message || error);
      } finally {
        if (button) { button.disabled = false; button.textContent = "Run D1 Readiness Check"; }
      }
    });
    document.getElementById("refreshPerformanceBtn")?.addEventListener("click", renderPerformanceMonitor);
    if (!window.__asHealthReportClickBound) {
      window.__asHealthReportClickBound = true;
      document.addEventListener("click", event => {
        const button = event.target instanceof Element ? event.target.closest("#refreshSystemHealthBtn") : null;
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        const overall = document.getElementById("systemHealthOverall");
        const checks = document.getElementById("systemHealthChecks");
        if (overall) { overall.className = "system-health-overall health-pending"; overall.textContent = "Checking system…"; }
        if (checks) checks.textContent = "Running diagnostics…";
        generateSystemHealthReport().catch(error => {
          if (overall) { overall.className = "system-health-overall health-warn"; overall.textContent = "REPORT FAILED"; }
          if (checks) checks.textContent = "Report error: " + String(error && error.message || error);
        });
      }, true);
    }
    document.getElementById("refreshSystemHealthBtn")?.addEventListener("click", generateSystemHealthReport);
    if (!window.__asPerfMonBound) {
      window.__asPerfMonBound = true;
      window.addEventListener("error", event => recordPerfError(event.message, event.filename));
      window.addEventListener("unhandledrejection", event => recordPerfError(event.reason && event.reason.message || event.reason, "Promise rejection"));
      document.addEventListener("click", event => {
        const button=event.target instanceof Element?event.target.closest("#bottomNav [data-tab]"):null;
        if(!button)return;
        const page=button.dataset.tab, started=performance.now();
        requestAnimationFrame(()=>requestAnimationFrame(()=>recordPerfPage(page,performance.now()-started)));
      },true);
    }
    document.getElementById("clearPerformanceHistoryBtn")?.addEventListener("click", () => {
      try { localStorage.removeItem(PERFORMANCE_STORAGE_KEY); } catch (_error) {}
      performanceSession.history = [];
      renderPerformanceMonitor();
      showToast("Local performance history cleared.");
    });

    document.getElementById("adminStartPanelBtn").addEventListener("click", () => {
      document.getElementById("adminStartChoiceModal").classList.add("hidden");
      document.getElementById("adminPanelModal").classList.remove("hidden");
      showAdminHome();
    });
    document.getElementById("brandAction").addEventListener("click", () => {
      const current = getCurrentStaff();
      if (current && current.role === "ADMIN" && sessionStorage.getItem(CLOUD_SESSION_KEY)) {
        adminUnlocked = true;
        adminSessionPin = "SESSION";
        document.getElementById("adminPanelModal").classList.remove("hidden");
        showAdminHome();
      }
    });
    document.getElementById("staffProfile").addEventListener("click", (event) => {
      if (event.target.closest("#accountMenu")) return;
      if (event.target.closest("#operatorLogoutAction")) return;
      const menu = document.getElementById("accountMenu");
      const opening = menu.classList.contains("hidden");
      menu.classList.toggle("hidden", !opening);
      document.getElementById("operatorLogoutAction").setAttribute("aria-expanded", String(opening));
    });
    document.getElementById("operatorLogoutAction").addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const menu = document.getElementById("accountMenu");
      const opening = menu.classList.contains("hidden");
      menu.classList.toggle("hidden", !opening);
      event.currentTarget.setAttribute("aria-expanded", String(opening));
    });
    document.getElementById("accountMenuLogout").addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const menu = document.getElementById("accountMenu");
      menu.classList.add("hidden");
      document.getElementById("operatorLogoutAction").setAttribute("aria-expanded", "false");
      handleLogout();
    });
    document.addEventListener("click", (event) => {
      const menu = document.getElementById("accountMenu");
      if (!menu.contains(event.target) && !document.getElementById("staffProfile").contains(event.target)) {
        menu.classList.add("hidden");
        document.getElementById("operatorLogoutAction").setAttribute("aria-expanded", "false");
      }
    });
    document.getElementById("syncNowBtn").addEventListener("click", syncAppData);
    // Capture Cloud Sync dashboard clicks before nested admin-panel handlers can swallow them.
    if (!window.__asAdminCloudSyncCaptureBound) {
      window.__asAdminCloudSyncCaptureBound = true;
      document.addEventListener("click", async (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const button = target && target.closest("#adminSyncDashboardBtn");
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (button.disabled) return;
        const status = document.getElementById("adminSyncDashboardStatus");
        button.disabled = true;
        button.textContent = "Syncing…";
        if (status) status.innerHTML = '<div class="cloud-sync-progress">Syncing data to cloud…</div>';
        try {
          await syncAppData();
          renderAdminSyncResult();
        } catch (error) {
          if (status) status.innerHTML = '<div class="cloud-sync-failed">✕ Sync Failed: ' + escapeHtml(error.message || "Please try again.") + '</div>';
        } finally {
          button.disabled = false;
          button.textContent = "Sync Now";
          renderAdminCloudSyncStatus();
        }
      }, true);
    }


    // Primary navigation and entry-mode handlers were bound at initialization start.
    ["expenseWelfare", "expenseFuel", "expenseStationery"].forEach((id) => {
      document.getElementById(id).addEventListener("input", updateExpenseTotal);
    });

    document.querySelectorAll(".chips-group").forEach((group) => {
      group.querySelectorAll(".chip-btn").forEach((chip) => {
        chip.addEventListener("click", () => {
          group.querySelectorAll(".chip-btn").forEach((item) => item.classList.remove("selected"));
          chip.classList.add("selected");
        });
      });
    });

    document.querySelectorAll("#agentStatusGroup .status-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#agentStatusGroup .status-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
      });
    });

    document.getElementById("formAgentEntry").addEventListener("submit", handleAgentEntrySubmit);
    document.getElementById("formBankEntry").addEventListener("submit", handleBankEntrySubmit);
    document.getElementById("bglSlipFile").addEventListener("change", handleBglFileChange);
    document.getElementById("bglAmount").addEventListener("input", updateBglDuePreview);
    document.getElementById("bglDeposit").addEventListener("input", updateBglDuePreview);
    document.getElementById("formBglEntry").addEventListener("reset", () => window.setTimeout(updateBglDuePreview, 0));
    document.getElementById("formBglEntry").addEventListener("submit", handleBglEntrySubmit);
    document.getElementById("formExpenseEntry").addEventListener("submit", handleExpenseEntrySubmit);
    // View entry actions are handled by the delegated document capture listener above.

    document.querySelectorAll(".subtab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchViewSubtab(btn.dataset.view));
    });
    document.querySelectorAll("[data-record-type]").forEach(button=>button.addEventListener("click",()=>{crystalRecordType=button.dataset.recordType;document.querySelectorAll("[data-record-type]").forEach(b=>b.setAttribute("aria-pressed",String(b===button)));renderTotalView();}));
    const viewDateFilter = document.getElementById("filterEntryDate");
    if (!viewDateFilter.value) viewDateFilter.value = todayDateKey();
    document.getElementById("searchViewEntriesBtn").addEventListener("click", renderTotalView);
    document.getElementById("filterEntrySearch").addEventListener("keydown", (event) => {
      if (event.key === "Enter") renderTotalView();
    });
    const reportToday = todayDateKey();
    const reportFromDate = document.getElementById("viewAgentFromDate");
    const reportToDate = document.getElementById("viewAgentToDate");
    const reportAssociateFilter = document.getElementById("viewAgentFilter");
    const reportTodayButton = document.getElementById("viewAgentTodayBtn");
    // Bind legacy Associate-view controls only when the complete control set exists.
    if (reportFromDate && reportToDate && reportAssociateFilter && reportTodayButton) {
      if (!reportFromDate.value) reportFromDate.value = reportToday;
      if (!reportToDate.value) reportToDate.value = reportToday;
      reportAssociateFilter.addEventListener("change", renderAgentWiseView);
      reportFromDate.addEventListener("change", renderAgentWiseView);
      reportToDate.addEventListener("change", renderAgentWiseView);
      reportTodayButton.addEventListener("click", () => {
        const today = todayDateKey();
        reportFromDate.value = today;
        reportToDate.value = today;
        renderAgentWiseView();
      });
    }


    document.getElementById("paymentSectionTabs")?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-payment-section]");
      if (!button) return;
      const section = button.dataset.paymentSection;
      document.querySelectorAll("#paymentSectionTabs [data-payment-section]").forEach((tab) => {
        const active = tab === button;
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-selected", active ? "true" : "false");
      });
      document.getElementById("paymentSectionEntry")?.classList.toggle("hidden", section !== "entry");
      document.getElementById("paymentSectionDue")?.classList.toggle("hidden", section !== "due");
      document.getElementById("paymentSectionPaid")?.classList.toggle("hidden", section !== "paid");
    });
    document.getElementById("payAgentSelect").addEventListener("change", renderPaymentSnapshot);
    document.getElementById("payAgentSnapshot").addEventListener("click", (event) => {
      const button = event.target.closest("[data-waive-agent-due]");
      if (button) handleAgentDueWaiver(button.getAttribute("data-waive-agent-due"));
    });
    document.getElementById("paymentAgentsSummary").addEventListener("click", (event) => {
      const button = event.target.closest("[data-waive-agent-due]");
      if (button && isAdminPaymentManager()) handleAgentDueWaiver(button.getAttribute("data-waive-agent-due"));
    });
    document.getElementById("attendanceForm").addEventListener("submit", handleAttendanceSubmit);
        document.getElementById("dashboardMonth").addEventListener("change", renderDashboard);
    document.getElementById("dashboardYear").addEventListener("change", renderDashboard);
    document.getElementById("closeAssociateLedgerBtn")?.addEventListener("click", () => {
      document.getElementById("associateLedgerPanel")?.classList.add("hidden");
      activeAssociateLedgerKey = "";
    });

    document.getElementById("ledgerAgentSearch")?.addEventListener("input", () => {
      renderLedgerAgentOptions();
      renderLedgerTab();
    });
    document.getElementById("exportLedgerBtn")?.addEventListener("click", exportLedgerCsv);
    document.getElementById("reportGroupBy").addEventListener("change", renderReportsTab);
    document.getElementById("backupJsonBtn").addEventListener("click", exportJsonBackup);
    document.getElementById("restoreJsonInput").addEventListener("change", restoreJsonBackup);
    document.getElementById("downloadDailySalaryJpgBtn").addEventListener("click", () => exportDailySalary("jpg"));
    document.getElementById("downloadDailySalaryPdfBtn").addEventListener("click", () => exportDailySalary("pdf"));
    document.querySelectorAll(".logs-tab-btn").forEach((button) => {
      button.addEventListener("click", () => switchLogsView(button.dataset.logs));
    });
    document.getElementById("dailyOpeningCash")?.addEventListener("input", renderDailyClosingTab);
    document.getElementById("dailyActualCash")?.addEventListener("input", renderDailyClosingTab);
    document.getElementById("refreshDailyClosingBtn")?.addEventListener("click", () => loadAdminReportLogs("daily"));
    document.getElementById("loginActivitySearch")?.addEventListener("input", renderLoginActivityTab);
    document.getElementById("auditHistorySearch")?.addEventListener("input", renderAuditHistoryTab);
    document.getElementById("refreshLoginActivityBtn")?.addEventListener("click", () => loadAdminReportLogs("login"));
    document.getElementById("refreshAuditHistoryBtn")?.addEventListener("click", () => loadAdminReportLogs("audit"));

    document.getElementById("closeAdminPanelBtn").addEventListener("click", () => {
      document.getElementById("adminPanelModal").classList.add("hidden");
      adminUnlocked = false;
      adminSessionPin = "";
      refreshAllViews();
    });


    document.getElementById("staffNameInput").addEventListener("input", () => { document.getElementById("staffCustomIdInput").value = document.getElementById("staffNameInput").value.trim().replace(/[^a-zA-Z0-9]/g, "") + "67"; });
    document.getElementById("staffPhotoInput").addEventListener("change", handleStaffPhotoChange);
    document.getElementById("salaryPaymentForm").addEventListener("submit", handleStaffSalaryPaymentSubmit);
    document.getElementById("investmentForm").addEventListener("submit", handleInvestmentSubmit);
    document.getElementById("investmentHistoryList").addEventListener("click", (event) => {
      const button = event.target.closest("[data-delete-investment]");
      if (button) deleteInvestmentRecord(button.dataset.deleteInvestment);
    });
    document.getElementById("salaryStaffSelect").addEventListener("change", renderStaffSalaryTab);
    document.getElementById("salaryWorkedDays").addEventListener("input", updateSalaryCalculatedAmount);
    document.getElementById("salaryPaidAmount").addEventListener("input", updateSalaryCalculatedAmount);
    document.getElementById("ledgerAgentSelect").addEventListener("change", () => {
      document.getElementById("ledgerTypeSelect").value = "agent";
      renderLedgerTab();
    });
    document.getElementById("ledgerStaffSelect").addEventListener("change", () => {
      document.getElementById("ledgerTypeSelect").value = "staff";
      renderLedgerTab();
    });
    document.getElementById("salaryStaffSummaryList").addEventListener("click", (event) => {
      const button = event.target.closest("[data-salary-staff]");
      if (!button) return;
      document.getElementById("salaryStaffSelect").value = button.dataset.salaryStaff;
      renderStaffSalaryTab();
    });
    document.getElementById("salaryPaymentDate").addEventListener("change", (event) => {
      if (event.target.value) renderStaffSalaryTab();
    });
    document.getElementById("downloadSalaryJpgBtn").addEventListener("click", () => exportStaffSalary("jpg"));
    document.getElementById("downloadSalaryPdfBtn").addEventListener("click", () => exportStaffSalary("pdf"));
    document.getElementById("cancelEditStaffBtn").addEventListener("click", () => { resetStaffForm(); switchStaffManagementView("add"); });


    document.getElementById("confirmYesBtn").addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const callback = confirmCallback;
      closeConfirm();
      if (typeof callback === "function") {
        try {
          callback();
        } catch (error) {
          console.error("Confirmation action failed:", error);
          showToast("Action failed. Please try again.", "error");
        }
      }
    }, true);
    document.getElementById("confirmNoBtn").addEventListener("click", closeConfirm);

    window.addEventListener("storage", (e) => {
      if (e.key === STORAGE_KEYS.STAFF || e.key === STORAGE_KEYS.CURRENT_STAFF || e.key === null) {
        updateAuthUI();
        renderAdminStaffList();
        if (!document.getElementById("adminTabSalary").classList.contains("hidden")) {
          renderStaffSalaryTab();
        }
      }
      if (e.key === STORAGE_KEYS.AGENTS || e.key === STORAGE_KEYS.ENTRIES || e.key === STORAGE_KEYS.PAYMENTS || e.key === null) {
        refreshAllViews();
        if (!document.getElementById("adminTabRates").classList.contains("hidden")) {
          renderAdminAgentRatesTab();
        }
      }
      if (e.key === STORAGE_KEYS.ATTENDANCE || e.key === STORAGE_KEYS.SALARY_PAYMENTS || e.key === null) {
        refreshAllViews();
        if (!document.getElementById("adminTabSalary").classList.contains("hidden")) renderStaffSalaryTab();
      }
    });
  });

  document.addEventListener("click", (event) => {
    const periodButton = event.target?.closest?.("#tabDashboard .desk-period-tab");
    if (!periodButton) return;
    const modeInput = document.getElementById("deskDateMode");
    if (modeInput) modeInput.value = periodButton.dataset.reportPeriod || "daily";
    renderCompactDeskDashboard();
  });

  // Weekly Closing controls use document-level delegation so they remain active
  // even if another optional Admin binding fails during initialization.
  document.addEventListener("change", (event) => {
    if (event.target?.id === "deskReportDate" || event.target?.id === "deskDateMode") renderCompactDeskDashboard();
    if (event.target?.id === "dailyClosingDate") renderDailyClosingTab();
    if (event.target?.id === "weeklyBankSelect") {
      const branch = document.getElementById("weeklyBranchSelect");
      if (branch) branch.value = "";
      renderDailyClosingTab();
    }
    if (event.target?.id === "weeklyBranchSelect") renderDailyClosingTab();
  });
  document.addEventListener("change", (event) => {
    if (event.target?.id === "withdrawalBankFilter") {
      const branch=document.getElementById("withdrawalBranchFilter");
      if(branch) branch.value="ALL";
      renderWeeklyWithdrawalLedger(document.getElementById("dailyClosingDate")?.value||todayDateKey());
    } else if (event.target?.id === "withdrawalBranchFilter") {
      renderWeeklyWithdrawalLedger(document.getElementById("dailyClosingDate")?.value||todayDateKey());
    }
  }, true);

  document.addEventListener("click", async (event) => {
    const button=event.target instanceof Element ? event.target.closest("#downloadWithdrawalPdfBtn") : null;
    if(!button)return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    if(button.dataset.exporting==="1")return;
    button.dataset.exporting="1";
    button.disabled=true;
    try {
      const report=document.getElementById("weeklyWithdrawalReport");
      if(!report||typeof window.html2canvas!=="function")throw new Error("PDF library or report is unavailable.");
      const canvas=await window.html2canvas(report,{backgroundColor:"#ffffff",scale:Math.max(1,Math.min(2,30000/Math.max(report.scrollHeight||report.offsetHeight||1,report.scrollWidth||report.offsetWidth||1))),useCORS:false,allowTaint:false,logging:false});
      const blob=createPdfBlob(canvas),url=URL.createObjectURL(blob),link=document.createElement("a");
      link.href=url;
      link.download="AS_Withdrawal_Ledger_"+(document.getElementById("dailyClosingDate")?.value||todayDateKey())+".pdf";
      link.style.display="none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(()=>URL.revokeObjectURL(url),5000);
      showToast("Withdrawal Ledger PDF downloaded. Check your Downloads folder.");
    } catch(error) {
      showToast("Withdrawal PDF download failed. "+(error?.message||""),"error");
    } finally {
      button.disabled=false;
      button.dataset.exporting="0";
    }
  }, true);

  // Handle FINAL CLOSE in capture phase so nested panels cannot swallow its click.
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest("#saveDailyClosingBtn");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    saveDailyClosingRecord();
  }, true);

  document.addEventListener("click", (event) => {
    const button = event.target?.closest?.("#addWeeklyOpeningBtn, #addWeeklyWithdrawalBtn, #downloadWeeklyClosingPdfBtn");
    if (!button) return;
    event.preventDefault();
    if (button.id === "addWeeklyOpeningBtn") addWeeklyFundEvent("OPENING");
    else if (button.id === "addWeeklyWithdrawalBtn") addWeeklyFundEvent("WITHDRAWAL");
    else if (button.id === "downloadWeeklyClosingPdfBtn") {
      const report = document.getElementById("weeklyClosingReport");
      if (report) {
        (async () => {
          try {
            if (typeof window.html2canvas !== "function") throw new Error("PDF library could not be loaded.");
            const canvas = await window.html2canvas(report, {
              backgroundColor: "#ffffff",
              scale: Math.max(1, Math.min(2, 30000 / Math.max(report.scrollHeight || report.offsetHeight || 1, report.scrollWidth || report.offsetWidth || 1))),
              useCORS: false,
              allowTaint: false,
              logging: false
            });
            const blob = createPdfBlob(canvas);
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = "AS_Weekly_Closing_" + (document.getElementById("dailyClosingDate")?.value || todayDateKey()) + ".pdf";
            link.style.display = "none";
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 5000);
            showToast("Weekly Closing PDF downloaded. Check your Downloads folder.");
          } catch (error) {
            const detail = error && error.message ? " " + error.message : "";
            showToast("PDF download failed." + detail, "error");
          }
        })();
      }
    }
  });
})();
