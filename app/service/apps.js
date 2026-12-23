'use strict';

// App inventory: normalizes the output of tizen.application.getAppsInfo and
// tizen.package.getPackagesInfo (collected by the widget UI, see index.html)
// into rows classified for the debloat view. Pure logic, no platform access.

var debloat = require('./debloat.js');
var catalog = require('./app-catalog.js');
var factoryApps = require('./factory-apps.js');

// Candidate domains, grouped by evidence in service/blocklist.js. Served by
// GET /blocklist for an external DNS blocker (Pi-hole, router) and offered as
// suggestions by the local filter, which applies only what the owner saves.
var BLOCKLIST_DOMAINS = require('./blocklist.js').all();
// Regular expressions compiled once at module load, not on every call.
var APP_ID_RE = /^[A-Za-z0-9_.-]+$/;
var DEMO_RE = /hotel|retail|demo-player|agingapp/;
var MEDIA_APP_RE = /netflix|youtube|cobalt|tizentube|stremio|primevideo|disney|spotify|media-player|photo-player/;
var VOICE_RE = /alexa|bixby|voice|tts|assistant|speech/;
var CONNECTIVITY_RE = /allshare|bluetooth|airplay|screenmirror|multiscreen|connectivity|network/;

function str(v, max) { return typeof v === 'string' ? v.slice(0, max || 200) : null; }
function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }

function kindOf(appId, pkg) {
    if (debloat.isAds(appId, pkg)) return 'ads';
    if (debloat.isPrivacy(appId, pkg)) return 'privacy';
    return 'other';
}

// apps: [{id, name, packageId, show}], packages: [{id, version, totalSize, author}]
function normalize(apps, packages) {
    var byPkg = {};
    (Array.isArray(packages) ? packages : []).forEach(function (p) {
        if (p && typeof p.id === 'string') byPkg[p.id] = p;
    });
    var rows = [];
    (Array.isArray(apps) ? apps : []).slice(0, 2000).forEach(function (a) {
        if (!a || typeof a.id !== 'string' || !APP_ID_RE.test(a.id)) return;
        var pkgId = str(a.packageId, 120) || a.id.split('.')[0];
        var pkg = byPkg[pkgId] || {};
        rows.push({
            appId: a.id,
            packageId: pkgId,
            name: str(a.name),
            show: a.show !== false,
            version: str(pkg.version, 40),
            size: num(pkg.totalSize),
            kind: kindOf(a.id, pkgId),
            protected: debloat.isProtected(a.id) || debloat.isProtected(pkgId)
        });
        Object.assign(rows[rows.length - 1], describe(rows[rows.length - 1]));
    });
    rows.sort(function (x, y) { return x.appId < y.appId ? -1 : x.appId > y.appId ? 1 : 0; });
    return rows;
}

function classification(r) {
    function result(category,source,reason){return {category:category,categorySource:source,categoryReason:reason};}
    if(r.protected)return result('protected','policy','Protected by Vetro');
    if(r.kind==='ads'||r.kind==='privacy')return result(r.kind,'policy','Known advertising and privacy package IDs');
    var pkg=r.packageId||'',known={
        'com.samsung.tv.alexa-client':'voice','com.samsung.tv.wakeup-engine-alexa':'voice',
        'com.samsung.tv.bixby-context-client':'voice','com.samsung.tv.bixby-prov':'voice','com.samsung.tv.bixbycapsuleviewer':'voice','com.samsung.tv.mybixby':'voice','com.samsung.tv.wakeup-engine-bixby':'voice',
        'com.samsung.tizen.smartthings-client':'connectivity','com.samsung.tizen.smartthings-thing':'connectivity','com.samsung.tv.coba.smartthings':'connectivity','com.samsung.tv.airplay-app':'connectivity'
    };
    if(known[pkg]||r.appId==='NRi6kdBYJ0.AirPlayWebApp')return result(known[pkg]||'connectivity','catalog','Known package ID');
    var id=(r.appId+' '+pkg+' '+(r.name||'')).toLowerCase(),category=null;
    if(DEMO_RE.test(id))category='hotel';
    else if(MEDIA_APP_RE.test(id))category='media';
    else if(VOICE_RE.test(id))category='voice';
    else if(CONNECTIVITY_RE.test(id))category='connectivity';
    if(category)return result(category,'heuristic','Inferred from name or ID; function not verified');
    if(r.origin==='installed'&&r.show)return result('user','registry','Installed and menu-visible in the TV registry');
    return result(r.system?'system':'other','registry',r.system?'System package in the TV registry':'Function not classified');
}
function category(r){return classification(r).category;}
// Area, role, purpose and firmware facts for the Debloater (app-catalog.js).
function describe(r) {
    var c = catalog.describe(r);
    // launchRisk (#135): 'blocked' or 'confirm' for factory, hotel and shop apps; see factory-apps.js.
    return {area: c.area, role: c.role, purpose: c.purpose, referencedBy: c.referencedBy, startsOn: c.startsOn, access: c.access, catalogSource: c.source,
        launchRisk: factoryApps.risk(r.appId, r.packageId)};
}

function summarize(rows) {
    var out = {total: rows.length, ads: 0, privacy: 0, other: 0, protected: 0};
    rows.forEach(function (r) { out[r.kind]++; if (r.protected) out.protected++; });
    return out;
}

var COMPANION_PACKAGE = 'org.vetro.physmap';
var COMPANION_PROBE_MAX_AGE_MS = 10 * 60 * 1000;
// Presence comes from the widget's public package/app probes, not from the selected root backend.
// Restore shares org.vetro.physmap, the app IDs and the version with the install TPK: only the UI
// label distinguishes them. Package-only, service-only and unknown-label evidence therefore stays
// unknown instead of being called the install Companion. Old/carried evidence is marked stale, and
// an app list alone never proves absence because firmware can filter the apps visible to the widget.
function companionStatus(report, now) {
    var out = {installed: null, source: null, variant: null, label: null, version: null, collectedAt: null, stale: false};
    if (!report || typeof report !== 'object') return out;
    var receivedMs = typeof report.receivedAt === 'number' && isFinite(report.receivedAt) ? report.receivedAt * 1000 : null;
    if (receivedMs !== null) {
        try { out.collectedAt = new Date(receivedMs).toISOString(); } catch (e) {}
    }
    var currentTime = typeof now === 'number' && isFinite(now) ? now : Date.now();
    var fresh = receivedMs !== null && Math.abs(currentTime - receivedMs) <= COMPANION_PROBE_MAX_AGE_MS;
    var probe = report.probe && typeof report.probe === 'object' ? report.probe : {};
    var carried = Array.isArray(report.carried) ? report.carried : [];
    var packages = Array.isArray(report.packages) ? report.packages : [];
    var appRows = Array.isArray(report.apps) ? report.apps : [];
    var packageRow = null, appRow = null, uiRow = null;
    packages.forEach(function (p) { if (!packageRow && p && p.id === COMPANION_PACKAGE) packageRow = p; });
    appRows.forEach(function (a) {
        if (!a) return;
        if (a.id === COMPANION_PACKAGE && !uiRow) uiRow = a;
        if (!appRow && (a.id === COMPANION_PACKAGE || a.id === COMPANION_PACKAGE + '.svc' || a.packageId === COMPANION_PACKAGE)) appRow = a;
    });
    // The UI row carries the variant label; the service row has the same label in both TPKs.
    if (uiRow) appRow = uiRow;
    var variant = null;
    if (uiRow) {
        var label = typeof uiRow.name === 'string' ? uiRow.name.trim() : '';
        if (label) out.label = label.slice(0, 120);
        var normalized = label.toLowerCase();
        // Current and recorded legacy install/Restore labels only. Experimental Probe/Write/Root
        // packages share the ID too, so an unrecognised label must not be promoted to install.
        if (normalized === 'vetro root companion' || normalized === 'vetro physmap persist' || normalized === 'vetro physmap') variant = 'install';
        else if (normalized === 'vetro root companion restore' || normalized === 'vetro physmap restore') variant = 'restore';
        else variant = 'unknown';
    }
    function current(name) {
        return fresh && !!(probe[name] && probe[name].ok === true) && carried.indexOf(name) < 0;
    }
    var packageCurrent = Array.isArray(report.packages) && current('packages');
    var appCurrent = Array.isArray(report.apps) && current('apps');
    // A current package inventory wins over an old app list. Two current, contradictory
    // inventories are unknown rather than a guessed installation state.
    if (packageCurrent && !packageRow) {
        if (appRow && appCurrent) {
            out.source = 'conflicting-public-probes';
            out.variant = variant || 'unknown';
            out.stale = true;
            return out;
        }
        out.installed = false;
        out.source = 'public-package-probe';
        return out;
    }
    if (packageRow || appRow) {
        var currentEvidence = !!((packageRow && packageCurrent) || (appRow && appCurrent));
        out.variant = variant || 'unknown';
        out.version = packageRow && packageCurrent && typeof packageRow.version === 'string' ? packageRow.version : null;
        if (variant === 'install') {
            out.installed = true;
            out.source = 'public-app-probe';
            out.stale = !appCurrent;
            return out;
        }
        if (variant === 'restore') {
            // A current Restore label rules out the install variant; an old one does not
            // prove what is installed now.
            out.installed = appCurrent ? false : null;
            out.source = 'public-app-probe';
            out.stale = !appCurrent;
            return out;
        }
        // Package ID alone, the shared service row, and an unrecognised label are ambiguous.
        out.source = uiRow ? 'public-app-probe' : 'public-package-probe';
        out.stale = !currentEvidence;
        return out;
    }
    return out;
}

function blocklist(format) {
    if (format === 'hosts') {
        return BLOCKLIST_DOMAINS.map(function (d) { return '0.0.0.0 ' + d; }).join('\n') + '\n';
    }
    if (format === 'domains') return BLOCKLIST_DOMAINS.join('\n') + '\n';
    return null;
}

module.exports = {
    BLOCKLIST_DOMAINS: BLOCKLIST_DOMAINS,
    normalize: normalize,
    category: category,
    classification: classification,
    describe: describe,
    summarize: summarize,
    companionStatus: companionStatus,
    COMPANION_PACKAGE: COMPANION_PACKAGE,
    COMPANION_PROBE_MAX_AGE_MS: COMPANION_PROBE_MAX_AGE_MS,
    blocklist: blocklist
};
