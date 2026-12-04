'use strict';
// Reinstall accidentally removed Samsung Store / HubSite packages using the TV's own WAS API and pkgcmd.
// Plain ES5 (Node 4.4.3 compatible), like every module loaded by main.js.

var fs = require('fs');
var path = require('path');
var atomicFile = require('./atomic-file.js');

var STORE = '/opt/usr/home/owner/share/vetro-removed-apps.json';
var BACKUP_DIR = '/opt/usr/home/owner/share/vetro-uninstall-backup';
var CAP_BASE = '/opt/usr/home/owner/share/tmp/vetro-reinstall';
var WAS_TEMP = '/opt/share/webappservice/temp';
var PKG_DB = '/opt/dbspace/.pkgmgr_parser.db';
var WAS_DB = '/opt/dbspace/.webappservice.db';

var ID_RE = /^[A-Za-z0-9_.-]{1,120}$/;
var STORE_ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
var NEVER_RE = /^vetrotvapp(\.|$)/;
var WEB_APP_PREFIX_RE = /^[A-Za-z0-9]{10}\..+$/;
var ABS_SAFE_RE = /^(?:\/|[A-Za-z]:\/)[A-Za-z0-9_.\/-]{1,240}$/;
var CAP_DIR_RE = /^(?:\/opt\/usr\/home\/owner\/share\/tmp\/vetro-reinstall\/\d+|\/opt\/share\/webappservice\/temp\/\.vetro-cap-\d+)$/;

var UNIT_PROBE = 'vetro-reinstall-probe';
var UNIT_WATCH = 'vetro-reinstall-watch';
var UNIT_WAS = 'vetro-reinstall-was';
var UNIT_INST = 'vetro-reinstall-inst';

var CATALOG_TTL_MS = 60000;
var MIN_FREE_KB = 65536;
var MAX_HISTORY = 200;

function wrap(s) {
    return 'echo ' + Buffer.from(s).toString('base64') + ' | base64 -d | sh';
}

function shSingle(s) {
    return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function copyObj(a, b) {
    var out = {};
    if (a) Object.keys(a).forEach(function (k) { out[k] = a[k]; });
    if (b) Object.keys(b).forEach(function (k) { out[k] = b[k]; });
    return out;
}

function codedError(code, message, statusCode) {
    var e = new Error(message);
    e.code = code;
    if (statusCode) e.statusCode = statusCode;
    return e;
}

function isUserInstalledRow(appRow) {
    return !!(appRow && (appRow.origin === 'installed' || (appRow.system === false && appRow.preload === false)));
}

function fromHex(hex) {
    var s = String(hex || '').trim();
    if (!s || !/^[0-9A-Fa-f]+$/.test(s) || (s.length % 2) !== 0) return '';
    try { return Buffer.from(s, 'hex').toString('utf8'); } catch (e) { return ''; }
}

function packageIdFromItem(item) {
    if (!item || typeof item !== 'object') return null;
    var pkg = item.packageId || item.packgeId || '';
    if (typeof pkg === 'string' && ID_RE.test(pkg)) return pkg;
    var tid = typeof item.tizenId === 'string' ? item.tizenId : '';
    if (WEB_APP_PREFIX_RE.test(tid)) return tid.slice(0, 10);
    if (ID_RE.test(tid)) return tid;
    return null;
}

function parseWasCatalog(text) {
    var map = {};
    var lines = String(text || '').replace(/\r/g, '').split('\n');

    function put(pkgId, storeId, title, version, source) {
        if (!ID_RE.test(pkgId || '') || !STORE_ID_RE.test(storeId || '') || NEVER_RE.test(pkgId)) return;
        var prev = map[pkgId];
        if (!prev || source === 'widgetinfo' || (!prev.title && title)) {
            map[pkgId] = {
                packageId: pkgId,
                storeId: storeId,
                title: (typeof title === 'string' && title) ? title : (prev && prev.title) || null,
                version: (typeof version === 'string' && version) ? version : (prev && prev.version) || null,
                source: prev && prev.source === 'widgetinfo' && source !== 'widgetinfo' ? prev.source : source
            };
        }
    }

    lines.forEach(function (line) {
        if (!line) return;
        var f = line.split('|');
        if (f[0] === 'W' && f.length >= 5) {
            var wid = fromHex(f[1]).trim();
            var wpkg = fromHex(f[2]).trim();
            var wtid = fromHex(f[3]).trim();
            var wtitle = fromHex(f[4]).trim();
            var pkgId = ID_RE.test(wpkg) ? wpkg : (WEB_APP_PREFIX_RE.test(wtid) ? wtid.slice(0, 10) : (ID_RE.test(wtid) ? wtid : ''));
            put(pkgId, wid, wtitle, null, 'widgetinfo');
            return;
        }
        if (f[0] === 'C' && f.length >= 3) {
            var name = f[1];
            var val = fromHex(f.slice(2).join('|')).trim();
            if (!val) return;
            if (name === 'RESERVED_15') {
                var parsed;
                try { parsed = JSON.parse(val); } catch (e) { return; }
                var apps = parsed && parsed.rsp && Array.isArray(parsed.rsp.apps) ? parsed.rsp.apps : [];
                apps.forEach(function (app) {
                    var aid = app && (app.id || app.widgetId || app.appId);
                    var apkg = packageIdFromItem(app);
                    if (apkg && aid) put(apkg, String(aid), app.title, app.version, 'reserved15');
                    if (app && Array.isArray(app.requires)) {
                        app.requires.forEach(function (req) {
                            var rid = req && (req.id || req.widgetId || req.appId);
                            var rpkg = packageIdFromItem(req);
                            if (rpkg && rid) put(rpkg, String(rid), req.title || app.title, req.version, 'reserved15');
                        });
                    }
                });
            } else if (name === 'RESERVED_11') {
                val.split(',').forEach(function (pair) {
                    var idx = pair.indexOf(':');
                    if (idx <= 0) return;
                    var sid = pair.slice(0, idx).trim();
                    var pid = pair.slice(idx + 1).trim();
                    put(pid, sid, null, null, 'reserved11');
                });
            }
        }
    });
    return map;
}

function parseSqlValues(text) {
    var m = /VALUES\s*\(([\s\S]*)\)\s*;?\s*$/i.exec(String(text || ''));
    if (!m) return [];
    var raw = m[1], out = [], i = 0;
    while (i < raw.length) {
        while (i < raw.length && (raw[i] === ' ' || raw[i] === '\t')) i++;
        if (i >= raw.length) break;
        if (raw[i] === "'") {
            i++;
            var s = '';
            while (i < raw.length) {
                if (raw[i] === "'" && raw[i + 1] === "'") { s += "'"; i += 2; continue; }
                if (raw[i] === "'") { i++; break; }
                s += raw[i++];
            }
            out.push(s);
            while (i < raw.length && raw[i] !== ',') i++;
            if (raw[i] === ',') i++;
        } else {
            var end = raw.indexOf(',', i);
            if (end < 0) end = raw.length;
            out.push(raw.slice(i, end).trim());
            i = end + 1;
        }
    }
    return out;
}

function parseBackupSql(fileName, content) {
    var fm = /^widgetinfo-([A-Za-z0-9_.-]{1,120})\.sql$/.exec(String(fileName || ''));
    if (!fm) return null;
    var pkgId = fm[1];
    if (!ID_RE.test(pkgId) || NEVER_RE.test(pkgId)) return null;
    var lines = String(content || '').replace(/\r/g, '').split('\n');
    for (var i = 0; i < lines.length; i++) {
        var vals = parseSqlValues(lines[i]);
        if (vals.length > 0 && STORE_ID_RE.test(vals[0])) {
            return { packageId: pkgId, storeId: vals[0], title: vals[12] || null, source: 'backup-sql' };
        }
    }
    return null;
}

function pickCapturedPackage(lines) {
    var items = [];
    (Array.isArray(lines) ? lines : String(lines || '').replace(/\r/g, '').split('\n')).forEach(function (line) {
        var m = /^CAP:([^|]+)\|(\d+)\|([0-9A-Fa-f]+)$/.exec(String(line || '').trim());
        if (!m) return;
        var p = m[1], size = parseInt(m[2], 10), magic = m[3].toLowerCase();
        var name = path.posix ? path.posix.basename(p) : p.slice(p.lastIndexOf('/') + 1);
        if (magic !== '504b0304' || !(size > 0) || /\.icons\.img/i.test(name)) return;
        items.push({ path: p, name: name, size: size, isBak: /\.bak$/i.test(name) });
    });
    if (!items.length) return null;
    items.sort(function (a, b) {
        if (a.isBak !== b.isBak) return a.isBak ? 1 : -1;
        return b.size - a.size;
    });
    return items[0];
}

function AppReinstall(opts) {
    opts = opts || {};
    this.execute = opts.execute;
    this.agentConnected = opts.agentConnected || function () { return true; };
    this.appDir = opts.appDir || path.resolve(__dirname, '..');
    this.storePath = opts.storePath || STORE;
    this.backupDir = opts.backupDir || BACKUP_DIR;
    this.keepRemoved = opts.keepRemoved || null;
    this.now = opts.now || function () { return Date.now(); };
    this.pollIntervalMs = typeof opts.pollIntervalMs === 'number' ? opts.pollIntervalMs : 1500;
    this.installPollMs = typeof opts.installPollMs === 'number' ? opts.installPollMs : 2000;
    this.downloadTimeoutSec = typeof opts.downloadTimeoutSec === 'number' ? opts.downloadTimeoutSec : 90;
    this.installTimeoutSec = typeof opts.installTimeoutSec === 'number' ? opts.installTimeoutSec : 90;

    this._probeCache = null;
    this._probeInFlight = null;
    this._catalogCache = null;
    this._catalogAt = 0;
    this._catalogInFlight = null;
    this._job = null;
}

AppReinstall.prototype.helperPath = function () {
    return path.join(this.appDir, 'native', 'WasStore.dll').replace(/\\/g, '/');
};

AppReinstall.prototype.helperExists = function () {
    try { return fs.existsSync(path.join(this.appDir, 'native', 'WasStore.dll')); }
    catch (e) { return false; }
};

AppReinstall.prototype.readStore = function () {
    var empty = { items: {} };
    try {
        var parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
        var raw = parsed && parsed.items && typeof parsed.items === 'object' ? parsed.items : {};
        var clean = {};
        Object.keys(raw).forEach(function (pkgId) {
            var it = raw[pkgId];
            if (!ID_RE.test(pkgId) || NEVER_RE.test(pkgId) || !it || typeof it !== 'object') return;
            clean[pkgId] = {
                packageId: pkgId,
                title: typeof it.title === 'string' && it.title ? it.title : pkgId,
                storeId: STORE_ID_RE.test(it.storeId || '') ? String(it.storeId) : null,
                version: typeof it.version === 'string' && it.version ? it.version : null,
                removedAt: typeof it.removedAt === 'number' ? it.removedAt : 0
            };
        });
        return { items: clean };
    } catch (e) {
        return empty;
    }
};

AppReinstall.prototype.writeStore = function (data) {
    var items = data && data.items ? data.items : {};
    var keys = Object.keys(items).sort(function (a, b) {
        return (items[b].removedAt || 0) - (items[a].removedAt || 0);
    });
    if (keys.length > MAX_HISTORY) {
        var trimmed = {};
        keys.slice(0, MAX_HISTORY).forEach(function (k) { trimmed[k] = items[k]; });
        items = trimmed;
    }
    atomicFile.write(fs, this.storePath, JSON.stringify({ items: items }, null, 1), { mode: 0o600 });
};

AppReinstall.prototype.readBackupMap = function () {
    var map = {}, dir = this.backupDir;
    try {
        fs.readdirSync(dir).forEach(function (name) {
            if (!/^widgetinfo-.*\.sql$/.test(name)) return;
            try {
                var content = fs.readFileSync(path.join(dir, name), 'utf8');
                var parsed = parseBackupSql(name, content);
                if (parsed) map[parsed.packageId] = parsed;
            } catch (e) { /* unreadable backup file */ }
        });
    } catch (e) { /* no backup dir yet */ }
    return map;
};

AppReinstall.prototype.invalidateCatalog = function () {
    this._catalogCache = null;
    this._catalogAt = 0;
};

AppReinstall.prototype.onAgent = function (up) {
    if (!up) {
        this._probeCache = null;
        this.invalidateCatalog();
        return;
    }
    var self = this;
    // Clean orphaned temp capture folders older than 60 minutes without blocking the root queue.
    var cmd = [
        'find ' + CAP_BASE + ' -mindepth 1 -maxdepth 1 -mmin +60 -exec rm -rf {} + 2>/dev/null || true',
        'find ' + WAS_TEMP + ' -mindepth 1 -maxdepth 1 -name ".vetro-cap-*" -mmin +60 -exec rm -rf {} + 2>/dev/null || true'
    ].join('\n');
    this.execute(wrap(cmd), 10000).catch(function () {});
    return self._probeCache;
};

AppReinstall.prototype.cachedProbe = function () {
    if (!this.helperExists()) return { supported: false, reason: 'helper-missing', structSize: null };
    if (!this.agentConnected()) return { supported: false, reason: 'no-root', structSize: null };
    return this._probeCache ? copyObj(this._probeCache, null) : { supported: false, reason: 'not-probed', structSize: null };
};

AppReinstall.prototype.probe = function (force) {
    var self = this;
    if (!this.helperExists()) {
        return Promise.resolve({ supported: false, reason: 'helper-missing', structSize: 0, supportedSizes: [132] });
    }
    if (!this.agentConnected()) {
        return Promise.resolve({ supported: false, reason: 'no-root', structSize: 0, supportedSizes: [132] });
    }
    if (!force && this._probeCache) return Promise.resolve(copyObj(this._probeCache, null));
    if (this._probeInFlight) return this._probeInFlight;

    var dll = this.helperPath();
    if (!ABS_SAFE_RE.test(dll)) {
        return Promise.resolve({ supported: false, reason: 'helper-missing', structSize: 0, supportedSizes: [132] });
    }

    var launchScript = [
        'OWNER_UID=$(stat -c %u /opt/usr/home/owner 2>/dev/null || true)',
        'OWNER_USER=$(awk -F: -v u="$OWNER_UID" \'$3==u{print $1; exit}\' /etc/passwd 2>/dev/null || true)',
        '[ -n "$OWNER_USER" ] || { echo "PROBE_ERR|no-owner"; exit 0; }',
        '[ -x /usr/bin/dotnet ] || { echo "PROBE_ERR|dotnet-missing"; exit 0; }',
        'rm -f /tmp/vetro-reinstall-probe.out /tmp/vetro-reinstall-probe.err',
        'systemctl stop --no-block ' + UNIT_PROBE + ' 2>/dev/null || true',
        'systemctl reset-failed ' + UNIT_PROBE + ' 2>/dev/null || true',
        'systemd-run --unit=' + UNIT_PROBE + ' -p User="$OWNER_USER" -p Group=users -p KillSignal=SIGKILL /bin/sh -c ' +
            shSingle('DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0 /usr/bin/dotnet ' + dll + ' --probe > /tmp/vetro-reinstall-probe.out 2> /tmp/vetro-reinstall-probe.err') + ' 2>/tmp/vetro-reinstall-probe.launch',
        'echo "LAUNCH_RC=$?"'
    ].join('\n');

    var p = self.execute(wrap(launchScript), 15000).then(function (r) {
        var outText = String(r && r.stdout || '');
        if (/PROBE_ERR\|dotnet-missing/.test(outText)) {
            return { supported: false, reason: 'dotnet-missing', structSize: 0, supportedSizes: [132] };
        }
        if (/PROBE_ERR\|/.test(outText) || !/LAUNCH_RC=0/.test(outText)) {
            return { supported: false, reason: 'unsupported', structSize: 0, supportedSizes: [132] };
        }

        function pollProbe(attempt) {
            return delay(attempt === 0 ? 400 : 800).then(function () {
                var checkScript = [
                    'ACT=$(systemctl is-active ' + UNIT_PROBE + ' 2>/dev/null || true)',
                    'echo "ACT=$ACT"',
                    'cat /tmp/vetro-reinstall-probe.out 2>/dev/null || true'
                ].join('\n');
                return self.execute(wrap(checkScript), 10000);
            }).then(function (pr) {
                var lines = String(pr && pr.stdout || '').replace(/\r/g, '').split('\n');
                var act = lines[0] && lines[0].indexOf('ACT=') === 0 ? lines[0].slice(4).trim() : '';
                if ((act === 'active' || act === 'activating') && attempt < 7) {
                    return pollProbe(attempt + 1);
                }
                var payload = lines.slice(1).join('\n').trim();
                try {
                    var json = JSON.parse(payload);
                    return {
                        supported: json.supported === true,
                        reason: json.reason || (json.supported === true ? null : 'unsupported'),
                        structSize: typeof json.structSize === 'number' ? json.structSize : 0,
                        supportedSizes: Array.isArray(json.supportedSizes) ? json.supportedSizes : [132]
                    };
                } catch (e) {
                    return { supported: false, reason: 'unsupported', structSize: 0, supportedSizes: [132] };
                }
            });
        }

        return pollProbe(0);
    }).then(function (res) {
        self.execute(wrap('systemctl reset-failed ' + UNIT_PROBE + ' 2>/dev/null || true; rm -f /tmp/vetro-reinstall-probe.*'), 8000).catch(function () {});
        self._probeCache = res;
        self._probeInFlight = null;
        return copyObj(res, null);
    }, function () {
        self._probeInFlight = null;
        return { supported: false, reason: 'unsupported', structSize: 0, supportedSizes: [132] };
    });

    this._probeInFlight = p;
    return p;
};

AppReinstall.prototype.loadCatalog = function (force) {
    var self = this;
    if (!force && this._catalogCache && (this.now() - this._catalogAt) < CATALOG_TTL_MS) {
        return Promise.resolve(this._catalogCache);
    }
    if (this._catalogInFlight) return this._catalogInFlight;
    if (!this.agentConnected()) return Promise.resolve({});

    var script = [
        'sqlite3 -readonly -cmd ".timeout 5000" ' + WAS_DB + ' "SELECT \'W|\'||hex(id)||\'|\'||hex(pkgname)||\'|\'||hex(tizen_id)||\'|\'||hex(title) FROM widgetinfo WHERE install_type != \'user\';" 2>/dev/null || true',
        'sqlite3 -readonly -cmd ".timeout 5000" ' + WAS_DB + ' "SELECT \'C|\'||name||\'|\'||hex(value) FROM WASConfigTable WHERE name IN (\'RESERVED_15\',\'RESERVED_11\');" 2>/dev/null || true'
    ].join('\n');

    var p = self.execute(wrap(script), 15000).then(function (r) {
        var parsed = r && !r.exit_code && !r.timed_out ? parseWasCatalog(r.stdout) : {};
        self._catalogCache = parsed;
        self._catalogAt = self.now();
        self._catalogInFlight = null;
        return parsed;
    }, function () {
        self._catalogInFlight = null;
        return self._catalogCache || {};
    });

    this._catalogInFlight = p;
    return p;
};

AppReinstall.prototype.resolveStoreEntry = function (packageId, forceCatalog) {
    var self = this;
    return this.loadCatalog(!!forceCatalog).then(function (cat) {
        if (cat[packageId] && cat[packageId].storeId) return cat[packageId];
        var kr = self.keepRemoved ? self.keepRemoved.read() : { storeIds: {} };
        if (kr.storeIds && STORE_ID_RE.test(kr.storeIds[packageId] || '')) {
            return { packageId: packageId, storeId: String(kr.storeIds[packageId]), title: null, version: null, source: 'keep-removed' };
        }
        var store = self.readStore().items[packageId];
        if (store && store.storeId) {
            return { packageId: packageId, storeId: store.storeId, title: store.title, version: store.version, source: 'history' };
        }
        var backups = self.readBackupMap();
        if (backups[packageId] && backups[packageId].storeId) return backups[packageId];
        return null;
    });
};

// Called before pkgcmd -u while the TV row still exists. Never rejects.
AppReinstall.prototype.learn = function (packageId, appRow) {
    var self = this;
    if (!ID_RE.test(packageId || '') || NEVER_RE.test(packageId)) return Promise.resolve(null);
    return this.resolveStoreEntry(packageId, true).then(function (found) {
        if (!found && isUserInstalledRow(appRow)) return null;
        return {
            packageId: packageId,
            title: (appRow && appRow.name) || (found && found.title) || packageId,
            storeId: found ? found.storeId : null,
            version: (appRow && appRow.version) || (found && found.version) || null
        };
    }).catch(function () {
        if (isUserInstalledRow(appRow)) return null;
        return { packageId: packageId, title: (appRow && appRow.name) || packageId, storeId: null, version: null };
    });
};

// Called only AFTER verified === true uninstall.
AppReinstall.prototype.recordRemoved = function (entry) {
    if (!entry || !ID_RE.test(entry.packageId || '') || NEVER_RE.test(entry.packageId)) return null;
    var data = this.readStore();
    var prev = data.items[entry.packageId] || {};
    var next = {
        packageId: entry.packageId,
        title: entry.title || prev.title || entry.packageId,
        storeId: STORE_ID_RE.test(entry.storeId || '') ? String(entry.storeId) : (prev.storeId || null),
        version: entry.version || prev.version || null,
        removedAt: this.now()
    };
    data.items[entry.packageId] = next;
    this.writeStore(data);
    return next;
};

AppReinstall.prototype.unrecordRemoved = function (packageId) {
    var data = this.readStore();
    if (!Object.prototype.hasOwnProperty.call(data.items, packageId)) return false;
    delete data.items[packageId];
    this.writeStore(data);
    return true;
};

AppReinstall.prototype.status = function () {
    return { job: this._job ? copyObj(this._job, null) : null };
};

AppReinstall.prototype.summary = function (installedApps) {
    var self = this;
    var installedSet = {};
    (Array.isArray(installedApps) ? installedApps : []).forEach(function (a) {
        if (a && typeof a.packageId === 'string') installedSet[a.packageId] = true;
    });

    return Promise.all([this.probe(false), this.loadCatalog(false)]).then(function (pair) {
        var pr = pair[0], cat = pair[1];
        var store = self.readStore().items;
        var backups = self.readBackupMap();
        var kr = self.keepRemoved ? self.keepRemoved.read() : { packages: [], storeIds: {} };
        var krSet = {};
        (kr.packages || []).forEach(function (p) { krSet[p] = true; });

        function lookupStoreId(pkgId) {
            if (cat[pkgId] && cat[pkgId].storeId) return cat[pkgId].storeId;
            if (kr.storeIds && STORE_ID_RE.test(kr.storeIds[pkgId] || '')) return String(kr.storeIds[pkgId]);
            if (store[pkgId] && store[pkgId].storeId) return store[pkgId].storeId;
            if (backups[pkgId] && backups[pkgId].storeId) return backups[pkgId].storeId;
            return null;
        }

        var removed = [];
        var seenRemoved = {};
        Object.keys(store).forEach(function (pkgId) {
            if (installedSet[pkgId] || seenRemoved[pkgId]) return;
            seenRemoved[pkgId] = true;
            var sid = lookupStoreId(pkgId);
            removed.push({
                packageId: pkgId,
                title: store[pkgId].title || (cat[pkgId] && cat[pkgId].title) || pkgId,
                storeId: sid,
                canReinstall: !!(pr.supported && sid),
                inKeepRemoved: !!krSet[pkgId],
                removedAt: store[pkgId].removedAt || 0
            });
        });

        (kr.packages || []).forEach(function (pkgId) {
            if (installedSet[pkgId] || seenRemoved[pkgId] || NEVER_RE.test(pkgId)) return;
            seenRemoved[pkgId] = true;
            var sid = lookupStoreId(pkgId);
            removed.push({
                packageId: pkgId,
                title: (cat[pkgId] && cat[pkgId].title) || (backups[pkgId] && backups[pkgId].title) || pkgId,
                storeId: sid,
                canReinstall: !!(pr.supported && sid),
                inKeepRemoved: true,
                removedAt: 0
            });
        });

        removed.sort(function (a, b) {
            if (b.removedAt !== a.removedAt) return b.removedAt - a.removedAt;
            return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
        });

        var catalogMissing = [];
        if (pr.supported) {
            Object.keys(cat).forEach(function (pkgId) {
                if (installedSet[pkgId] || seenRemoved[pkgId] || NEVER_RE.test(pkgId)) return;
                if (!cat[pkgId].storeId) return;
                catalogMissing.push({
                    packageId: pkgId,
                    title: cat[pkgId].title || pkgId,
                    storeId: cat[pkgId].storeId,
                    canReinstall: true,
                    inKeepRemoved: false
                });
            });
            catalogMissing.sort(function (a, b) {
                return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
            });
        }

        var knownStorePackages = {};
        Object.keys(installedSet).forEach(function (pkgId) {
            if (lookupStoreId(pkgId)) knownStorePackages[pkgId] = true;
        });

        return {
            supported: pr.supported,
            reason: pr.reason || null,
            structSize: pr.structSize || 0,
            removed: removed,
            catalogMissing: catalogMissing,
            knownStorePackages: knownStorePackages,
            job: self._job ? copyObj(self._job, null) : null
        };
    });
};

AppReinstall.prototype.start = function (packageId, hooks) {
    var self = this;
    hooks = hooks || {};
    if (!ID_RE.test(packageId || '') || NEVER_RE.test(packageId)) {
        return Promise.reject(codedError('invalid-package', 'Invalid or protected package id', 400));
    }
    if (this._job && !this._job.finishedAt) {
        return Promise.reject(codedError('busy', 'Reinstall already in progress', 409));
    }
    if (typeof hooks.acquireBusy === 'function' && !hooks.acquireBusy()) {
        return Promise.reject(codedError('busy', 'App change already in progress', 409));
    }

    var busyReleased = false;
    function releaseBusy() {
        if (!busyReleased) {
            busyReleased = true;
            if (typeof hooks.releaseBusy === 'function') hooks.releaseBusy();
        }
    }

    var dll = this.helperPath();
    return this.probe(false).then(function (pr) {
        if (!pr.supported) {
            throw codedError(pr.reason || 'unsupported', 'Package reinstall is not supported on this TV', pr.reason === 'no-root' ? 503 : 409);
        }
        return hooks.inventory(true);
    }).then(function (inv) {
        if (inv && inv.registryError) throw codedError('registry-unavailable', 'The TV app list could not be read', 503);
        var installed = inv && Array.isArray(inv.apps) && inv.apps.some(function (a) { return a.packageId === packageId; });
        if (installed) {
            self.unrecordRemoved(packageId);
            releaseBusy();
            return { ok: true, alreadyInstalled: true, packageId: packageId, method: 'already-installed' };
        }
        return self.resolveStoreEntry(packageId, true).then(function (entry) {
            if (!entry || !STORE_ID_RE.test(entry.storeId || '')) {
                throw codedError('no-store-id', 'No Store ID found for ' + packageId, 404);
            }
            var spaceScript = 'mkdir -p /opt/usr/home/owner/share/tmp && df -kP /opt/usr/home/owner/share/tmp 2>/dev/null | awk \'NR==2{print $4}\'';
            return self.execute(wrap(spaceScript), 10000).then(function (dfRes) {
                var kb = parseInt(String(dfRes && dfRes.stdout || '').trim(), 10);
                if (!isNaN(kb) && kb < MIN_FREE_KB) {
                    throw codedError('low-storage', 'Not enough free TV storage to download this package', 409);
                }

                var runId = String(self.now());
                var storeId = entry.storeId;
                var job = {
                    id: runId,
                    packageId: packageId,
                    title: entry.title || packageId,
                    storeId: storeId,
                    phase: 'unlocking',
                    startedAt: self.now(),
                    finishedAt: null,
                    ok: null,
                    method: null,
                    code: null,
                    error: null
                };
                self._job = job;

                var capDir = CAP_BASE + '/' + runId;
                var usedCapDir = capDir;
                var wasInKeepRemoved = false;
                var runMarker = '/tmp/vetro-reinstall-' + runId + '.run';
                var preInodesFile = '/tmp/vetro-reinstall-' + runId + '.pre';
                var wasLog = '/tmp/vetro-reinstall-' + runId + '.log';
                var instMarker = '/tmp/vetro-reinstall-' + runId + '.inst';

                function setPhase(ph) {
                    job.phase = ph;
                }

                function unlockKeepRemoved() {
                    if (!self.keepRemoved) return Promise.resolve();
                    var waitPrior = self.keepRemoved.busy ? self.keepRemoved.busy.catch(function () {}) : Promise.resolve();
                    return waitPrior.then(function () {
                        var listed = self.keepRemoved.list().indexOf(packageId) >= 0;
                        if (!listed) return null;
                        wasInKeepRemoved = true;
                        self.keepRemoved.change('remove', [packageId]);
                        if (typeof self.keepRemoved.check === 'function') {
                            return self.keepRemoved.check().then(function (chk) {
                                if (chk && chk.source && chk.source.error) {
                                    throw codedError('unlock-failed', 'Could not allow package in Samsung registry: ' + chk.source.error, 503);
                                }
                            });
                        }
                        return self.keepRemoved.sync();
                    });
                }

                function restoreKeepRemoved() {
                    if (!wasInKeepRemoved || !self.keepRemoved) return Promise.resolve();
                    var waitPrior = self.keepRemoved.busy ? self.keepRemoved.busy.catch(function () {}) : Promise.resolve();
                    return waitPrior.then(function () {
                        try { self.keepRemoved.change('add', [packageId]); } catch (e) { return; }
                        if (typeof self.keepRemoved.sync === 'function') {
                            return Promise.resolve(self.keepRemoved.sync()).catch(function () {});
                        }
                    }).catch(function () {});
                }

                function startDownload() {
                    setPhase('downloading');
                    // Note: never use ${var} curly-brace syntax inside systemd-run / root-agent sh commands.
                    var setupAndLaunch = [
                        'systemctl stop --no-block ' + UNIT_WATCH + ' ' + UNIT_WAS + ' ' + UNIT_INST + ' 2>/dev/null || true',
                        'systemctl reset-failed ' + UNIT_WATCH + ' ' + UNIT_WAS + ' ' + UNIT_INST + ' 2>/dev/null || true',
                        'rm -rf ' + shSingle(capDir) + ' ' + runMarker + ' ' + preInodesFile + ' ' + wasLog + ' ' + instMarker,
                        'mkdir -p ' + shSingle(capDir) + ' && chmod 750 ' + shSingle(CAP_BASE) + ' && chmod 700 ' + shSingle(capDir),
                        'TDEV=$(stat -c %d ' + WAS_TEMP + ' 2>/dev/null || echo 0)',
                        'CDEV=$(stat -c %d ' + shSingle(capDir) + ' 2>/dev/null || echo 0)',
                        'CAP=' + shSingle(capDir),
                        'if [ "$TDEV" != "$CDEV" ] && [ "$TDEV" != "0" ]; then CAP=' + shSingle(WAS_TEMP + '/.vetro-cap-' + runId) + '; mkdir -p "$CAP" && chmod 700 "$CAP"; fi',
                        'echo "CAP_DIR=$CAP"',
                        'OWNER_UID=$(stat -c %u /opt/usr/home/owner 2>/dev/null || true)',
                        'OWNER_USER=$(awk -F: -v u="$OWNER_UID" \'$3==u{print $1; exit}\' /etc/passwd 2>/dev/null || true)',
                        '[ -n "$OWNER_USER" ] || { echo "DL_ERR|no-owner"; exit 1; }',
                        'touch ' + preInodesFile,
                        'find ' + WAS_TEMP + ' -type f ! -path "*/.vetro-cap-*" -print 2>/dev/null | while IFS= read -r f; do stat -c %i "$f" 2>/dev/null >> ' + preInodesFile + ' || true; done',
                        'touch ' + runMarker,
                        'WATCH_CMD="n=0; while [ -f ' + runMarker + ' ] && [ \\$n -lt 1500 ]; do find ' + WAS_TEMP + ' -type f ! -path \\"*/.vetro-cap-*\\" -print 2>/dev/null | while IFS= read -r f; do ino=\\$(stat -c %i \\"\\$f\\" 2>/dev/null || true); [ -n \\"\\$ino\\" ] || continue; grep -qxF \\"\\$ino\\" ' + preInodesFile + ' 2>/dev/null && continue; bn=\\$(basename \\"\\$f\\"); dst=\\"$CAP/\\$ino\\"_\\"\\$bn\\"; [ -e \\"\\$dst\\" ] || ln -f \\"\\$f\\" \\"\\$dst\\" 2>/dev/null || true; done; n=\\$((n+1)); sleep 0.1; done"',
                        'systemd-run --unit=' + UNIT_WATCH + ' -p KillSignal=SIGKILL -p StandardOutput=null -p StandardError=null /bin/sh -c "$WATCH_CMD" 2>/dev/null || (setsid /bin/sh -c "$WATCH_CMD" </dev/null >/dev/null 2>&1 &)',
                        'systemd-run --unit=' + UNIT_WAS + ' -p User="$OWNER_USER" -p Group=users -p KillSignal=SIGKILL -p StandardOutput=null -p StandardError=null /usr/bin/env XDG_RUNTIME_DIR=/run HOME=/opt/usr/home/owner DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0 /usr/bin/dotnet ' + dll + ' --install ' + storeId + ' ' + self.downloadTimeoutSec + ' --log ' + wasLog + ' || { echo "DL_ERR|was-launch-failed"; exit 1; }'
                    ].join('\n');

                    return self.execute(wrap(setupAndLaunch), 20000).then(function (r) {
                        var mCap = /CAP_DIR=(\S+)/.exec(String(r && r.stdout || ''));
                        if (mCap && CAP_DIR_RE.test(mCap[1])) usedCapDir = mCap[1];
                        if (r.exit_code || r.timed_out) {
                            throw codedError('was-daemon-unavailable', 'Could not start store download helper', 503);
                        }
                        var maxPolls = Math.ceil((self.downloadTimeoutSec + 25) * 1000 / Math.max(10, self.pollIntervalMs));
                        function pollWas(attempt) {
                            return delay(self.pollIntervalMs).then(function () {
                                var pScript = 'ACT=$(systemctl is-active ' + UNIT_WAS + ' 2>/dev/null || true); echo "ACT=$ACT"; cat ' + wasLog + ' 2>/dev/null || true';
                                return self.execute(wrap(pScript), 10000);
                            }).then(function (pr) {
                                var lines = String(pr && pr.stdout || '').replace(/\r/g, '').split('\n');
                                var act = lines[0] && lines[0].indexOf('ACT=') === 0 ? lines[0].slice(4).trim() : '';
                                var logText = lines.slice(1).join('\n');
                                if ((act === 'active' || act === 'activating') && attempt < maxPolls) {
                                    return pollWas(attempt + 1);
                                }
                                if (act === 'active' || act === 'activating') {
                                    throw codedError('timeout', 'Timed out waiting for Samsung store download', 504);
                                }
                                return logText;
                            });
                        }
                        return pollWas(0);
                    });
                }

                function verifyOrInstall(logText) {
                    setPhase('verifying');
                    var inspectAndCheck = [
                        'rm -f ' + runMarker,
                        'systemctl stop --no-block ' + UNIT_WATCH + ' 2>/dev/null || true',
                        'sleep 0.2',
                        'PKG_ROW=$(sqlite3 -readonly -cmd ".timeout 5000" ' + PKG_DB + ' "SELECT package FROM package_info WHERE package=' + shSingle(packageId) + ';" 2>/dev/null || true)',
                        'echo "PKG_ROW=$PKG_ROW"',
                        'for f in ' + shSingle(usedCapDir) + '/*; do [ -f "$f" ] || continue; MAGIC=$(od -An -tx1 -N4 "$f" 2>/dev/null | tr -d " \\n"); SZ=$(wc -c < "$f"); echo "CAP:$f|$SZ|$MAGIC"; done'
                    ].join('\n');

                    return self.execute(wrap(inspectAndCheck), 15000).then(function (r) {
                        var lines = String(r && r.stdout || '').replace(/\r/g, '').split('\n');
                        var rowLine = lines.filter(function (l) { return l.indexOf('PKG_ROW=') === 0; })[0] || '';
                        if (rowLine.slice(8).trim() === packageId) {
                            return { method: 'was' };
                        }

                        var candidate = pickCapturedPackage(lines);
                        if (!candidate) {
                            var hasCallErr = /CALL_RC\|-/.test(logText) || /PROBE_FAIL\|/.test(logText);
                            throw codedError(
                                hasCallErr ? 'was-daemon-unavailable' : 'network-or-store-error',
                                hasCallErr ? 'Samsung store daemon did not accept the request' : 'Package could not be downloaded from Samsung Apps',
                                502
                            );
                        }

                        return self.execute(wrap('DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0 /usr/bin/dotnet ' + dll + ' --inspect-pkg ' + shSingle(candidate.path)), 15000).then(function (ir) {
                            var meta;
                            try { meta = JSON.parse(String(ir && ir.stdout || '').trim()); } catch (e) { meta = null; }
                            if (!meta || !meta.ok) {
                                throw codedError('package-mismatch', 'Downloaded package manifest could not be verified', 502);
                            }
                            if (meta.packageId !== packageId) {
                                throw codedError('package-mismatch', 'Downloaded package ' + meta.packageId + ' did not match ' + packageId, 502);
                            }

                            setPhase('installing');
                            var ext = meta.type === 'wgt' ? 'wgt' : 'tpk';
                            var instPath = usedCapDir + '/' + storeId + '.' + ext;
                            var launchInst = [
                                'ln -f ' + shSingle(candidate.path) + ' ' + shSingle(instPath),
                                'systemd-run --unit=' + UNIT_INST + ' -p KillSignal=SIGKILL -p StandardOutput=null -p StandardError=null /usr/bin/pkgcmd -i -t ' + ext + ' -p ' + shSingle(instPath) + ' -q'
                            ].join('\n');

                            return self.execute(wrap(launchInst), 15000).then(function (lr) {
                                if (lr.exit_code || lr.timed_out) throw codedError('pkgcmd-failed', 'Could not start package installer', 500);
                                var maxInstPolls = Math.ceil((self.installTimeoutSec + 15) * 1000 / Math.max(10, self.installPollMs));
                                function pollInst(attempt) {
                                    return delay(self.installPollMs).then(function () {
                                        var ps = 'ACT=$(systemctl is-active ' + UNIT_INST + ' 2>/dev/null || true); ROW=$(sqlite3 -readonly -cmd ".timeout 5000" ' + PKG_DB + ' "SELECT package FROM package_info WHERE package=' + shSingle(packageId) + ';" 2>/dev/null || true); echo "ACT=$ACT|ROW=$ROW"';
                                        return self.execute(wrap(ps), 10000);
                                    }).then(function (pr) {
                                        var line = String(pr && pr.stdout || '').replace(/\r/g, '').trim().split('\n').pop() || '';
                                        var m = /^ACT=(.*)\|ROW=(.*)$/.exec(line);
                                        var act = m ? m[1].trim() : '';
                                        var row = m ? m[2].trim() : '';
                                        if ((act === 'active' || act === 'activating') && attempt < maxInstPolls) {
                                            return pollInst(attempt + 1);
                                        }
                                        if (row === packageId) return { method: 'pkgcmd' };
                                        if (act === 'active' || act === 'activating') {
                                            throw codedError('timeout', 'Package installation timed out', 504);
                                        }
                                        throw codedError('pkgcmd-failed', 'The TV rejected or failed to install the package', 500);
                                    });
                                }
                                return pollInst(0);
                            });
                        });
                    });
                }

                function cleanupTv() {
                    var fallbackCapDir = WAS_TEMP + '/.vetro-cap-' + runId;
                    var cl = [
                        'systemctl stop --no-block ' + UNIT_WATCH + ' ' + UNIT_WAS + ' ' + UNIT_INST + ' 2>/dev/null || true',
                        'systemctl reset-failed ' + UNIT_WATCH + ' ' + UNIT_WAS + ' ' + UNIT_INST + ' 2>/dev/null || true',
                        'rm -rf ' + shSingle(capDir) + ' ' + shSingle(usedCapDir) + ' ' + shSingle(fallbackCapDir) + ' ' + runMarker + ' ' + preInodesFile + ' ' + wasLog + ' ' + instMarker
                    ].join('\n');
                    return self.execute(wrap(cl), 10000).catch(function () {});
                }

                // Background pipeline: runs independently after HTTP 202 is sent.
                self._bgPromise = unlockKeepRemoved()
                    .then(startDownload)
                    .then(verifyOrInstall)
                    .then(function (res) {
                        self.unrecordRemoved(packageId);
                        self.invalidateCatalog();
                        return cleanupTv().then(function () {
                            if (typeof hooks.onInstalled === 'function') {
                                return Promise.resolve(hooks.onInstalled(packageId)).catch(function () {});
                            }
                        }).then(function () {
                            job.phase = 'done';
                            job.ok = true;
                            job.method = res.method;
                            job.finishedAt = self.now();
                            releaseBusy();
                        });
                    }, function (err) {
                        return cleanupTv().then(restoreKeepRemoved).then(function () {
                            job.phase = 'failed';
                            job.ok = false;
                            job.code = (err && err.code) || 'reinstall-failed';
                            job.error = (err && err.message) || String(err);
                            job.finishedAt = self.now();
                            releaseBusy();
                        });
                    });

                return { ok: true, started: true, job: copyObj(job, null) };
            });
        });
    }).catch(function (err) {
        releaseBusy();
        throw err;
    });
};

module.exports = {
    AppReinstall: AppReinstall,
    parseWasCatalog: parseWasCatalog,
    parseBackupSql: parseBackupSql,
    pickCapturedPackage: pickCapturedPackage,
    STORE: STORE,
    CAP_BASE: CAP_BASE
};
