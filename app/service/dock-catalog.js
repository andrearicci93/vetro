'use strict';
// Regular expressions compiled once at module load, not on every call.
var inputSources = require('./input-sources.js');
var HEX_RE = /^(?:[a-fA-F0-9]{2})*$/;
var CR_END_RE = /\r$/;
var SOURCE_ID_RE = /^[sd]\/[A-Za-z0-9_.]+@\S+$/;
var NON_ALNUM_RE = /[^a-z0-9]+/g;
var EDGE_DASHES_RE = /^-+|-+$/g;
var LABEL_CONTROL_RE = /[\u0000-\u001f\u007f|]/g;
var LABEL_SPACES_RE = /\s+/g;
var YOUTUBE_ICON_RE = /^youtube$/i;
var TRAILING_TABS_RE = /\t+$/;
// --- HbbTV-link apps (#200), by genesai (PR #211); kept in this file because the update from 0.5.0 has no room for a new one ---
var hbbtvLink = (function () {
// Apps that are only a doorway to a broadcaster's HbbTV service (#200). SVT Play (5exPmCT0nz.svtplay) is one: its
// package declares the metadata key below, and Samsung's own Home never starts the widget itself. Started by its id,
// the widget only shows its loading wheel and goes away. Samsung's web app service (litewebappservice,
// ICAul::AulLaunchTVViewer) sends the link to the HbbTV app instead: operation default, hbbtv=<link>, plus
// tizenid=<app id>, deeplink=true and caller_process=org.tizen.litewebappservice.
// Vetro sends the operation and the link only. tizenid starts a deep-link session, and when a deep-link app ends the
// HbbTV library opens Samsung's Home (CDAEApplicationManager::m_HandleDeeplinkExit launches com.samsung.tv.csfs with
// entry_point=exit_key), which is what Vetro's launcher stands in for. Checked on an LS03B (Tizen 6.5,
// T-PTMDEUC-1720.7) on 2026-11-16: the link alone opened SVT Play from a TV channel, over Netflix and from an HDMI
// input, and leaving it with Exit went back to each of them; Samsung's full request brought up Samsung Home on exit.
// A bare start of org.tizen.hbbtv, without the link, shows nothing. The dock sends the same request natively
// (dock/src/Program.cs, SendHbbtvLaunch).
var HBBTV_METADATA_KEY = 'http://samsung.com/tv/metadata/hbbtv.link';
var HBBTV_APP = 'org.tizen.hbbtv';
var OPERATION_DEFAULT = 'http://tizen.org/appcontrol/operation/default';
var PKGMGR_DB = '/opt/dbspace/.pkgmgr_parser.db';
var APP_ID_RE = /^[A-Za-z0-9_.-]{1,120}$/;
// http(s) only, no spaces, quotes, backslashes or control characters. The dock applies the same rule (Catalog.cs).
var LINK_RE = /^https?:\/\/[A-Za-z0-9._~:\/?#\[\]@!$&()*+,;=%-]{1,500}$/;

function validLink(link) { return typeof link === 'string' && LINK_RE.test(link); }

// The request as app_launcher key/value arguments. __APP_SVC_OP_TYPE__ is the bundle key app_control_set_operation writes.
function launchArgs(link) {
    return ['__APP_SVC_OP_TYPE__', OPERATION_DEFAULT, 'hbbtv', link];
}

// One shell command for the root agent: an app with an HbbTV link is opened through the HbbTV app, any other
// app is started by its id as before. The link is read on the TV at launch time, so a rule or the Task manager
// needs no catalog of its own. It only ever reaches app_launcher as a quoted variable, never as shell text.
function launchCommand(appId) {
    if (!APP_ID_RE.test(String(appId || ''))) throw new Error('invalid appId');
    return 'L=$(sqlite3 -readonly ' + PKGMGR_DB + ' "SELECT md_value FROM package_app_app_metadata WHERE app_id=\'' + appId +
        '\' AND md_key=\'' + HBBTV_METADATA_KEY + '\' LIMIT 1;" 2>/dev/null | head -n 1); ' +
        'case "$L" in http://*|https://*) /usr/bin/app_launcher -s ' + HBBTV_APP + ' ' + launchArgs('"$L"').join(' ') + ';; ' +
        '*) /usr/bin/app_launcher -s ' + appId + ';; esac';
}

    return {METADATA_KEY: HBBTV_METADATA_KEY, HBBTV_APP: HBBTV_APP, validLink: validLink, launchArgs: launchArgs, launchCommand: launchCommand};
})();
// The dock's app list, built from what Samsung's own Home reads, so the two start out the same:
//   - the Home row order       .../apps_rw/com.samsung.tv.csfs/data/.appLayerCache.1 (or .2); TVs with the new Home
//                              (com.samsung.tv.home.media, 2022 and later) keep it in that package's data dir instead
//   - the web app registry     /opt/dbspace/.webappservice.db     (title and Tizen app id)
//   - the registry's icons     /opt/share/webappservice/apps_icon/all/<id>/
//   - the package icons        /opt/dbspace/.pkgmgr_parser.db     (sideloaded apps, TV Plus)
// Everything is read in one shell call. The result is a tab-separated list for the dock
// (dock/src/Core/Catalog.cs): slug, label, app id, fallback, icon file, kill-first app, HbbTV link. The dock rounds the
// icons itself; this module never touches an image.

var ORDER_DIR = '/opt/usr/home/owner/apps_rw/com.samsung.tv.csfs/data';
// The 2022 Home (Tizen 6.5 with the Media, Game and Ambient hubs, e.g. the S95B) keeps no app row in csfs: its
// Media hub writes the same file name, but with the "recent" strip only (a few inputs and apps). The registry
// then completes the list, so the dock still shows every visible app (PR #43 by arnaudaprahamian).
var ORDER_DIR_NEW_HOME = '/opt/usr/home/owner/apps_rw/com.samsung.tv.home.media/data';
// Tizen 10 moved the Home row into a database kept by com.samsung.tv.home.mainhub (shared/trusted/sqlite.db), and only migrates the old
// .appLayerCache files into its data dir. Vetro does not read that database and does not trust a migrated copy: on a TV with no usable cache the row is
// the registry's list (rowFrom null). What is read here only says which of these stores exist, as yes/no, for the diagnostic report.
var MAINHUB_DIR = '/opt/usr/home/owner/apps_rw/com.samsung.tv.home.mainhub';
var ICON_ROOT = '/opt/share/webappservice/apps_icon/all/';
var MIN_PACKAGES = 20;         // fewer package rows than this means the read failed, not that the TV has no apps
var MAX_ENTRIES = 40;          // the dock refuses more
var APP_ID = /^[A-Za-z0-9_.-]{1,120}$/;
var ICON_FILE = /^(?:\/opt\/share\/webappservice\/apps_icon|\/opt\/usr\/apps|\/usr\/apps)\/[A-Za-z0-9_.\/-]{1,160}\.png$|^\/opt\/usr\/home\/owner\/share\/vetro-icon-[A-Za-z0-9_.-]{1,150}\.png$/;
// Custom tiles (the dashboard's Launcher > Tiles): a name, a picture the user uploaded and actions Vetro runs when the tile is pressed.
var TILE_ID = /^[a-z0-9-]{1,24}$/;
// A picture the user uploaded for a tile of the row (an app, an input, Live TV or a custom tile), kept next to Vetro's other launcher files
// and named after the tile's row key and the picture's own hash: a new picture is a new file, so the launcher never shows an old one it
// kept. The launcher rounds and sizes it like an app's icon, and accepts the same place (Catalog.cs IconRoots). A row key has one colon
// after its kind (app, live, source, tile), none of which holds an underscore, so the file name maps back to one key only.
var PICTURE_PREFIX = '/opt/usr/home/owner/share/vetro-icon-';
var PICTURE_HASH = /^[0-9a-f]{12}$/;
function pictureName(key, hash) { return 'vetro-icon-' + String(key).replace(':', '_') + '-' + hash + '.png'; }
function picturePath(key, hash) { return PICTURE_PREFIX.slice(0, PICTURE_PREFIX.length - 'vetro-icon-'.length) + pictureName(key, hash); }

var HOME_APP = 'com.samsung.tv.csfs';
var HOME_LABEL_MAX = 12;
function homeShortcut(value) {
    if (value == null) return null;
    if (!value || typeof value.appId !== 'string' || !APP_ID.test(value.appId) || typeof value.label !== 'string') throw Error('Choose an installed app and a button label');
    var label = value.label.trim();
    if (!label || label.length > HOME_LABEL_MAX || /[\u0000-\u001f\u007f]/.test(label)) throw Error('Button label must contain 1–12 characters');
    if (value.appId === HOME_APP) return null;
    return {appId: value.appId, label: label};
}

var VIEWER = 'org.tizen.tv-viewer';
// --- Samsung TV Plus, and the channel the TV source lands on (the two dead live-TV tiles) ---
// The TV Plus tile used to be Samsung's live TV app with nothing else: on a TV where that app is already the one in front (it plays both the
// antenna and TV Plus), Tizen answers "already running" and nothing happens at all (checked on a UN43CU8000FXZA, Tizen 9.0: the dock logged
// "launch org.tizen.tv-viewer request 32 ms" with nothing on screen). The TV has a TV Plus app of its own, hidden from Home, and the firmware
// says which one it is: db/tvplus/equivalent_appid_mapping maps the standalone app id to the live TV app. That id belongs to a region and a
// Samsung account, so it is never written here: it is read from the TV every time the list is built, with the live TV app as the fallback.
var TVPLUS_SUPPORT_KEY = 'db/tvplus/support';                        // False on a TV without TV Plus
var TVPLUS_VIRTUAL_KEY = 'db/mw/number_of_virtualservices';          // how many TV Plus channels the TV knows; 0 means the app has nothing to play
var TVPLUS_MAPPING_KEY = 'db/tvplus/equivalent_appid_mapping';       // {"<standalone app id>":"org.tizen.tv-viewer"}
var TVPLUS_KEYS = [TVPLUS_SUPPORT_KEY, TVPLUS_VIRTUAL_KEY, TVPLUS_MAPPING_KEY];
// The label the standalone app carries in the package registry, and the apps Quick settings → Samsung TV Plus disables (read from that
// group itself): with that switch off the tile stays what it was, so Vetro does not start an app the user has just switched off.
var TVPLUS_LABEL_RE = /^samsung\s*tv\s*plus$/i;
var TVPLUS_DEEPLINKER = 'com.samsung.tv.tvPlusDeeplinker';
var TVPLUS_GROUP_APPS = require('./quick-settings.js').find('tvplus').ids;
// The TV's own channel database (read-only, as every other read here): SRV holds one row per antenna service, with its signed 64-bit service
// id and its channel number (major.minor). The id goes to Samsung's live TV app with the source request, which is what makes it leave a TV
// Plus channel; without a usable id the request is exactly the one Vetro has always sent. Taken on the lowest channel the TV does not hide:
// the same choice Vetro TV Tuner makes when it has no antenna channel of its own to go back to (tuner LeaveTvPlus).
var ATSC_DB = '/mnt/systemrw/tvs-chms/data/atsc';
var SVC_ID_RE = /^-?\d{1,19}$/;
var SVC_ID_MIN = '-9223372036854775808', SVC_ID_MAX = '9223372036854775807';
var DIGITS_ONLY_RE = /^\d{1,9}$/;
var VCONF_VALUE_RE = /value = ([\s\S]*) \(([^)]*)\)/;
var VCONF_TRUE_RE = /^(?:true|1)$/i;
var VCONF_FALSE_RE = /^(?:false|0)$/i;
// Fix TizenTube: TizenTube is a sideloaded app that stands in for YouTube. Samsung's own YouTube
// (a Cobalt process) has to be closed before TizenTube starts, and the tile borrows the icon
// Samsung's registry holds for YouTube.
var TIZENTUBE = /TizenTube/i;
var COBALT_YOUTUBE = 'com.samsung.tv.cobalt-yt';
var WRAPPER_YOUTUBE = '9Ur5IzDKqV.TizenYouTube';
// Samsung's own YouTube row (widget 111299001912, wrapper app 9Ur5IzDKqV.TizenYouTube). The wrapper and its registry
// row can be gone from the TV while the Home row still lists it; the real YouTube is then only the Cobalt app,
// which starts under its own id.
var OFFICIAL_YOUTUBE_ROW = '111299001912';
// Resolves a claimed intercept appId for a tile or action appId, treating Samsung's YouTube wrapper and Cobalt app as aliases.
function shardTargetAppId(claimed, appId) {
    if (!claimed || typeof claimed !== 'object' || typeof appId !== 'string') return null;
    if (Object.prototype.hasOwnProperty.call(claimed, appId)) return appId;
    if (appId === WRAPPER_YOUTUBE && Object.prototype.hasOwnProperty.call(claimed, COBALT_YOUTUBE)) return COBALT_YOUTUBE;
    if (appId === COBALT_YOUTUBE && Object.prototype.hasOwnProperty.call(claimed, WRAPPER_YOUTUBE)) return WRAPPER_YOUTUBE;
    return null;
}
// The dock repeats this check, but the file is written here, so refuse a bad path here as well.
function iconOk(p) { return ICON_FILE.test(p) && p.indexOf('..') < 0 && p.indexOf('//') < 0; }
// An input's picture: Samsung keeps the pictures of the devices it recognises (consoles, boxes) in canalysis' folder, on 6.0, 6.5 and
// 9 alike (#297: they were refused, so HDMI source images never showed). Its device-type icons are SVG, which the launcher cannot draw.
var SOURCE_ICON_FILE = /^\/usr\/share\/canalysis\/Icon\/[A-Za-z0-9_.\/-]{1,160}\.png$/;
// A device-type picture (PC, Blu-ray...): the PNG or WebP twin of the SVG Samsung's cache names, in theme-resource (#297).
var DEVICE_PICTURE_FILE = /^\/usr\/apps\/com\.samsung\.tv\.theme-resource\/shared\/res\/PRINCIPLE\/NONFLUX\/icon\/r_icon_device_m\/r_icon_device_m_[A-Za-z0-9_-]{1,40}\.(?:png|webp)$/;
function sourceIconOk(p) { return iconOk(p) || ((SOURCE_ICON_FILE.test(p) || DEVICE_PICTURE_FILE.test(p)) && p.indexOf('..') < 0 && p.indexOf('//') < 0); }

// Live TV entries in the Home row are not web apps. The icon comes from the package of the same
// name when the TV has one; the dock draws its own generic one otherwise.
var LIVE = {
    // The package's own icon path is stale on some firmware; the TV Plus deep-link package ships the real icon. The app the tile opens is
    // the TV's own standalone TV Plus app when it has one (tvPlusStandalone); Samsung's live TV app, which handles TV Plus as well but
    // ignores a request to open it while it is already in front, stays the fallback.
    TVPLUS: {slug: 'tvplus', label: 'Samsung TV Plus', iconPackage: 'com.samsung.tv.tvplus', altIcon: '/opt/usr/apps/com.samsung.tv.tvPlusDeeplinker/shared/res/TVPlus_app_icon.png'},
    // Live TV switches to the TV input, as the TV entry of the Sources page does: only bringing tv-viewer to the front (its app id)
    // left the input where an app had put it (source type -1), and Vetro TV Tuner, which covers the TV input only, stayed hidden.
    RF: {slug: 'livetv', label: 'Live TV', iconPackage: null, target: 'source:0'}
};

// Two pills close the row. All apps opens the launcher's page of every app (Settings and the App store are its last
// two pills); the second one goes back to Samsung's Home. The input list is not here: it is one page up in the launcher.
var SYSTEM_ROWS = [
    'allapps\tAll apps\tpanel:allapps',
    'samsunghome\tSamsung Home\tsys:com.samsung.tv.csfs'
];
// The All apps page ends with two pills: Settings sends the System Menu key, which the TV routes to Samsung's own menu
// app (org.tizen.menu, menu.json; starting csfs would only show Home); the App store is Samsung's store app, or TV-Store.
var SETTINGS_ROW = 'settings\tSettings\tkey:XF86SysMenu\torg.tizen.menu';
var SAMSUNG_STORE = 'com.samsung.tv.store';
var SAMSUNG_STORE_LABEL = 'Samsung app store';
var SAMSUNG_STORE_ROW = 'store\tApp store\tsys:' + SAMSUNG_STORE;
// TV-Store (Apps2Samsung's store of Tizen apps, a web app) takes the store pill when it is installed and switched on, unless the
// user chose Samsung's store (dock state appStore 'samsung'). Samsung's store is the fallback when TV-Store does not start.
var TV_STORE = 'A2STVStore.Store';
var TV_STORE_ROW = 'tvstore\tTV-Store\tsys:' + TV_STORE + '\tcom.samsung.tv.store';
var APP_STORES = ['tvstore', 'samsung'];
var RESERVED_SLUGS = ['source', 'settings', 'allapps', 'samsunghome', 'customhome', 'store', 'tvstore', 'in-usb'];
// USB drives on Sources: Samsung's Source list opens a plugged-in drive in My Contents. The Sources list gets one "usb:" line naming
// that app, only when the package list (read whole) holds it and it is not disabled; the dock puts a tile there for each drive the
// TV has mounted when Sources opens (dock/src/Core/UsbSources.cs), so a TV with no drive, or without My Contents, keeps its Sources
// as they were. An older dock refuses the line (an app id has no colon) and shows the inputs alone.
var MY_CONTENTS = 'com.samsung.tv.mycontents';
var USB_ROW = 'in-usb\tUSB\tusb:' + MY_CONTENTS;
// A row key: what the user's own order and hidden list refer to (app:<id>, live:<TVPLUS|RF>, source:<type>, tile:<custom tile id>).
var ROW_KEY = /^(?:app:[A-Za-z0-9_.-]{1,120}|live:[A-Z]{1,12}|source:\d{1,5}|tile:[a-z0-9-]{1,24})$/;
var VETRO_APP = /^vetrotvapp(\.|$)/;
// The Samsung Home pill always opens csfs. com.samsung.tv.coba.newhome, which an older Vetro started instead where it was installed,
// is a package of Home components whose app has no entry point (2022 firmware, 2025 update): it started and died, nothing showed
// (#170, #175, #210). The launcher sends csfs the bundle of Samsung's own Home key where the firmware wants it (SystemLaunch.cs).

// The yes/no probe for the Home stores, as two shell lines (a function and its H| line). Used by the catalog read and by the diagnostic
// report, which asks it whether or not the launcher is on, so a Tizen 10 report always says where the row could come from.
function homeStoresScript() {
    return [
        // H| says which Home stores exist, 0 or 1 each: a cache file in csfs/data, in home.media/data, the Tizen 10 mainhub's data folder,
        // a cache copied into it, and its database. Nothing is read from them; it only goes to the diagnostic report.
        'h() { if [ "$1" = d ]; then [ -d "$2" ] && echo 1 || echo 0; else [ -s "$2/.appLayerCache.1" ] || [ -s "$2/.appLayerCache.2" ] && echo 1 || echo 0; fi; }',
        'echo "H|$(h c ' + ORDER_DIR + ')|$(h c ' + ORDER_DIR_NEW_HOME + ')|$(h d ' + MAINHUB_DIR + ')|$(h c ' + MAINHUB_DIR + '/data)|$([ -s ' + MAINHUB_DIR + '/shared/trusted/sqlite.db ] && echo 1 || echo 0)"'
    ].join('\n');
}
// The row's source the way script() picks it, from the stores: csfs first, then the 2022 Home's media folder, otherwise none (null).
function rowFromStores(stores) { return stores && stores.csfsCache ? 'csfs' : stores && stores.mediaCache ? 'media' : null; }

function script() {
    var sizes = '224x224 304x304 152x152 104x104 icon';
    return [
        // F| says which Home the row came from: csfs, or the 2022 Home's Media hub (see ORDER_DIR_NEW_HOME).
        'B=' + ORDER_DIR + '; M=' + ORDER_DIR_NEW_HOME + '; F=none',
        'if [ -s "$B/.appLayerCache.1" ] || [ -s "$B/.appLayerCache.2" ]; then F=csfs; elif [ -s "$M/.appLayerCache.1" ] || [ -s "$M/.appLayerCache.2" ]; then B=$M; F=media; fi',
        'echo "F|$F"',
        homeStoresScript(),
        '{ cat "$B/.appLayerCache.1" 2>/dev/null || cat "$B/.appLayerCache.2" 2>/dev/null; } | sed "s/^/O|/"',
        // Both Homes may keep a source list: on newer firmware the one in csfs/data can be an old copy without the names the user gave
        // the inputs (#297), so each is sent with its modification time and the newer one wins, key by key.
        'for B in ' + [ORDER_DIR, ORDER_DIR_NEW_HOME].join(' ') + '; do',
        '  if [ -f "$B/.sourceCache" ]; then printf "S|%s|" "$(stat -c %Y "$B/.sourceCache" 2>/dev/null || echo 0)"; base64 "$B/.sourceCache" | tr -d "\\n"; printf "\\n"; fi; done',
        // app_featured last: 1 downloaded, 2 Samsung's partners; what Samsung's own Apps screen lists, so All apps lists them too.
        // The column is only confirmed on the Q80A (Tizen 6.0): where it is missing sqlite refuses the whole query, so the
        // 0.5.0 query runs instead (five fields, featured unknown: All apps then lists every registry app, the row is the same).
        'sqlite3 -readonly -cmd ".timeout 5000" /opt/dbspace/.webappservice.db "SELECT \'R|\'||hex(id)||\'|\'||hex(title)||\'|\'||hex(tizen_id)||\'|\'||is_hidden||\'|\'||ifnull(app_featured,0) FROM widgetinfo;" 2>/dev/null' +
        ' || sqlite3 -readonly -cmd ".timeout 5000" /opt/dbspace/.webappservice.db "SELECT \'R|\'||hex(id)||\'|\'||hex(title)||\'|\'||hex(tizen_id)||\'|\'||is_hidden FROM widgetinfo;" 2>/dev/null',
        'for d in ' + ICON_ROOT + '*/; do id=$(basename "$d"); for s in ' + sizes + '; do',
        '  if [ -f "$d$s.png" ]; then echo "I|$id|$d$s.png"; break; fi; done; done',
        'sqlite3 -readonly -cmd ".timeout 5000" /opt/dbspace/.pkgmgr_parser.db "SELECT \'P|\'||hex(a.app_id)||\'|\'||hex(l.app_icon) FROM package_app_info a JOIN package_app_localized_info l ON l.app_id=a.app_id WHERE l.app_icon != \'\';" 2>/dev/null',
        // Every app the package manager knows. Samsung's web app registry above keeps a row for an app removed with pkgcmd,
        // so a tile built from it alone would stay in the dock and not open.
        // The third field says whether the app is disabled (Quick settings → Disable, or Apps and processes): a disabled app
        // cannot start, so it gets no tile. An older reader of these lines (two fields) is not affected: it is this file.
        'sqlite3 -readonly -cmd ".timeout 5000" /opt/dbspace/.pkgmgr_parser.db "SELECT \'A|\'||hex(app_id)||\'|\'||ifnull(app_disable,\'false\') FROM package_app_info;" 2>/dev/null',
        // B| every package that calls itself TV Plus, with its label and whether Home hides it (app_nodisplay): the standalone TV Plus app is
        // hidden, which is how it is told apart from the TV Plus tile app of older firmware. Only a second name for the app the V| mapping
        // already gives; the mapping is used first.
        'sqlite3 -readonly -cmd ".timeout 5000" /opt/dbspace/.pkgmgr_parser.db "SELECT \'B|\'||hex(a.app_id)||\'|\'||hex(l.app_label)||\'|\'||ifnull(a.app_nodisplay,\'false\') FROM package_app_info a JOIN package_app_localized_info l ON l.app_id=a.app_id WHERE l.app_label LIKE \'%TV Plus%\';" 2>/dev/null',
        // V| what the firmware itself says about TV Plus: whether it is supported, how many TV Plus channels there are, and which app id
        // stands for the live TV app. One vconftool call each, read as text and parsed in parse(); a TV without vconftool says nothing and
        // keeps the tile it has today.
        'for k in ' + TVPLUS_KEYS.join(' ') + '; do printf "V|%s|" "$k"; vconftool get "$k" 2>/dev/null | tr "\\n" " "; printf "\\n"; done',
        // T| the antenna channel the TV source lands on: the lowest channel number the TV does not hide, with its service id. The hidden
        // columns are not on every firmware, so the plain query runs when the first one is refused (as the registry query does above).
        // Radio services share the table on some tuners; the channel number decides, as it does in the TV's own channel list.
        'sqlite3 -readonly -cmd ".timeout 5000" ' + ATSC_DB + ' "SELECT \'T|\'||srvId||\'|\'||major||\'|\'||minor FROM SRV WHERE major > 0 AND hidden = 0 AND hideGuide = 0 ORDER BY major, minor LIMIT 1;" 2>/dev/null' +
            ' || sqlite3 -readonly -cmd ".timeout 5000" ' + ATSC_DB + ' "SELECT \'T|\'||srvId||\'|\'||major||\'|\'||minor FROM SRV WHERE major > 0 ORDER BY major, minor LIMIT 1;" 2>/dev/null',
        // #200: apps that are only an HbbTV link (SVT Play) are opened by sending that link to the HbbTV app.
        'sqlite3 -readonly -cmd ".timeout 5000" /opt/dbspace/.pkgmgr_parser.db "SELECT \'L|\'||hex(app_id)||\'|\'||hex(md_value) FROM package_app_app_metadata WHERE md_key=\'' + hbbtvLink.METADATA_KEY + '\';" 2>/dev/null',
        'true'
    ].join('\n');
}

function wrap(s) { return 'echo ' + Buffer.from(s).toString('base64') + ' | base64 -d | sh'; }
function unhex(v) {
    if (!HEX_RE.test(v)) throw new Error('invalid registry field');
    return Buffer.from(v, 'hex').toString('utf8');
}

// Splits the script's output into what each source said. Lines that do not parse are skipped:
// one odd registry row must not leave the TV without a dock.
function parse(text) {
    var out = {order: [], registry: {}, icons: {}, packageIcons: {}, installed: {}, disabled: {}, installedCount: 0, hbbtvLinks: {}, sources: {}, homeApp: null, rowFrom: null, homeStores: null,
        vconf: {}, tvPlusApps: {}, tvPlus: null, antenna: null};
    var sourceFiles = [];
    String(text || '').split('\n').forEach(function (line) {
        line = line.replace(CR_END_RE, '');
        var f = line.split('|');
        try {
            if (f[0] === 'F' && f.length === 2) {
                if (f[1] === 'csfs' || f[1] === 'media') out.rowFrom = f[1];
            } else if (f[0] === 'H' && f.length === 6) {
                if (f.slice(1).every(function (v) { return v === '0' || v === '1'; })) {
                    out.homeStores = {csfsCache: f[1] === '1', mediaCache: f[2] === '1', mainhub: f[3] === '1', mainhubCache: f[4] === '1', mainhubDb: f[5] === '1'};
                }
            } else if (f[0] === 'O') {
                var entry = f.slice(1).join('|').trim();
                if (SOURCE_ID_RE.test(entry)) out.order.push(entry);
            } else if (f[0] === 'S' && (f.length === 2 || f.length === 3)) {
                var sources = JSON.parse(Buffer.from(f[f.length - 1], 'base64').toString('utf8'));
                if (sources && typeof sources === 'object' && !Array.isArray(sources)) sourceFiles.push({at: f.length === 3 ? +f[1] || 0 : 0, sources: sources});
            } else if (f[0] === 'R' && (f.length === 5 || f.length === 6)) {
                out.registry[unhex(f[1])] = {title: unhex(f[2]), appId: unhex(f[3]), hidden: f[4] === '1', featured: f.length === 6 ? +f[5] || 0 : null};
            } else if (f[0] === 'I' && f.length === 3) {
                if (iconOk(f[2])) out.icons[f[1]] = f[2];
            } else if (f[0] === 'P' && f.length === 3) {
                var icon = unhex(f[2]), id = unhex(f[1]);
                if (iconOk(icon) && !out.packageIcons[id]) out.packageIcons[id] = icon;
            } else if (f[0] === 'A' && (f.length === 2 || f.length === 3)) {
                out.installed[unhex(f[1])] = true;
                if (f[2] === 'true') out.disabled[unhex(f[1])] = true;
                out.installedCount++;
            } else if (f[0] === 'B' && f.length === 4) {
                var labelled = unhex(f[1]);
                if (APP_ID.test(labelled)) out.tvPlusApps[labelled] = {label: unhex(f[2]), hidden: f[3] === 'true'};
            } else if (f[0] === 'V' && f.length >= 3) {
                // The raw vconftool answer, as privacy.js reads it: "<key>, value = <value> (<type>)".
                var vm = VCONF_VALUE_RE.exec(f.slice(2).join('|'));
                if (vm) out.vconf[f[1]] = vm[1].trim();
            } else if (f[0] === 'T' && f.length === 4) {
                if (!out.antenna && SVC_ID_RE.test(f[1]) && DIGITS_ONLY_RE.test(f[2]) && DIGITS_ONLY_RE.test(f[3])) out.antenna = {svcId: f[1], major: +f[2], minor: +f[3]};
            } else if (f[0] === 'L' && f.length === 3) {
                var link = unhex(f[2]).trim(), linkApp = unhex(f[1]);
                if (APP_ID.test(linkApp) && hbbtvLink.validLink(link)) out.hbbtvLinks[linkApp] = link;
            }
        } catch (e) { /* skip the line */ }
    });
    out.sources = inputSources.newestWins(sourceFiles);
    out.tvPlus = tvPlusState(out.vconf);
    return out;
}

// What the firmware says about TV Plus, from the three vconf values: whether it is supported (null when the key could not be read),
// how many TV Plus channels it knows, and the app ids its own mapping names. Nothing here decides anything; tvPlusStandalone does.
function tvPlusState(vconf) {
    vconf = vconf || {};
    var support = vconf[TVPLUS_SUPPORT_KEY], count = vconf[TVPLUS_VIRTUAL_KEY], mapping = vconf[TVPLUS_MAPPING_KEY];
    var appIds = [];
    if (typeof mapping === 'string' && mapping.indexOf('{') === 0) {
        try {
            var map = JSON.parse(mapping);
            if (map && typeof map === 'object' && !Array.isArray(map)) Object.keys(map).forEach(function (id) {
                // Only the keys: the value is the live TV app the standalone one stands for, which Vetro already knows.
                if (APP_ID.test(id) && id !== VIEWER && appIds.indexOf(id) < 0) appIds.push(id);
            });
        } catch (e) { /* not JSON on this firmware: the label below answers instead */ }
    }
    return {
        support: VCONF_TRUE_RE.test(support || '') ? true : VCONF_FALSE_RE.test(support || '') ? false : null,
        virtualServices: DIGITS_ONLY_RE.test(count || '') ? +count : null,
        appIds: appIds
    };
}

// Whether TV Plus can be opened at all: the TV says it is supported and has channels, and the Quick settings TV Plus group is not disabled.
function tvPlusReady(parsed) {
    var state = (parsed && parsed.tvPlus) || {}, off = (parsed && parsed.disabled) || {};
    if (state.support !== true || !(state.virtualServices > 0)) return false;
    return !TVPLUS_GROUP_APPS.some(function (id) { return off[id] === true; });
}

// The TV's own standalone Samsung TV Plus app, or null to leave the tile as it is (Samsung's live TV app alone, today's behaviour).
// Never a hard-coded id: the firmware's mapping first, then a package that calls itself Samsung TV Plus and is hidden from Home, which
// is what that app is. Only when the TV says TV Plus is supported and has channels, the app is installed, and neither it nor the
// Quick settings TV Plus group is disabled.
function tvPlusStandalone(parsed) {
    if (!tvPlusReady(parsed)) return null;
    var state = parsed.tvPlus, off = parsed.disabled || {};
    var known = parsed.installedCount >= MIN_PACKAGES;      // a short package list says nothing about what is installed
    var candidates = (state.appIds || []).slice();
    Object.keys(parsed.tvPlusApps || {}).sort().forEach(function (id) {
        var row = parsed.tvPlusApps[id];
        if (row && row.hidden === true && TVPLUS_LABEL_RE.test(String(row.label || '').trim()) && candidates.indexOf(id) < 0) candidates.push(id);
    });
    return candidates.filter(function (id) {
        return APP_ID.test(id) && id !== VIEWER && id !== TVPLUS_DEEPLINKER && !off[id] && !(known && !parsed.installed[id]);
    })[0] || null;
}

// The tile asks Vetro TV Tuner for a TV Plus channel (twelfth column "tvplus") when TV Plus is ready and no standalone app can open it:
// Samsung's live TV app alone plays whatever it played last (an antenna channel on the Q80A). The tile still opens that app, so a dock
// with no tuner listening does exactly what it did before.
function tvPlusViaTuner(parsed) { return tvPlusReady(parsed) && !tvPlusStandalone(parsed); }

// A service id the dock can use: digits with an optional sign, inside the signed 64-bit range the database column has (the dock parses it
// as a signed 64-bit number and drops anything else). Compared as big integers, so the two ends of the range are not rounded away.
function validSvcId(value) {
    var v = String(value == null ? '' : value);
    if (!SVC_ID_RE.test(v)) return false;
    try {
        var n = BigInt(v);
        return n >= BigInt(SVC_ID_MIN) && n <= BigInt(SVC_ID_MAX);
    } catch (e) { return v.replace('-', '').length < 19; }   // no BigInt: 18 digits always fit
}

// The service id of the antenna channel a TV-source tile lands on, or null when the TV's channel database said nothing.
function antennaSvcId(parsed) {
    var a = parsed && parsed.antenna;
    return a && validSvcId(a.svcId) ? String(a.svcId) : null;
}

function slugify(text) {
    var s = String(text).toLowerCase().replace(NON_ALNUM_RE, '-').replace(EDGE_DASHES_RE, '').slice(0, 36);
    return s || 'app';
}

function cleanLabel(text, fallback) {
    var s = String(text || '').replace(LABEL_CONTROL_RE, ' ').replace(LABEL_SPACES_RE, ' ').trim().slice(0, 40).trim();
    return s || fallback;
}

// Physical inputs share their identity with dashboard selection and remapping.
// On a monitor the cache, rather than a four-HDMI TV template, decides which
// ports exist. The native switch icon is independent of optional tile artwork.
function sourceEntries(parsed, options) {
    var svcId = antennaSvcId(parsed);
    return inputSources.normalize(parsed.sources).map(function (source) {
        var useImages = options && options.useSourceImages === true && source.sourceType >= 13;
        var icon = useImages && sourceIconOk(source.displayIcon) ? source.displayIcon : null;
        // No picture of the recognised device: the generic one for its type, if the TV has it (the first that exists is taken in existing()).
        var twins = useImages && !icon ? (source.displayTwins || []).filter(sourceIconOk) : [];
        return {slug: source.slug, label: source.name, inputLabel: source.inputLabel,
            appId: source.rowKey, icon: icon, iconTwins: twins.length ? twins : null, sourceIcon: source.sourceIcon, sourceIcons: source.sourceIcons, killFirst: null, key: source.rowKey, present: source.present,
            // The TV source is the one with channels: the same landing channel the Live TV tile uses (the Sources page's TV entry had
            // the same dead press on a Samsung TV Plus channel).
            svcId: source.sourceType === 0 ? svcId : null};
    });
}

// Same order as Samsung's row. Apps the registry does not know, hidden ones and anything with an
// unusable id are left out and listed in `skipped`, so the page can say why a row is missing.
function youtubeIcon(parsed) {
    var found = null;
    Object.keys(parsed.registry).forEach(function (id) {
        var r = parsed.registry[id];
        if (!found && !r.hidden && YOUTUBE_ICON_RE.test(r.title.trim()) && !TIZENTUBE.test(r.appId) && parsed.icons[id]) found = parsed.icons[id];
    });
    return found;
}

function build(parsed, options) {
    options = options || {};
    var entries = [], skipped = [], slugs = {}, inputs = sourceEntries(parsed, options), seenPorts = {}, inputSlugs = {};
    // An input's tile in the row is drawn with the launcher's own picture of that slug (res/icons/in-hdmi2.png): an app whose name
    // happens to slug the same way gets another one, so the input never loses its picture.
    inputs.forEach(function (source) { inputSlugs[source.slug] = true; });
    function make(slug, label, appId, icon, key) {
        var base = slug, n = 2, input = typeof key === 'string' && key.indexOf('source:') === 0;
        while (slugs[slug] || RESERVED_SLUGS.indexOf(slug) >= 0 || (!input && inputSlugs[slug])) slug = base.slice(0, 36) + '-' + n++;
        slugs[slug] = true;
        var made = {slug: slug, label: label, appId: appId, icon: icon || null, killFirst: null, key: key || (appId ? 'app:' + appId : null)};
        // All apps and a customised row also pass here; they used to bypass
        // the Samsung-row-only TizenTube correction below.
        if (options.fixTizenTube && TIZENTUBE.test(appId || '')) {
            made.killFirst = COBALT_YOUTUBE;
            made.icon = youtubeIcon(parsed) || made.icon;
        }
        if (appId && parsed.hbbtvLinks && parsed.hbbtvLinks[appId]) made.hbbtvLink = parsed.hbbtvLinks[appId];
        return made;
    }
    function add(slug, label, appId, icon, key) {
        var e = make(slug, label, appId, icon, key);
        entries.push(e);
        return e;
    }
    // A registry row without a package behind it is a leftover of an uninstall that did not go through Samsung's own path.
    // The package list is only trusted when it came back whole: a short answer must not empty the dock.
    function uninstalled(reg) { return parsed.installedCount >= MIN_PACKAGES && !parsed.installed[reg.appId]; }
    var offApps = parsed.disabled || {};   // apps disabled on the TV: no tile (a caller that built `parsed` by hand may not have the list)
    parsed.order.forEach(function (item) {
        if (entries.length >= MAX_ENTRIES - SYSTEM_ROWS.length) { skipped.push({item: item, reason: 'The dock holds ' + MAX_ENTRIES + ' entries'}); return; }
        var kind = item.slice(0, item.indexOf('@')), ident = item.slice(item.indexOf('@') + 1);
        if (kind === 's/source.layer.hdmi') {
            if (options.showHomeSources !== true) return;
            if (!/^HDMI[1-4]$/.test(ident)) { skipped.push({item: item, reason: 'Unknown HDMI source'}); return; }
            if (seenPorts[ident]) return;
            seenPorts[ident] = true;
            var source = inputs.filter(function (input) { return input.appId === 'source:' + (12 + +ident.slice(4)); })[0];
            if (!source) { skipped.push({item: item, reason: 'Input is not present on this device'}); return; }
            var tile = add(source.slug, source.label, source.appId, source.icon, 'source:' + source.appId.slice(7));
            tile.sourceIcon = source.sourceIcon;
            tile.sourceIcons = source.sourceIcons;
            tile.iconTwins = source.iconTwins;
            tile.svcId = source.svcId;
            if (source.altIcon) tile.altIcon = source.altIcon;
            return;
        }
        if (kind === 's/livetv') {
            var live = LIVE[ident];
            if (!live) { skipped.push({item: item, reason: 'Unknown live source'}); return; }
            // Samsung TV Plus: the TV's own standalone app when it has one that is ready to use, with Samsung's live TV app as the
            // fallback the dock already tries when a launch is refused (dock/src/Program.cs, LaunchApp). The row key stays live:TVPLUS,
            // so a user's own row keeps the tile wherever they put it.
            var target = live.target || VIEWER, fallback = null;
            var viaTuner = false;
            if (ident === 'TVPLUS') {
                var standalone = tvPlusStandalone(parsed);
                if (standalone) { target = standalone; fallback = VIEWER; }
                else viaTuner = tvPlusViaTuner(parsed);
                // Only worth saying when the TV says it supports TV Plus: every other TV simply keeps the tile it has always had.
                if (!standalone && parsed.tvPlus && parsed.tvPlus.support === true) skipped.push({item: item, reason: viaTuner
                    ? 'Samsung TV Plus is supported but its own app was not found: the tile opens Samsung\'s live TV app and asks Vetro TV Tuner for a TV Plus channel'
                    : 'Samsung TV Plus is supported but its own app was not found: the tile opens Samsung\'s live TV app'});
            }
            var liveEntry = add(live.slug, live.label, target, live.iconPackage && parsed.packageIcons[live.iconPackage], 'live:' + ident);
            if (fallback) liveEntry.fallback = fallback;
            if (viaTuner && target === VIEWER) liveEntry.tvPlusTuner = true;
            // Live TV is the TV source: the channel it lands on when Samsung's app is already on that source (a TV Plus channel).
            if (ident === 'RF') liveEntry.svcId = antennaSvcId(parsed);
            if (live.altIcon) liveEntry.altIcon = live.altIcon;
            return;
        }
        if (kind !== 'd/webapp') { skipped.push({item: item, reason: 'Unsupported entry'}); return; }
        var reg = Object.prototype.hasOwnProperty.call(parsed.registry, ident) ? parsed.registry[ident] : null;
        if ((!reg || (!reg.hidden && uninstalled(reg))) && ident === OFFICIAL_YOUTUBE_ROW && parsed.installedCount >= MIN_PACKAGES && parsed.installed[COBALT_YOUTUBE]) {
            add('youtube', 'YouTube', COBALT_YOUTUBE, parsed.icons[ident]);
            return;
        }
        if (!reg) { skipped.push({item: item, reason: 'Not installed'}); return; }
        if (reg.hidden) { skipped.push({item: item, reason: 'Hidden in the registry'}); return; }
        if (!APP_ID.test(reg.appId)) { skipped.push({item: item, reason: 'Unusable app id'}); return; }
        if (uninstalled(reg)) { skipped.push({item: item, reason: 'Not installed'}); return; }
        if (offApps[reg.appId]) { skipped.push({item: item, reason: 'Disabled'}); return; }
        var entry = add(slugify(reg.title), cleanLabel(reg.title, reg.appId), reg.appId, parsed.icons[ident] || parsed.packageIcons[reg.appId]);
        if (options.fixTizenTube && TIZENTUBE.test(reg.appId)) {
            entry.killFirst = COBALT_YOUTUBE;
            var yt = youtubeIcon(parsed);
            if (yt) entry.icon = yt; else skipped.push({item: entry.slug, reason: 'No YouTube icon found; the app\'s own icon is used'});
        }
    });
    // Without a csfs row (the 2022 Home), the row above is at best the "recent" strip: every other visible
    // app of the registry follows, by title, so the dock shows the same apps as the Home's app list.
    // With Fix TizenTube on and TizenTube in the row, the TizenTube tile stands in for Samsung's YouTube and
    // already uses its icon, so YouTube itself is not appended.
    if (parsed.rowFrom !== 'csfs') {
        var present = {}, inOrder = {};
        var standIn = options.fixTizenTube && entries.some(function (e) { return TIZENTUBE.test(e.appId); });
        entries.forEach(function (e) { present[e.appId] = true; });
        parsed.order.forEach(function (item) { if (item.indexOf('d/webapp@') === 0) inOrder[item.slice(9)] = true; });
        Object.keys(parsed.registry).filter(function (id) { return !inOrder[id]; }).map(function (id) { return {id: id, reg: parsed.registry[id]}; })
            .filter(function (x) { return !x.reg.hidden && APP_ID.test(x.reg.appId) && !uninstalled(x.reg) && !offApps[x.reg.appId] && !present[x.reg.appId] && !/^vetrotvapp(\.|$)/.test(x.reg.appId); })
            .filter(function (x) { return !(standIn && YOUTUBE_ICON_RE.test(x.reg.title.trim()) && !TIZENTUBE.test(x.reg.appId)); })
            .sort(function (a, b) { return a.reg.title.localeCompare(b.reg.title); })
            .forEach(function (x) {
                if (entries.length >= MAX_ENTRIES - SYSTEM_ROWS.length) { skipped.push({item: x.reg.appId, reason: 'The dock holds ' + MAX_ENTRIES + ' entries'}); return; }
                present[x.reg.appId] = true;
                add(slugify(x.reg.title), cleanLabel(x.reg.title, x.reg.appId), x.reg.appId, parsed.icons[x.id] || parsed.packageIcons[x.reg.appId]);
            });
    }
    // Custom tiles join Samsung's row at its end, as a newly installed app does: the user's own order then places them, and one taken out
    // of the row (hold OK, Down) stays in All apps, where it can be added again. appId tile:<id> tells the launcher to hand the press to Vetro.
    (Array.isArray(options.tiles) ? options.tiles : []).forEach(function (t) {
        if (!t || !TILE_ID.test(t.id) || !cleanLabel(t.label, '')) return;
        if (entries.length >= MAX_ENTRIES - SYSTEM_ROWS.length) { skipped.push({item: 'tile:' + t.id, reason: 'The dock holds ' + MAX_ENTRIES + ' entries'}); return; }
        add(slugify(t.label), cleanLabel(t.label, t.id), 'tile:' + t.id, null, 'tile:' + t.id);
    });
    // Every app the user can put in the row (the All apps page): Samsung's row as it is, then each visible app of the registry
    // that Samsung's own Apps screen would list (app_featured 1 or 2, installed, not hidden, not Vetro), one entry per key.
    var samsungKeys = entries.map(function (e) { return e.key; });
    var pool = {}, poolList = [];
    entries.forEach(function (e) { if (e.key && !pool[e.key]) { pool[e.key] = e; poolList.push(e); } });
    Object.keys(parsed.registry).forEach(function (id) {
        var reg = parsed.registry[id], key = 'app:' + reg.appId;
        if (reg.hidden || pool[key] || !APP_ID.test(reg.appId) || VETRO_APP.test(reg.appId) || uninstalled(reg) || offApps[reg.appId]) return;
        if (reg.featured !== null && reg.featured !== undefined && reg.featured !== 1 && reg.featured !== 2) return;
        var e = make(slugify(reg.title), cleanLabel(reg.title, reg.appId), reg.appId, parsed.icons[id] || parsed.packageIcons[reg.appId], key);
        pool[key] = e; poolList.push(e);
    });
    // Every input of the Sources page can be put in the row (hold OK there), whether or not it is on Samsung's row and whatever
    // showHomeSources says (that option only decides whether the sources on Samsung's row arrive in the row by themselves). Made after
    // everything above, so a Home-row source keeps its own slug; the tile is the one that option makes. These belong to the Sources page,
    // not to All apps: they stay out of poolList (a Home-row source with the option on is already in it, and is not made twice).
    var sourceTiles = [];
    inputs.forEach(function (source) {
        if (pool[source.key]) return;
        var e = make(source.slug, source.label, source.appId, source.icon, source.key);
        e.sourceIcon = source.sourceIcon;
        e.sourceIcons = source.sourceIcons;
        e.iconTwins = source.iconTwins;
        e.svcId = source.svcId;
        pool[source.key] = e; sourceTiles.push(e);
    });
    // The user's own row (Vetro's dock state, never Samsung's .appLayerCache): their order first, then whatever Samsung's row
    // holds that they have not placed (a newly installed app arrives at the end), without the ones they took out; custom names.
    var row = options.row && typeof options.row === 'object' ? options.row : null;
    if (row) {
        var hidden = {}, used = {}, out = [];
        (Array.isArray(row.hidden) ? row.hidden : []).forEach(function (k) { hidden[k] = true; });
        // exact: the row is the order and nothing else (the launcher sent it whole); every other tile of Samsung's row is taken out.
        if (row.exact) entries.forEach(function (e) { if ((row.order || []).indexOf(e.key) < 0) hidden[e.key] = true; });
        (Array.isArray(row.order) ? row.order : []).forEach(function (k) {
            if (pool[k] && !hidden[k] && !used[k] && out.length < MAX_ENTRIES - SYSTEM_ROWS.length) { used[k] = true; out.push(pool[k]); }
        });
        entries.forEach(function (e) {
            if (used[e.key] || hidden[e.key]) return;
            if (out.length >= MAX_ENTRIES - SYSTEM_ROWS.length) { skipped.push({item: e.slug, reason: 'The dock holds ' + MAX_ENTRIES + ' entries'}); return; }
            used[e.key] = true; out.push(e);
        });
        entries = out;
    }
    var labels = row && row.labels && typeof row.labels === 'object' ? row.labels : {};
    poolList.concat(sourceTiles).forEach(function (e) { if (typeof labels[e.key] === 'string' && cleanLabel(labels[e.key], '')) e.label = cleanLabel(labels[e.key], e.label); });
    // The names and pictures the user gave tiles in the dashboard (Launcher > Tiles), by row key, over everything above. A custom tile keeps
    // its own name (its editor changes it). The tile's own icon stays the one used when the picture file is gone.
    var looks = options.looks && typeof options.looks === 'object' ? options.looks : {};
    // The Sources page's own list (inputs) gets them too, so an input named "PS5" with its picture reads the same on both pages.
    poolList.concat(sourceTiles, inputs).forEach(function (e) {
        var look = e.key && Object.prototype.hasOwnProperty.call(looks, e.key) ? looks[e.key] : null;
        if (!look || typeof look !== 'object') return;
        if (typeof look.name === 'string' && cleanLabel(look.name, '') && e.key.indexOf('tile:') !== 0) {
            e.label = cleanLabel(look.name, e.label);
            if (e.inputLabel) e.inputLabel = e.label;
        }
        if (typeof look.picture === 'string' && PICTURE_HASH.test(look.picture) && iconOk(picturePath(e.key, look.picture))) {
            if (e.icon && !e.altIcon) e.altIcon = e.icon;
            e.icon = picturePath(e.key, look.picture);
            delete e.iconTwins;
        }
    });
    // A plugin that claims an app (manifest "intercepts") takes over its tile: the dock asks Vetro to start it instead of
    // starting it itself. Only the flag goes into the list, never anything the plugin wrote. The viewer is Live TV, not an app.
    var claimed = options.intercepted || {};
    poolList.forEach(function (e) {
        if (e.appId !== VIEWER && shardTargetAppId(claimed, e.appId)) e.viaShard = true;
    });
    // Apps the user hid from All apps (the dashboard's Launcher > Tiles) leave the page before its cap, so they never take a place. They are
    // written into its list as comment lines, which the launcher skips, so the dashboard can still list them and show them again.
    var offAll = {};
    (Array.isArray(options.allAppsHidden) ? options.allAppsHidden : []).forEach(function (k) { if (typeof k === 'string') offAll[k] = true; });
    var byLabel = function (a, b) { return a.label.localeCompare(b.label); };
    // Only a package list that came back whole says TV-Store is there; without it the pill stays Samsung's store.
    var tvStore = !!(parsed.installed && parsed.installed[TV_STORE]) && !offApps[TV_STORE];
    var appStore = tvStore && options.appStore !== 'samsung' ? 'tvstore' : 'samsung';
    // When TV-Store has the store pill, Samsung's store keeps a tile in the A-Z list: it used to be only the pill's fallback, so with
    // TV-Store chosen there was no way into Samsung's store from the launcher (Q80A, 2026-12-17). A system launch, as its pill is.
    // Not in poolList: it is no row tile, only a way into the store from All apps.
    var allPool = poolList;
    if (appStore === 'tvstore' && parsed.installed && parsed.installed[SAMSUNG_STORE] && !offApps[SAMSUNG_STORE]) {
        var samsungStore = make('samsung-store', SAMSUNG_STORE_LABEL, 'sys:' + SAMSUNG_STORE, parsed.packageIcons[SAMSUNG_STORE], 'app:' + SAMSUNG_STORE);
        allPool = poolList.concat([samsungStore]);
    }
    var allApps = allPool.filter(function (e) { return !offAll[e.key]; }).sort(byLabel).slice(0, MAX_ENTRIES - 2);
    // The dock draws the system entries that end the list as pills (Catalog.GroupStart): the store tile, a system launch, must not be
    // the last app or it would join Settings and the store pill. It goes one place up then.
    var last = allApps.length - 1;
    if (last > 0 && allApps[last].appId === 'sys:' + SAMSUNG_STORE) allApps.splice(last - 1, 2, allApps[last], allApps[last - 1]);
    var allAppsHidden = allPool.filter(function (e) { return offAll[e.key]; }).sort(byLabel);
    var usbDrives = parsed.installedCount >= MIN_PACKAGES && !!(parsed.installed && parsed.installed[MY_CONTENTS]) && !offApps[MY_CONTENTS];
    return {entries: entries, allApps: allApps, allAppsHidden: allAppsHidden, samsungKeys: samsungKeys, inputs: inputs, connectedSourcesOnly: options.connectedSourcesOnly === true, hideTvSource: options.hideTvSource === true, skipped: skipped, homeApp: parsed.homeApp || null,
        homeShortcut: homeShortcut(options.homeShortcut), tvStoreInstalled: tvStore, appStore: appStore, usbDrives: usbDrives};
}

// Fourth column: the app the dock tries when the tile's own app will not start (the standalone Samsung TV Plus app falls back to
// Samsung's live TV app, which is what the tile was before). It is empty for every other tile, as it has always been.
// Seventh column: "shard" when a plugin has taken the tile over. An older dock ignores the column and starts the app itself.
// Eighth: the row key the dock sends back when the user moves, removes or adds a tile (an older dock ignores it).
// Ninth: the app's HbbTV link (#200), which the dock sends to the HbbTV app instead of starting the widget (an older dock ignores it).
// Tenth: the input's native launch icon, independent of the tile's optional artwork.
// Eleventh: the service id of the antenna channel a TV-source tile lands on, for the one case Samsung's app ignores the source request
// (it is already on that source, playing a TV Plus channel). An older dock ignores the column and switches source as before.
// Twelfth: "tvplus" on the Samsung TV Plus tile that opens Samsung's live TV app and asks Vetro TV Tuner for a TV Plus channel (tvPlusViaTuner).
// An older dock ignores the column and opens Samsung's app as before.
var TVPLUS_TUNER_WORD = 'tvplus';
function entryLine(e, label) { return [e.slug, label || e.label, e.appId, e.fallback && APP_ID.test(e.fallback) ? e.fallback : '', e.icon || '', e.killFirst || '', e.viaShard ? 'shard' : '', e.key && ROW_KEY.test(e.key) ? e.key : '', e.hbbtvLink && hbbtvLink.validLink(e.hbbtvLink) ? e.hbbtvLink : '', inputSources.sourceIconOk(e.sourceIcon) ? e.sourceIcon : '', validSvcId(e.svcId) ? String(e.svcId) : '', e.tvPlusTuner === true && e.appId === VIEWER ? TVPLUS_TUNER_WORD : ''].join('\t').replace(TRAILING_TABS_RE, ''); }
// An app hidden from All apps: its line behind this mark, a comment for the launcher.
var HIDDEN_PREFIX = '#hidden\t';
function allAppsTsv(built) {
    return ['# Every app the launcher\'s All apps page lists, by name; written by Vetro, rebuilt with the app list']
        .concat((built.allApps || []).map(function (e) { return entryLine(e); }))
        .concat((built.allAppsHidden || []).map(function (e) { return HIDDEN_PREFIX + entryLine(e); }))
        .concat([SETTINGS_ROW, built.appStore === 'tvstore' ? TV_STORE_ROW : SAMSUNG_STORE_ROW]).join('\n') + '\n';
}
function inputsTsv(built) {
    var shown = (built.inputs || []).filter(function (e) { return !built.connectedSourcesOnly || e.present !== false; });
    // Without TV the list may be empty, and the dock answers an empty list with its built-in one (every port): TV then stays.
    var noTv = shown.filter(function (e) { return e.key !== 'source:0'; });
    if (built.hideTvSource && noTv.length) shown = noTv;
    return ['# Sources in physical port order'].concat(shown.map(function (e) { return entryLine(e, e.inputLabel); }))
        .concat(built.usbDrives ? [USB_ROW] : []).join('\n') + '\n';
}

function tsv(built) {
    var lines = ['# written by Vetro from the TV\'s own Home row; do not edit, it is rebuilt every time the dock starts'];
    built.entries.forEach(function (e) {
        lines.push(entryLine(e));
    });
    var system = SYSTEM_ROWS.map(function (row) {
        // The CoBA home launcher first, Samsung's older home app as the fallback the dock already knows.
        return built.homeApp ? row.replace('sys:com.samsung.tv.csfs', 'sys:' + built.homeApp + '\tcom.samsung.tv.csfs') : row;
    });
    if (built.homeShortcut) system[1] = ['customhome', built.homeShortcut.label, 'sys:' + built.homeShortcut.appId, HOME_APP].join('\t');
    return lines.concat(system).join('\n') + '\n';
}

// The registry can point at an icon that is no longer there (TV Plus does). One more read-only
// call keeps only the paths that exist; if it fails the paths stay and the dock copes with them.
function existing(execute, built) {
    var paths = [];
    var all = built.entries.concat(built.inputs || []);
    (built.allApps || []).forEach(function (e) { if (all.indexOf(e) < 0) all.push(e); });
    all.forEach(function (e) { [e.icon, e.altIcon, e.sourceIcon].concat(e.sourceIcons || [], e.iconTwins || []).forEach(function (p) { if (p && paths.indexOf(p) < 0) paths.push(p); }); });
    if (!paths.length) return Promise.resolve(built);
    var script = 'for p in ' + paths.map(function (p) { return "'" + p + "'"; }).join(' ') + '; do [ -f "$p" ] && echo "OK|$p"; done; true';
    return execute(wrap(script), 10000).then(function (r) {
        if (r.exit_code || r.timed_out) { all.forEach(function (e) { delete e.altIcon; delete e.sourceIcons; delete e.iconTwins; }); return built; }
        var ok = {};
        String(r.stdout || '').split('\n').forEach(function (l) { if (l.indexOf('OK|') === 0) ok[l.slice(3).trim()] = true; });
        all.forEach(function (e) {
            if (e.altIcon) {
                if (!(e.icon && ok[e.icon]) && ok[e.altIcon]) e.icon = e.altIcon;
                delete e.altIcon;
            }
            if (e.iconTwins) { if (!e.icon) e.icon = e.iconTwins.filter(function (icon) { return ok[icon]; })[0] || null; delete e.iconTwins; }
            if (e.sourceIcons) { e.sourceIcon = e.sourceIcons.filter(function (icon) { return ok[icon]; })[0] || null; delete e.sourceIcons; }
            else if (e.sourceIcon && !ok[e.sourceIcon]) e.sourceIcon = null;
            if (e.icon && !ok[e.icon]) { built.skipped.push({item: e.slug, reason: 'Icon file missing; a generic icon is used'}); e.icon = null; }
        });
        return built;
    }, function () { all.forEach(function (e) { delete e.altIcon; delete e.sourceIcons; delete e.iconTwins; }); return built; });
}

// Reads the TV and returns {tsv, count, skipped}. Throws when the Home row cannot be read at all,
// because a dock with no apps is worse than none.
function load(execute, options) {
    options = options || {};
    return execute(wrap(script()), 20000).then(function (r) {
        if (r.exit_code || r.timed_out) throw new Error(r.stderr || 'Home data unavailable');
        var parsed = parse(r.stdout);
        if (!parsed.order.length && parsed.rowFrom === 'csfs') throw new Error('The Home row is empty or unreadable');
        if (!parsed.order.length && !Object.keys(parsed.registry).length) throw new Error('The Home row and the app registry are empty or unreadable');
        if (!Object.keys(parsed.registry).length && parsed.installedCount >= MIN_PACKAGES) throw new Error('The app registry is empty or unreadable');
        var built = build(parsed, options);
        var filteredSources = options.showHomeSources !== true && parsed.order.some(function (entry) { return /^s\/source\.layer\.hdmi@HDMI[1-4]$/.test(entry); });
        if (!built.entries.length && !filteredSources) throw new Error('None of the Home row apps could be matched in the registry');
        return existing(execute, built).then(function (b) {
            return {tsv: tsv(b), inputsTsv: inputsTsv(b), allAppsTsv: allAppsTsv(b), count: b.entries.length, skipped: b.skipped, samsungKeys: b.samsungKeys, rowKeys: b.entries.map(function (e) { return e.key; }),
                appStore: b.appStore, tvStoreInstalled: b.tvStoreInstalled};
        });
    });
}

module.exports = {homeShortcut: homeShortcut, HOME_LABEL_MAX: HOME_LABEL_MAX, tvPlusState: tvPlusState, tvPlusStandalone: tvPlusStandalone, tvPlusViaTuner: tvPlusViaTuner, antennaSvcId: antennaSvcId, validSvcId: validSvcId, ATSC_DB: ATSC_DB, VIEWER: VIEWER, HIDDEN_PREFIX: HIDDEN_PREFIX, TILE_ID: TILE_ID, PICTURE_PREFIX: PICTURE_PREFIX, PICTURE_HASH: PICTURE_HASH, pictureName: pictureName, picturePath: picturePath, MY_CONTENTS: MY_CONTENTS, hbbtvLink: hbbtvLink, ROW_KEY: ROW_KEY, TV_STORE: TV_STORE, APP_STORES: APP_STORES, allAppsTsv: allAppsTsv, sourceEntries: sourceEntries, inputsTsv: inputsTsv, iconPathOk: iconOk, COBALT_YOUTUBE: COBALT_YOUTUBE, WRAPPER_YOUTUBE: WRAPPER_YOUTUBE, shardTargetAppId: shardTargetAppId, load: load, parse: parse, build: build, tsv: tsv, script: script, homeStoresScript: homeStoresScript, rowFromStores: rowFromStores, slugify: slugify, cleanLabel: cleanLabel};

