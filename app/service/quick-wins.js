'use strict';
// Quick wins that are not app groups: each one is a single, reversible change that frees memory
// or stops the TV from changing itself. Verified against the Q80A firmware (T-NKM2DEUC-2301.1)
// by reading its files; the effect of each change on a running TV has not been measured.
//
//   firmware  Not just "Auto update". The menu value (db/menu/support/softwareupdate/autoupdate) is read by the
//             SWU daemons, but it does not stop the background loop: SWUAutoUpgrade still chooses a background
//             strategy when it is 0, and three other services never look at it at all (app/package updates,
//             EMP/app-binary updates, VD system components). So this win blocks the whole update stack while it is
//             on: the SWU units, the Web App Service background updater, the EMP/app-binary manager, the VD system
//             update manager, the preview updater and the boot-time staged-image apply; it also turns the two vconf
//             switches off and removes the download markers. Masking is --runtime (the rootfs is mounted ro) and is
//             re-applied after every boot. The installers (swu-core-tv, swu-service) are stopped as well as masked:
//             the firmware has two complete boot slots (PLATFORM0/1, KERNEL0/1 in etc/include/partition.txt on 6.0,
//             6.5 and 9), so an interrupted write cannot damage the slot the TV is running, and SWU applies the image
//             while it downloads. The lock is also put in place before the TV's own boot services: AT-HUB runs
//             /opt/etc/parseinfo.sh as root at ~10 s, before the SWU timer (120 s) and the path-activated updaters,
//             so while the win is on that vendor script is replaced by a small awk one that applies the same lock
//             (the original is kept as parseinfo.sh.vetro-orig and restored when the win is turned off). It acts only
//             while the choice is saved and the app is still installed; it is installed only where the file is the
//             known one (or a bash script that writes /proc/target_version); on other firmware the lock still starts
//             with Vetro's root agent. swu-standalone.* is not masked (a mask could not reach it, see below).
//             Samsung's standalone update (#308, 6.0, 6.5 and 9 alike): any part of the update stack, its UI apps and
//             the library apps use (libSoftwareUpgradeAPI) can ask for it by writing STANDALONE_FLAG on the persistent
//             systemrw partition and restarting the TV. At the next start init.wrapper, before systemd, sees the file
//             and boots in "otn2.0" mode: /run/.standalone is created, bootmode-graphical (which starts starter.target,
//             so AT-HUB and Vetro) is skipped, and bootmode-swu-standalone isolates swu-standalone.target, where
//             SWUStandalone searches Samsung's OTN2 servers and installs, also an update it downloaded earlier and
//             postponed. No runtime mask survives that restart and no Vetro code runs in that boot, so while the lock
//             is on the file is not allowed to stay: it is removed when the lock is applied and at every boot, and a
//             runtime path unit (FW_GUARD, in /run like the masks) removes it as soon as it appears. The "otm" boot
//             (/mnt/systemrw/upgrade/.key) is the data migration after an OS upgrade has been written and is left alone.
//             The two hosts one owner blocked to stop the "update available" notice go into the local DNS filter's
//             list too (FW_DNS_HOSTS); the filter only exists while Vetro runs, so it is not there in that boot.
//             Evidence: topics/firmware-update-channels.md in the private wiki (dump + live Q80A, 2026-11-19 and
//             2026-11-20; standalone path from the 6.0, 6.5 and 9 trees, 2026-11-23). Tried on a Q80A fw 2310.0
//             after a cold reboot: the masks were in place 15 s after boot, before Vetro's service; other models are
//             not tried, and the standalone guard is not tried on a TV yet. A firmware update that lands anyway
//             replaces everything this win did.
//   multiscreen  Samsung's own unit com.samsung.tv.multiscreen.service has ConditionPathExists=! on
//             .../data/disable_preloading, so that file stops the preload at boot. The first Multi View
//             after that starts cold. Nothing is replaced: removing the file puts everything back.
//   ambient   ambient_start.sh (read-only, on the firmware image) waits 15 s after boot and then starts
//             AmbientApp in the background until app_launcher says "successfully launched", then exits.
//             The script stays as it is; Vetro stops the app once it is up, at every boot. A plain stop is not enough:
//             screend (Samsung's screen daemon) watches org.tizen.ambientapp and starts it again within seconds,
//             because the model has the firmware feature com.samsung/featureconf/ambient_screen_support.
//             So screend is stopped first, the app is killed, and screend is started again. On start screend does not
//             launch the app (only ambient_start.sh does, at boot), so it stays down. Measured on a Q80A: the app
//             stayed off for minutes with screend running again; a launch like ambient_start.sh's was caught and
//             stopped in 4 s. The picture is only flat while the app is on screen, nothing is left applied.
//   telemetry The services that watch what is on screen or send usage logs. contents-recognition-service is the
//             viewing-data (ACR) recogniser, canalysis, pisa and adagent are the analytics and ad agents,
//             mirroring-recognition-manager, contents-ui-detector-service and contents-ott-detector-service (the second
//             is started by contents-recognition-service, not by a unit; both find thumbnails and app screens in the picture), kpi-logging (remote key presses), emergency-log-transmitter and
//             devicetracker (health KPIs) report on use. canalysis-service and pisa-service have a
//             ConditionPathExists=! on a file in /opt/usr/share/systemd/system, so a file there keeps them off across
//             boots; the others are stopped now and at every boot. data-service, the collector that uploads KPI logs
//             to lcprd1.samsungcloudsolution.net, is started again over D-Bus by other components, so it is also
//             stopped but what ends its uploads is the local DNS filter entry for that host. Stops are queued with
//             --no-block: waiting for them can pass the 30 s the agent allows a command.
//
//   airplay   Samsung's own units com.samsung.tv.airplay-service(-2).service have ConditionPathExists=! on
//             /opt/usr/share/systemd/system/<unit name> (read in the Q80A firmware), so that file keeps the AirPlay
//             receiver from starting, also at boot. The hidden web app (<package>.AirPlayWebApp) is stopped now and
//             once after each boot if something starts it. Removing the files and starting the unit puts the
//             receiver back; Samsung starts the web app again when it is needed. While this is on, AirPlay and
//             Samsung's screen mirroring from Apple devices do not work.
//             Idea and first implementation by zabique (https://github.com/zabique/vetro, branch fork/extras,
//             tested there on a QN85A), re-written here for the Q80A.
//
//   masks     Units without a "do not start" file of their own are masked at runtime (one systemctl call: each call reloads systemd,
//             ~2 s at boot): when the switch is turned on, at ~10 s of every boot by the AT-HUB hook (as the update lock), and by the
//             root agent's boot pass where there is no hook. --runtime only: the masks live in /run and are gone at the next boot,
//             so a TV with Vetro removed or Restore run is untouched. A unit two choices want masked stays masked until both are off.
//             telemetry  also masks the units of its list that have no file (contents-recognition, kpi-logging, devicetracker...)
//                        plus abnormal_user_behavior and issue_report_agent (diagnostic reports; devicetracker and
//                        abnormal_user_behavior require the agent) and media-analytics-service. data-service is only stopped:
//                        other components start it over D-Bus, and a masked unit would make them wait for a timeout.
//             remotesupport  Samsung's remote support: remote-management (rmdemon), samsung-easy-support (ses-service),
//                        remote-shop-care-hub (rscmdemon), all D-Bus services started on demand. Remote PC (org.tizen.remotepc,
//                        the RDP client, also used by some root adapters) is left alone.
//             delivery   Samsung's background app delivery: was-background-update (path and service; the update lock masks it
//                        too) and, where they exist (2022 and later), the WAS app sync, app update and built-in upgrade apps,
//                        disabled like a group's members and enabled again when the switch is off.
//             wifipresence  com.samsung.tv.wifi-presence (phones nearby over Wi-Fi), opt-in: features that react to someone near
//                        the TV may stop working.
//             Ideas from samshush (https://github.com/elithrar/samshush, BSD-3), checked against the Q80A (fw 2310.0, 2026-11-21).
//
//   reclaimd  Optional protection for Vetro's launcher (tvlauncher-dotn), remote input bridge (SamsungTvRemote), root agent
//             (SamsungTvRootAg) and the TV compositor (enlightenment) against Samsung's memory reclaimer (reclaimd). Samsung protects
//             its own launcher via /etc/reclaimd/block_list (first_screen 0, where 0 skips reclaim passes by 15-char
//             /proc/<pid>/comm). Because the root agent runs in a private mount namespace, Vetro writes a copy in
//             /run/vetro-reclaimd-block_list with the matching SMACK label ("_"), bind-mounts it over /etc/reclaimd/block_list
//             inside PID 1's mount namespace via nsenter -t 1 -m, and restarts reclaimd.service. Everything lives in /run (gone
//             on reboot unless re-applied at boot) and turns off cleanly via nsenter -t 1 -m -- umount + reclaimd restart.
//             Measured on an S90C (Tizen 9): eliminates ~230 ms cold swap-in stalls (+1500-2800 majflt) when waking the Dock
//             after idle and keeps enlightenment and SamsungTvRootAg out of idle swap-out passes.
//
// HbbTV has its own module (hbbtv.js) because its menu value must be restored exactly.
var execError = require('./exec-error.js');
var fs = require('fs');
// Regular expressions compiled once at module load, not on every call.
var DOT_RE = /\./g;
var CR_END_RE = /\r$/;
var VCONF_INT32_RE = /value = (-?\d+) \(Int32\)/;
var VCONF_BOOL_RE = /value = (True|False) \(Boolean\)/;
var DIGITS_RE = /^\d+$/;
var UP_RE = /up/;
var ABSENT_RE = /\babsent\b/;
var BTIME_RE = /^btime (\d+)$/m;

var FILE = '/opt/usr/home/owner/share/vetro-quick-wins.json';
var AUTOUPDATE = 'db/menu/support/softwareupdate/autoupdate';
// Every service that can change the TV's own software. SWU: OTA/OTN firmware (timer, path, verifier, downloader,
// installer). was-background-update: app/package updates pushed in the background. fw-update-service and
// appbinary-manager: app-binary (EMP) downloads. vdsystem-update-manager: VD system components. preview-updater:
// Samsung's preview app. bootmode-system-update: applies an already staged image at boot.
var FWUNITS = ['swu-auto-upgrade.timer', 'swu-auto-upgrade.path', 'swu-auto-upgrade.service',
    'swu-verifier-tv.timer', 'swu-verifier-tv.service', 'swu-core-tv.service', 'swu-service.service',
    'was-background-update.path', 'was-background-update.service', 'fw-update-service.path', 'fw-update-service.service',
    'appbinary-manager.service', 'vdsystem-update-manager.timer', 'vdsystem-update-manager.service',
    'com.samsung.tv.preview-updater.service', 'bootmode-system-update.service',
    // The app-binary updater's D-Bus helper (org.tizen.tv.initdownload, 6.0 to 9): it signals that a download is ready.
    'fw-update-init-download.service'];
// Present on 6.0 and later; missing keys stay untouched.
var FWSERVICE = 'db/fw-update-service/service_onoff';
// Whether the update stack may hand an update to its standalone boot (see the header). Read by CSystemControl::m_isStandaloneOTNEnabled
// (6.0, 6.5 and 9): when an update does not fit in the TV's own storage, true skips the download in the normal session ("returning
// nullptr location to skip downloading in normal mode") so the standalone boot fetches it; false refuses it ("NOT allowed, throwing").
// False in the factory settings of all three, and on the Q80A; a persistent value, so it holds in the standalone boot too. The lock keeps
// it false and puts back true only if it was true when the lock was turned on.
var FW_STANDALONE_OTN = 'db/menu/support/softwareupdate/enable_standaloneOTN';
// Files the update stacks look at before they download or install. All on tmpfs; removing them is harmless.
var FWMARKERS = ['/tmp/fw_update_ready', '/tmp/.fw_download_ready', '/run/user/5001/.swu-auto-upgrade-launch'];
// Samsung's standalone update request (see the header). Absent in a normal boot: init.wrapper would have started the update instead.
var STANDALONE_FLAG = '/mnt/systemrw/org.tizen.tv.swu/data/tv/STANDALONE';
// When Samsung's update stack last looked for an update (YYYYMMDDTHHMMSS, the TV's clock), in the same folder. Read only, for the
// diagnostics: a TV whose lock is on should not search again, so the days since that search tell whether the lock holds.
var LAST_SEARCH = '/mnt/systemrw/org.tizen.tv.swu/data/tv/LastSearchingDate';
var LAST_SEARCH_RE = /^(\d{4})(\d{2})(\d{2})T\d{6}/;
// The runtime guard: a path unit that starts a oneshot removing the request as soon as it is written. In /run/systemd/system like the
// masks, so it is gone after a restart and put back by the hook and the boot pass. DefaultDependencies=no: the update stack restarts
// the TV right after the write, and the guard must not be one of the units the shutdown stops first.
var FW_GUARD_DIR = '/run/systemd/system';
var FW_GUARD = 'vetro-update-lock-guard';
var FW_GUARD_FILES = {
    path: '[Unit]\nDescription=Vetro update lock: Samsung standalone update request\nDefaultDependencies=no\n\n' +
        '[Path]\nPathExists=' + STANDALONE_FLAG + '\nUnit=' + FW_GUARD + '.service\n',
    // No start limit: a request written again and again must not push the service into its default 5-in-10-s limit, which would fail
    // the path unit and leave the guard dead until the next restart.
    service: '[Unit]\nDescription=Vetro update lock: remove the standalone update request\nDefaultDependencies=no\nStartLimitIntervalSec=0\n\n' +
        '[Service]\nType=oneshot\nExecStart=/bin/rm -f ' + STANDALONE_FLAG + '\n'
};
// Which version of the lock a TV has had applied. A newer one (2: the guard and fw-update-init-download) is applied again once in the
// same boot, so a TV that updated Vetro with the lock on reads "on" without the switch being turned off and on.
var FW_LOCK_REV = 2;
// Reported by one owner (2026-11-20): blocking both stopped the "update available" notice and nothing else broke. otn2 fits the OTN2
// search of the update stack by name; qoe's role is unknown. Neither is a string in the firmware: the servers are named at run time.
var FW_DNS_HOSTS = ['otn2.samsungcloudcdn.com', 'qoe.samsungcloud.tv'];
// The four markers the boot waits for (system graphical, user default, system delayed, user delayed). Creating them at
// ~10 s lets wait-target-done return immediately; the vendor units still fail, so their targets are not delayed.
var BOOT_MARKERS = ['/run/systemd/system/graphical.target.done', '/run/systemd/system/delayed.target.done',
    '/run/user/5001/systemd/default.target.done', '/run/user/5001/systemd/delayed.target.done'];
// The early root execution point (AT-HUB.service, ~10 s). The vendor script only writes /proc/target_version; the
// replacement does the same and applies quick boot and/or the update lock before the boot continues.
var FW_HOOK = '/opt/etc/parseinfo.sh';
var FW_HOOK_BAK = FW_HOOK + '.vetro-orig';
var FW_HOOK_MARK = 'VETRO_UPDATE_LOCK_HOOK';
// parseinfo.sh of the Q80A dump and live Q80A (805 bytes); other firmware is accepted only if it is still the same
// kind of script (bash, /proc/target_version, small), because the replacement is written over it.
var FW_HOOK_SHA = 'c6369e7dec69408e176daa252d436acf6f8e265f560504d8bd831c8023c71d61';
var MULTISCREEN_ID = 'com.samsung.tv.multiscreen';
var MULTISCREEN_FLAG = '/home/owner/apps_rw/com.samsung.tv.multiscreen/data/disable_preloading';
var AMBIENT_ID = 'org.tizen.ambientapp';
// Samsung's own background launch (ambient_start.sh), used to undo the win without opening the screen saver.
var AMBIENT_LAUNCH = 'U=$(tzplatform-get TZ_SYS_DEFAULT_USER | sed "s/TZ_SYS_DEFAULT_USER=//"); ' +
    'app_launcher -f ' + AMBIENT_ID + ' -u $(id -u $U) launchstyle background __APPFW_LAUNCH_TYPE_IDENTIFIER__ bg';
// Kill the app with screend out of the way, then bring screend back whatever happened.
var AMBIENT_OFF = 'if ' + running(AMBIENT_ID) + '; then systemctl stop screend; ' +
    'kill -9 $(pgrep -f "[A]mbientApp.dll") 2>/dev/null; sleep 1; systemctl start screend; fi';
// The analytics, ad and viewing-data agents. Names are the process names (15 characters at most) as ps shows them.
var TELEMETRY_DIR = '/opt/usr/share/systemd/system/';
var TELEMETRY_BRAKES = ['canalysis-daemon', 'pisa-service', 'vision-data-recognition-service'].map(function (n) { return TELEMETRY_DIR + n; });
var TELEMETRY_COND = '/tmp/eltlaunch.cond';
var TELEMETRY_UNITS = ['canalysis-service', 'pisa-service', 'adagent-service', 'contents-recognition-service',
    'mirroring-recognition-manager', 'contents-ui-detector-service', 'kpi-logging',
    'emergency-log-transmitter', 'devicetracker', 'abnormal_user_behavior', 'issue_report_agent', 'media-analytics-service', 'data-service'];
var TELEMETRY_PROCS = ['canalysis-daemo', 'pisa-service', 'adagent-servic', 'contents-recogn', 'mirroring-recog',
    'contents-ui-det', 'contents-ott-de', 'kpi-logging', 'emergencyLogTr', 'devicetracker', 'abnormal_user_b', 'issue_report_ag', 'media-analytics',
    'contents-cognit', 'screen-analysis', 'psid-checker'];
// The units of the list that have no "do not start" file: masked at runtime as well (see "masks" in the header).
// Tizen 9 (from #279 by swiezaczek, checked in the NKLD 0090 tree): contents-cognition-service-manager (content recognition,
// Restart=always), psid-checker (Samsung's advertising id), screen-analysis-service-manager (on some 2024-2025 models). A name this
// TV lacks is masked harmlessly. Not sp-kpi: it is the hardware fault monitor behind self-diagnosis (HDMI cables, USB/BT/Wi-Fi
// errors, chip temperature), runs on 2021 TVs too, and holds about 2 MiB on a Q80A.
// Started again when the switch is turned off, as #279 does (psid-checker is left to start on its own).
var TELEMETRY_T9_START = ['contents-cognition-service-manager', 'screen-analysis-service-manager'];
var TELEMETRY_MASK = ['contents-recognition-service', 'mirroring-recognition-manager', 'contents-ui-detector-service', 'kpi-logging',
    'emergency-log-transmitter', 'devicetracker', 'abnormal_user_behavior', 'issue_report_agent', 'media-analytics-service',
    'contents-cognition-service-manager', 'screen-analysis-service-manager', 'psid-checker'].map(function (u) { return u + '.service'; });
// The switches that are only masks (see the header). start: what is started again when the switch is turned off.
var MASK_WINS = {
    remotesupport: {units: ['remote-management.service', 'samsung-easy-support.service', 'remote-shop-care-hub.service'], start: []},
    delivery: {units: ['was-background-update.path', 'was-background-update.service'], start: ['was-background-update.path'],
        apps: ['org.tizen.was-appsync', 'org.tizen.was-appupdate', 'org.tizen.was-builtinupgrade']},
    wifipresence: {units: ['wifi-presence.path', 'wifi-presence.service'], start: ['wifi-presence.path', 'wifi-presence.service']}
};
var MASK_IDS = Object.keys(MASK_WINS);
var APP_ID_RE = /^[A-Za-z0-9_.-]{1,180}$/;
var PKGDB = '/opt/dbspace/.pkgmgr_parser.db';
// On the first boot poll, confirm org.tizen.ambientapp is actually installed on this TV; Tizen 9+ models do not ship it,
// so fail open to normal polling if sqlite3 is unavailable or busy, and mark the boot done immediately only when absent is confirmed.
var AMBIENT_FIRST_POLL = running(AMBIENT_ID) + ' && { echo up; exit 0; }\n' +
    'if [ -d /usr/apps/' + AMBIENT_ID + ' ] || [ -d /opt/usr/apps/' + AMBIENT_ID + ' ]; then echo down; exit 0; fi\n' +
    'c=$(sqlite3 -readonly -cmd ".timeout 3000" ' + PKGDB + ' "SELECT COUNT(*) FROM package_app_info WHERE app_id=\'' + AMBIENT_ID + '\';" 2>/dev/null)\n' +
    '[ "$c" = "0" ] && echo absent || echo down';
// One mask call, then the stops (as the update lock: systemd 244 masks a unit this firmware lacks with a warning and rc 0).
// bin: '/usr/bin/' in the boot hook, which names every program by its path.
function maskLines(units, bin) {
    var sc = (bin || '') + 'systemctl';
    return sc + ' mask --runtime ' + units.join(' ') + ' >/dev/null 2>&1 || for u in ' + units.join(' ') + '; do ' + sc + ' mask --runtime $u >/dev/null 2>&1; done; ' +
        sc + ' stop --no-block ' + units.join(' ') + ' >/dev/null 2>&1';
}
function unmaskLines(units, start) {
    return units.length ? 'systemctl unmask --runtime ' + units.join(' ') + ' >/dev/null 2>&1\nsystemctl reset-failed ' + units.join(' ') + ' >/dev/null 2>&1' +
        (start && start.length ? '\nfor u in ' + start.join(' ') + '; do systemctl start --no-block $u >/dev/null 2>&1; done' : '') : 'true';
}
var TELEMETRY_HOST = 'lcprd1.samsungcloudsolution.net';
var TELEMETRY_OFF = 'touch ' + TELEMETRY_BRAKES.join(' ') + ' ' + TELEMETRY_COND + '\n' + maskLines(TELEMETRY_MASK) + '\n' +
    'for u in ' + TELEMETRY_UNITS.join(' ') + '; do systemctl stop --no-block $u 2>/dev/null; done\nsleep 1\n' +
    'for n in ' + TELEMETRY_PROCS.join(' ') + '; do for p in $(pgrep -x $n); do kill -9 $p 2>/dev/null; done; done\n' +
    'sleep 2\ntrue';
// Only the "do not start" files Vetro put down (root's) are taken away: the package installer writes the same file, as app_fw, for a
// package that is disabled (libvd-tpk-installer; #279 by swiezaczek), and removing that one would let its unit start and fail.
var TELEMETRY_ON = 'for f in ' + TELEMETRY_BRAKES.join(' ') + '; do [ -e "$f" ] || continue; o=$(stat -c %u "$f" 2>/dev/null || ls -ln "$f" 2>/dev/null | awk \'{print $3}\'); ' +
    '[ "$o" = 0 ] && rm -f "$f"; done\nrm -f ' + TELEMETRY_COND + '\n' +
    'systemctl unmask --runtime ' + TELEMETRY_MASK.join(' ') + ' >/dev/null 2>&1\n' +
    'systemctl reset-failed 2>/dev/null\n' +
    'for u in ' + TELEMETRY_UNITS.slice(0, -1).concat(TELEMETRY_T9_START).join(' ') + '; do systemctl start --no-block $u 2>/dev/null; done\nsleep 1\ntrue';
// AirPlay (see the header). The web app's package id differs between stores and models; its app id always ends like this.
var AIRPLAY_UNITS = ['com.samsung.tv.airplay-service', 'com.samsung.tv.airplay-service-2'];
var AIRPLAY_FLAGS = AIRPLAY_UNITS.map(function (u) { return TELEMETRY_DIR + u; });
// A shell loop over the receiver's units that exist on this TV. Two generations are in the community reports: the 2020 and
// 2021 TVs have both units (airplay-service and airplay-service-2), 2022 and later only airplay-service-2. AirPlay is only
// offered when every unit that exists carries the ConditionPathExists=! line on its flag file (checked by AP below),
// because the file trick is read in the Q80A firmware and not known for any other generation.
function AIRPLAY_EACH(body, init) {
    return init + '; for u in ' + AIRPLAY_UNITS.join(' ') + '; do if systemctl cat $u.service >/dev/null 2>&1; then ' + body + '; fi; done;';
}
// Tizen 9 runs the receiver's app as com.samsung.tv.airplay-app-2 (#279 by swiezaczek, seen in the fleet's process lists).
var AIRPLAY_WEB_RUNNING = 'app_launcher -S 2>/dev/null | grep -qE "(\\.AirPlayWebApp|com\\.samsung\\.tv\\.airplay-app(-2)?)[[:space:]]"';
var AIRPLAY_WEB_STOP = 'for w in $(app_launcher -S 2>/dev/null | awk \'{print $1}\' | grep -E "(\\.AirPlayWebApp|^com\\.samsung\\.tv\\.airplay-app(-2)?)$"); do app_launcher -t "$w" >/dev/null 2>&1 || true; done';
var AIRPLAY_OFF = 'set -e\ntouch ' + AIRPLAY_FLAGS.join(' ') + '\n' +
    AIRPLAY_UNITS.map(function (u) { return 'systemctl stop --no-block ' + u + '.service >/dev/null 2>&1 || true'; }).join('\n') + '\n' +
    'sleep 1\n' + AIRPLAY_WEB_STOP + '\nsleep 1\ntrue';
var AIRPLAY_ON = 'rm -f ' + AIRPLAY_FLAGS.join(' ') + '\nsystemctl reset-failed ' + AIRPLAY_UNITS.map(function (u) { return u + '.service'; }).join(' ') + ' >/dev/null 2>&1\n' +
    AIRPLAY_UNITS.map(function (u) { return 'systemctl start --no-block ' + u + '.service >/dev/null 2>&1 || true'; }).join('\n') + '\nsleep 1\ntrue';
var RECLAIMD_TARGET = '/etc/reclaimd/block_list';
var RECLAIMD_STAGING = '/run/vetro-reclaimd-block_list';
var RECLAIMD_SERVICE = 'reclaimd.service';
var RECLAIMD_REV = 1;
var RECLAIMD_ENTRIES = ['tvlauncher-dotn 0', 'SamsungTvRemote 0', 'SamsungTvRootAg 0', 'enlightenment 0'];
var RECLAIMD_COMMS = RECLAIMD_ENTRIES.map(function (line) { return line.split(' ')[0]; });
var RECLAIMD_MOUNT_RE = '\\/vetro-reclaimd-block_list(\\/\\/deleted)?$';
var RECLAIMD_CHECK_EXPR = RECLAIMD_ENTRIES.map(function (line, i) {
    var p = line.split(' ');
    return 'if($1=="' + p[0] + '")e' + i + '=($2=="' + p[1] + '")';
}).join(';');
var RECLAIMD_ALL_ENTRIES = RECLAIMD_ENTRIES.map(function (_, i) { return 'e' + i; }).join('&&');
var RECLAIMD_READ = [
    'if command -v nsenter >/dev/null 2>&1 && systemctl show -p LoadState ' + RECLAIMD_SERVICE + ' 2>/dev/null | grep -q "^LoadState=loaded$" && nsenter -t 1 -m -- test -f ' + RECLAIMD_TARGET + ' 2>/dev/null; then',
    '  rm_a=$(systemctl is-active ' + RECLAIMD_SERVICE + ' 2>/dev/null || true)',
    '  rm_s=$(nsenter -t 1 -m -- awk \'NR==FNR{if($5=="' + RECLAIMD_TARGET + '"){m=1;v=($4 ~ /' + RECLAIMD_MOUNT_RE + '/)?1:0}next}{sub(/\\r$/,"");' + RECLAIMD_CHECK_EXPR + '}END{printf "1|%d|%d|%d",m+0,v+0,(' + RECLAIMD_ALL_ENTRIES + ')?1:0}\' /proc/self/mountinfo ' + RECLAIMD_TARGET + ' 2>/dev/null)',
    '  [ -n "$rm_s" ] && echo "RC|$rm_s|$rm_a" || echo "RC|0|0|0|0|"',
    'else',
    '  echo "RC|0|0|0|0|"',
    'fi'
].join('\n');
var IDS = ['firmware', 'quickboot', 'multiscreen', 'ambient', 'telemetry', 'airplay', 'reclaimd'].concat(MASK_IDS);
// Every unit whose state the read needs: the update lock's, the telemetry masks and the mask switches'.
var READ_UNITS = FWUNITS.concat(TELEMETRY_MASK).concat(MASK_IDS.reduce(function (all, id) { return all.concat(MASK_WINS[id].units); }, []))
    .filter(function (u, i, a) { return a.indexOf(u) === i; });
var DELIVERY_APPS_SQL = MASK_WINS.delivery.apps.map(function (id) { return "'" + id + "'"; }).join(',');
var BOOT_POLL_MS = 10000, BOOT_POLLS = 36, TELEMETRY_RETRY_MS = 45000, FIRMWARE_RETRY_MS = 30000;

function wrap(s) { return 'echo ' + Buffer.from(s).toString('base64') + ' | base64 -d | sh'; }
function check(r) {
    if (r.exit_code || r.timed_out) throw execError.failed(r, r.stderr || r.stdout || 'TV unavailable');
    return r.stdout || '';
}
function running(id) { return 'app_launcher -S 2>/dev/null | grep -q "^[[:space:]]*' + id.replace(DOT_RE, '\\.') + '[[:space:]]"'; }
// -t may exit non-zero when the app is already gone (the scripts run under set -e), and the process can take a
// moment to leave the list: wait up to 5 s.
function stop(id) {
    return 'if ' + running(id) + '; then app_launcher -t ' + id + ' || true; i=0; while ' + running(id) + ' && [ $i -lt 10 ]; do sleep 0.5; i=$((i+1)); done; fi';
}

var READ = [
    'echo "AU|$(vconftool get ' + AUTOUPDATE + ' 2>&1)"',
    'echo "FWS|$(vconftool get ' + FWSERVICE + ' 2>&1)"',
    'echo "SO|$(vconftool get ' + FW_STANDALONE_OTN + ' 2>&1)"',
    'systemctl show -p Id -p LoadState -p ActiveState ' + READ_UNITS.join(' ') + ' 2>/dev/null | awk -F= \'/^Id=/{id=$2} /^LoadState=/{l=$2} /^ActiveState=/{print "LS|" id "|" l "|" $2}\'',
    'sqlite3 -readonly ' + PKGDB + ' "SELECT \'DA|\'||app_id||\'|\'||app_disable FROM package_app_info WHERE app_id IN (' + DELIVERY_APPS_SQL + ');" 2>/dev/null',
    '[ -e ' + MULTISCREEN_FLAG + ' ] && echo "MS|1" || echo "MS|0"',
    running(MULTISCREEN_ID) + ' && echo "MR|1" || echo "MR|0"',
    running(AMBIENT_ID) + ' && echo "AR|1" || echo "AR|0"',
    'echo "TB|$(ls ' + TELEMETRY_BRAKES.join(' ') + ' 2>/dev/null | wc -l)"',
    'echo "TR|$(ps -eo comm | grep -c -E "^(' + TELEMETRY_PROCS.join('|') + ')$")"',
    AIRPLAY_EACH('n=$((n+1)); systemctl cat $u.service 2>/dev/null | grep -q "^ConditionPathExists=!' + TELEMETRY_DIR + '$u$" || bad=$((bad+1))', 'n=0; bad=0') +
        ' [ $n -gt 0 ] && [ $bad -eq 0 ] && echo "AP|1" || echo "AP|0"',
    AIRPLAY_EACH('[ -e ' + TELEMETRY_DIR + '$u ] || f=0', 'f=1') + ' echo "AF|$f"',
    AIRPLAY_EACH('systemctl is-active $u.service >/dev/null 2>&1 && a=active', 'a=inactive') + ' echo "AS|$a"',
    AIRPLAY_WEB_RUNNING + ' && echo "AW|1" || echo "AW|0"',
    '[ -f ' + FW_HOOK + ' ] && grep -q ' + FW_HOOK_MARK + ' ' + FW_HOOK + ' 2>/dev/null && echo "QB|1" || echo "QB|0"',
    'echo "GD|$(systemctl is-active ' + FW_GUARD + '.path 2>/dev/null)"',
    '[ -e ' + STANDALONE_FLAG + ' ] && echo "SF|1" || echo "SF|0"',
    'echo "SD|$(head -c 32 ' + LAST_SEARCH + ' 2>/dev/null)"',
    RECLAIMD_READ,
    'true'
].join('\n');

// Everything the wins depend on, from one read-only call. A line that is missing stays null.
function parse(text) {
    var out = {autoupdate: null, fwService: null, fwUnits: {}, multiscreenFlag: null, multiscreenRunning: null, ambientRunning: null, telemetryBrakes: null, telemetryRunning: null,
        airplayPresent: null, airplayFlag: null, airplayService: null, airplayWeb: null, quickbootHook: null, fwGuard: null, standaloneFlag: null, standaloneOtn: null, lastSearch: null, reclaimd: null, apps: {}};
    String(text || '').split('\n').forEach(function (line) {
        var f = line.replace(CR_END_RE, '').split('|');
        if (f[0] === 'AU') { var m = VCONF_INT32_RE.exec(f.slice(1).join('|')); if (m) out.autoupdate = Number(m[1]); }
        else if (f[0] === 'FWS') { var n = VCONF_INT32_RE.exec(f.slice(1).join('|')); if (n) out.fwService = Number(n[1]); }
        else if (f[0] === 'SO') { var b = VCONF_BOOL_RE.exec(f.slice(1).join('|')); if (b) out.standaloneOtn = b[1] === 'True'; }
        else if (f[0] === 'LS' && f[1]) out.fwUnits[f[1]] = {load: f[2] || '', active: f[3] || ''};
        else if (f[0] === 'MS') out.multiscreenFlag = f[1] === '1';
        else if (f[0] === 'MR') out.multiscreenRunning = f[1] === '1';
        else if (f[0] === 'AR') out.ambientRunning = f[1] === '1';
        else if (f[0] === 'TB' && DIGITS_RE.test(f[1])) out.telemetryBrakes = Number(f[1]);
        else if (f[0] === 'TR' && DIGITS_RE.test(f[1])) out.telemetryRunning = Number(f[1]);
        else if (f[0] === 'AP') out.airplayPresent = f[1] === '1';
        else if (f[0] === 'AF') out.airplayFlag = f[1] === '1';
        else if (f[0] === 'AS') out.airplayService = (f[1] || '').trim() === 'active';
        else if (f[0] === 'AW') out.airplayWeb = f[1] === '1';
        else if (f[0] === 'QB') out.quickbootHook = f[1] === '1';
        else if (f[0] === 'GD') out.fwGuard = (f[1] || '').trim() === 'active';
        else if (f[0] === 'SF') out.standaloneFlag = f[1] === '1';
        else if (f[0] === 'SD') { var d = LAST_SEARCH_RE.exec((f[1] || '').trim()); if (d) out.lastSearch = d[1] + '-' + d[2] + '-' + d[3]; }
        else if (f[0] === 'RC' && f.length >= 6) out.reclaimd = {available: f[1] === '1', mounted: f[2] === '1', vetroMount: f[3] === '1', entries: f[4] === '1', active: (f[5] || '').trim() === 'active'};
        else if (f[0] === 'DA' && APP_ID_RE.test(f[1] || '')) out.apps[f[1]] = (f[2] || '').trim() === 'true';
    });
    return out;
}

// Which boot this is. The kernel's boot_id alone is not enough: on a QN85A the same boot_id came back after a restart
// (the TV starts from a saved snapshot), so "already done in this boot" stayed true for good and the Ambient and
// viewing-data stops were skipped. The boot time in /proc/stat (btime) changes with every start, so both are used.
// If the clock is stepped during a boot, btime moves and the stops run one more time, which does no harm.
// Found by zabique (https://github.com/zabique/vetro, branch fork/extras).
function currentBoot() {
    var id = '', bt = '';
    try { id = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch (e) { /* unreadable: the other half is used */ }
    try { var m = BTIME_RE.exec(fs.readFileSync('/proc/stat', 'utf8')); if (m) bt = m[1]; } catch (e) { /* same */ }
    return id || bt ? id + '@' + bt : null;
}

function Wins(execute, options) {
    options = options || {};
    this.execute = execute;
    this.fs = options.fs || fs;
    this.file = options.file || FILE;
    this.sleep = options.sleep || function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
    this.bootId = options.bootId || currentBoot;
    // Only tests and older builds that do not offer the Ambient win set this: a saved choice is then not acted on.
    this.skipAmbient = !!options.skipAmbient;
    // The local DNS filter (local-dns.js): status() and apply(enabled, domains). Without it the host is not blocked.
    this.dns = options.dns || null;
    this.busy = false;
    this.changing = null;
}

// What Vetro itself switched on, and the values to put back. Plain JSON in the share folder.
Wins.prototype.load = function () {
    try {
        var o = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
        return {
            hbbtv: o.hbbtv === true, ambient: o.ambient === true, telemetry: o.telemetry === true, telemetryDns: o.telemetryDns === true, airplay: o.airplay === true,
            firmware: o.firmware === true, quickboot: o.quickboot === true, reclaimd: o.reclaimd === true,
            telemetryBoot: typeof o.telemetryBoot === 'string' ? o.telemetryBoot : null,
            autoupdatePrevious: Number.isInteger(o.autoupdatePrevious) && o.autoupdatePrevious > 0 ? o.autoupdatePrevious : null,
            fwServicePrevious: Number.isInteger(o.fwServicePrevious) ? o.fwServicePrevious : null,
            // true only when the lock found Samsung's standalone OTN switch on and turned it off: the only case Off puts it back.
            fwStandaloneOtnPrevious: o.fwStandaloneOtnPrevious === true,
            firmwareBoot: typeof o.firmwareBoot === 'string' ? o.firmwareBoot : null,
            ambientBoot: typeof o.ambientBoot === 'string' ? o.ambientBoot : null,
            reclaimdBoot: typeof o.reclaimdBoot === 'string' ? o.reclaimdBoot : null,
            remotesupport: o.remotesupport === true, delivery: o.delivery === true, wifipresence: o.wifipresence === true,
            telemetryDnsWasOn: o.telemetryDnsWasOn === true,
            // The delivery apps Vetro disabled itself: only these are enabled again when the switch is off.
            deliveryApps: Array.isArray(o.deliveryApps) ? o.deliveryApps.filter(function (id) { return MASK_WINS.delivery.apps.indexOf(id) >= 0; }) : [],
            // The update hosts Vetro itself added to the DNS filter's list with the lock: only these are taken out again.
            firmwareDnsAdded: Array.isArray(o.firmwareDnsAdded) ? o.firmwareDnsAdded.filter(function (h) { return FW_DNS_HOSTS.indexOf(h) >= 0; }) : [],
            firmwareDnsWasOn: o.firmwareDnsWasOn === true,
            firmwareRev: Number.isInteger(o.firmwareRev) && o.firmwareRev > 0 ? o.firmwareRev : 0
        };
    } catch (e) { return {hbbtv: false, ambient: false, telemetry: false, telemetryDns: false, airplay: false, firmware: false, quickboot: false, reclaimd: false, telemetryBoot: null, autoupdatePrevious: null, fwServicePrevious: null, fwStandaloneOtnPrevious: false, firmwareBoot: null, ambientBoot: null, reclaimdBoot: null,
        remotesupport: false, delivery: false, wifipresence: false, deliveryApps: [], telemetryDnsWasOn: false, firmwareDnsAdded: [], firmwareDnsWasOn: false, firmwareRev: 0}; }
};
Wins.prototype.save = function (patch) {
    var next = Object.assign(this.load(), patch), tmp = this.file + '.tmp';
    this.fs.writeFileSync(tmp, JSON.stringify(next) + '\n', {mode: 0o600});
    this.fs.renameSync(tmp, this.file);
    return next;
};
// Used by the HbbTV route, which does the work itself and only needs the choice remembered for the next boot.
Wins.prototype.remember = function (id, on) {
    if (id !== 'hbbtv' && id !== 'ambient' && id !== 'telemetry' && id !== 'airplay') throw Error('Unknown quick win');
    var patch = {}; patch[id] = !!on;
    return this.save(patch);
};

Wins.prototype.read = function () {
    var self = this, mine = this.load(), read = this.execute(wrap(READ), 10000);
    // The DNS filter's answer needs nothing from the TV read, and whether it is asked depends only on the saved choice:
    // start both together so the second does not wait for the first to come back.
    // One filter read serves both switches that put hosts in it.
    var dnsAsked = (mine.telemetry || mine.firmware) && self.dns ? self.dns.status().then(function (d) { return d; }, function () { return null; }) : null;
    function blocks(d, hosts) { return d ? !!(d.enabled && d.applied && hosts.every(function (h) { return d.domains.indexOf(h) >= 0; })) : null; }
    return read.then(function (r) {
        var s = parse(check(r));
        var firmware = s.autoupdate === null ? {status: 'unknown'} : fwState(s, wantedMasks(mine, 'firmware'));
        var multiscreen = s.multiscreenFlag === null ? {status: 'unknown'} : {status: s.multiscreenFlag ? 'on' : 'off', running: s.multiscreenRunning === true};
        var ambient = s.ambientRunning === null ? {status: 'unknown'}
            : {status: !mine.ambient ? 'off' : s.ambientRunning ? 'partial' : 'on', running: s.ambientRunning, chosen: mine.ambient};
        var telemetry = s.telemetryRunning === null ? {status: 'unknown'}
            : {status: !mine.telemetry ? 'off' : s.telemetryRunning ? 'partial' : 'on', running: s.telemetryRunning, brakes: s.telemetryBrakes, chosen: mine.telemetry};
        // on: the flag files are there and nothing of the receiver runs; partial: the files are there but something runs.
        var airplay = s.airplayPresent !== true || s.airplayFlag === null ? {status: 'unknown'}
            : {status: !s.airplayFlag ? 'off' : (s.airplayService || s.airplayWeb) ? 'partial' : 'on',
               running: s.airplayService === true || s.airplayWeb === true};
        var quickboot = s.quickbootHook === null ? {status: 'unknown'}
            : {status: !mine.quickboot ? 'off' : s.quickbootHook ? 'on' : 'partial', chosen: mine.quickboot};
        var reclaimd = reclaimdState(mine, s);
        telemetry.masked = TELEMETRY_MASK.filter(function (u) { return s.fwUnits[u] && s.fwUnits[u].load === 'masked'; }).length;
        var wins = {firmware: firmware, quickboot: quickboot, multiscreen: multiscreen, ambient: ambient, telemetry: telemetry, airplay: airplay, reclaimd: reclaimd};
        MASK_IDS.forEach(function (id) { wins[id] = maskState(id, mine, s); });
        if (!dnsAsked) return {ts: Date.now(), wins: wins};
        return dnsAsked.then(function (d) {
            if (mine.telemetry) telemetry.dnsBlocked = blocks(d, [TELEMETRY_HOST]);
            if (mine.firmware && firmware.status !== 'unknown') firmware.dnsBlocked = blocks(d, FW_DNS_HOSTS);
            return {ts: Date.now(), wins: wins};
        });
    });
};

Wins.prototype.apply = function (id, on) {
    var self = this;
    if (IDS.indexOf(id) < 0) return Promise.reject(Error('Unknown quick win'));
    if (typeof on !== 'boolean') return Promise.reject(Error('Invalid state'));
    if (this.busy) return Promise.reject(Error('A quick win is already being changed'));
    this.busy = true; this.changing = id;
    var task = Promise.resolve().then(function () {
        return MASK_WINS[id] ? self.maskWin(id, on) : id === 'firmware' ? self.firmware(on) : id === 'quickboot' ? self.quickboot(on) : id === 'multiscreen' ? self.multiscreen(on) : id === 'telemetry' ? self.telemetry(on) : id === 'airplay' ? self.airplay(on) : id === 'reclaimd' ? self.reclaimd(on) : self.ambient(on);
    });
    return task.then(function (result) { self.busy = false; self.changing = null; return result; }, function (e) { self.busy = false; self.changing = null; throw e; });
};

// A mask switch: unavailable on a TV that has none of its units or apps (the dashboard hides it); off unless chosen; on when every
// unit this TV has is masked and every app of its list is disabled; partial otherwise.
function maskState(id, mine, s) {
    var w = MASK_WINS[id];
    var units = w.units.filter(function (u) { var x = s.fwUnits[u]; return x && x.load && x.load !== 'not-found'; });
    var apps = (w.apps || []).filter(function (a) { return s.apps[a] !== undefined; });
    if (!units.length && !apps.length) return {status: 'unavailable'};
    var masked = units.filter(function (u) { return s.fwUnits[u].load === 'masked'; });
    var running = units.filter(function (u) { var a = s.fwUnits[u].active; return a === 'active' || a === 'activating'; });
    var appsOff = apps.filter(function (a) { return s.apps[a] === true; });
    var done = masked.length === units.length && appsOff.length === apps.length && !running.filter(function (u) { return /\.service$/.test(u); }).length;
    return {status: !mine[id] ? 'off' : done ? 'on' : 'partial', units: units.length, masked: masked.length, apps: apps.length, appsOff: appsOff.length,
        running: running.length};
}

// The units cannot be renamed (the rootfs is mounted ro) and a plain "disable" is overridden by their targets, so they
// are masked at runtime: /run/systemd/system is tmpfs, systemd honours it at once, and the mask is gone on reboot
// (bootFirmware puts it back). swu-standalone stays out of the list: a mask is gone by the time that boot starts, so the
// standalone request is kept off by the guard instead (see the header).
function fwState(s, keep) {
    var known = 0, masked = 0, running = 0;
    FWUNITS.forEach(function (u) {
        if (keep && keep.indexOf(u) >= 0) return;   // masked for another switch (delivery): not the lock's to count
        var x = s.fwUnits && s.fwUnits[u];
        if (!x || !x.load || x.load === 'not-found') return;
        known++;
        if (x.load === 'masked') masked++;
        if (x.active === 'active' || x.active === 'activating') running++;
    });
    // No service_onoff key means this TV has no EMP/app-binary service: that half is then not required.
    var serviceOk = s.fwService === null || s.fwService === 0;
    // The standalone guard is part of the lock wherever the update units are (a read without its line, null, does not count against it).
    // Samsung's standalone OTN switch (FW_STANDALONE_OTN) counts the same way: true while the lock is on is a gap.
    var on = s.autoupdate === 0 && serviceOk && (known === 0 || (masked === known && s.fwGuard !== false && s.standaloneOtn !== true));
    // Off means no lock of Vetro's: no unit masked and no guard. Samsung's own Auto update value is then the owner's setting, whatever it is.
    // Firmware without any of the units falls back to the 0.5.0 meaning, the Auto update value alone.
    var off = known === 0 ? s.autoupdate !== 0 : masked === 0 && s.fwGuard !== true;
    return {status: s.autoupdate === null ? 'unknown' : on ? 'on' : off ? 'off' : 'partial',
        value: s.autoupdate, masked: masked, units: known, running: running,
        guard: typeof s.fwGuard === 'boolean' ? s.fwGuard : null, standalone: typeof s.standaloneFlag === 'boolean' ? s.standaloneFlag : null,
        standaloneOtn: typeof s.standaloneOtn === 'boolean' ? s.standaloneOtn : null, lastSearch: s.lastSearch || null};
}
// Turns Samsung's standalone OTN switch off where it is on (a TV without the key is left alone). Persistent, so also in the boot pass.
var FW_STANDALONE_OTN_OFF = 'vconftool get ' + FW_STANDALONE_OTN + ' 2>/dev/null | grep -q "value = True" && vconftool set -f -t bool ' + FW_STANDALONE_OTN + ' 0 >/dev/null 2>&1\n';
// The guard's two unit files written into /run (one base64 line each, no here-document), for a shell under `set +e`. The single
// mask call after them reloads systemd, which is when the guard is read; fwGuardStart() then starts it.
function fwGuardWrite() {
    return ['path', 'service'].map(function (k) {
        return 'echo ' + Buffer.from(FW_GUARD_FILES[k]).toString('base64') + ' | base64 -d > ' + FW_GUARD_DIR + '/' + FW_GUARD + '.' + k + ' 2>/dev/null';
    }).join('\n') + '\n';
}
function fwGuardStart() { return 'systemctl start --no-block ' + FW_GUARD + '.path >/dev/null 2>&1\nrm -f ' + STANDALONE_FLAG + ' 2>/dev/null\n'; }
// Stopped and its files removed before the unmask call, whose reload then forgets it.
function fwGuardRemove() {
    return 'systemctl stop ' + FW_GUARD + '.path ' + FW_GUARD + '.service >/dev/null 2>&1\nrm -f ' + FW_GUARD_DIR + '/' + FW_GUARD + '.path ' + FW_GUARD_DIR + '/' + FW_GUARD + '.service\n';
}

// Only the boot-mode oneshot is never stopped: it is already isolating system-update.target, so a stop would not
// cancel it and only the next boot matters, where the mask is in place. The installers are stopped as well (the two
// boot slots make it safe); masked, a unit cannot start again.
var FW_NOSTOP = ['bootmode-system-update.service'];
function fwStoppable() { return FWUNITS.filter(function (u) { return FW_NOSTOP.indexOf(u) < 0; }); }
function fwMaskScript(stop) {
    // --runtime only: a plain mask would be written to /etc and outlive Vetro (and Restore), so a TV whose /etc is writable could
    // never update again. A unit that cannot be masked at runtime shows in the readback as not masked.
    // Masks first, then the stops, so a timer cannot start its unit again in between. One mask call for all units: each call reloads
    // systemd (~2 s at boot on the Q80A, 16 calls took 12.5 -> 39.3 s and swu-verifier-tv ran meanwhile); systemd 244 masks a unit
    // this firmware lacks with a warning and rc 0, and the per-unit loop is only the fallback.
    // The guard's files go first, so the reload of that one call reads them too.
    return 'set +e\n' + fwGuardWrite() +
        'systemctl mask --runtime ' + FWUNITS.join(' ') + ' >/dev/null 2>&1 || for u in ' + FWUNITS.join(' ') + '; do systemctl mask --runtime $u >/dev/null 2>&1; done\n' +
        (stop ? 'for u in ' + fwStoppable().join(' ') + '; do systemctl stop --no-block $u >/dev/null 2>&1; done\n' : '') +
        fwGuardStart() + FW_STANDALONE_OTN_OFF +
        'rm -f ' + FWMARKERS.join(' ') + ' 2>/dev/null\n' +
        'true';
}
// keep: units another switch still wants masked (the delivery switch's was-background-update): left masked and not started.
function fwUnmaskScript(keep) {
    var units = FWUNITS.filter(function (u) { return !keep || keep.indexOf(u) < 0; });
    var start = ['swu-auto-upgrade.timer', 'swu-verifier-tv.service', 'was-background-update.path', 'fw-update-service.path',
        'vdsystem-update-manager.timer', 'appbinary-manager.service'].filter(function (u) { return units.indexOf(u) >= 0; });
    return 'set +e\n' + fwGuardRemove() +
        'systemctl unmask --runtime ' + units.join(' ') + ' >/dev/null 2>&1\n' +
        'systemctl reset-failed ' + units.join(' ') + ' >/dev/null 2>&1\n' +
        // Start again what the boot sequence would have started; the rest comes back through D-Bus when needed.
        'systemctl start --no-block ' + start.join(' ') + ' >/dev/null 2>&1\n' +
        'true';
}
// The units each saved choice wants masked (see "masks" in the header). except: the switch being turned off.
function wantedMasks(mine, except) {
    var all = [];
    function add(list) { list.forEach(function (u) { if (all.indexOf(u) < 0) all.push(u); }); }
    if (mine.firmware && except !== 'firmware') add(FWUNITS);
    if (mine.telemetry && except !== 'telemetry') add(TELEMETRY_MASK);
    MASK_IDS.forEach(function (id) { if (mine[id] && except !== id) add(MASK_WINS[id].units); });
    return all;
}
// Whether the AT-HUB hook is needed: every early boot task is in it.
function hookWanted(mine) { return !!(mine.firmware || mine.quickboot || mine.telemetry || MASK_IDS.some(function (id) { return mine[id]; })); }
function fwSet(key, value) {
    return 'vconftool set -f -t int ' + key + ' ' + value + ' >/dev/null 2>&1';
}

// The AT-HUB hook (see the header): quick boot's four markers and/or the update lock at ~10 s, then the vendor
// behaviour (the /proc/target_version write). Each part runs only while its saved choice is on and Vetro is
// installed, so turning the wins off, Restore the TV or removing the app stops the next boot from acting.
function fwHookScript() {
    return '#!/usr/bin/awk -f\n' +
        '# ' + FW_HOOK_MARK + ' - Vetro applies quick boot and/or the update lock before the boot continues.\n' +
        '# The replaced vendor script is kept in ' + FW_HOOK_BAK + ' and put back when the win is turned off.\n' +
        'BEGIN {\n' +
        '    lock = 0; boot = 0; tel = 0' + MASK_IDS.map(function (id) { return '; ' + id + ' = 0'; }).join('') + '\n' +
        '    if (system("[ -d /opt/usr/apps/vetrotvapp ]") == 0) {\n' +
        '        while ((getline l < "' + FILE + '") > 0) { if (l ~ /"firmware"[ \\t]*:[ \\t]*true/) lock = 1; if (l ~ /"quickboot"[ \\t]*:[ \\t]*true/) boot = 1; ' +
        'if (l ~ /"telemetry"[ \\t]*:[ \\t]*true/) tel = 1' + MASK_IDS.map(function (id) { return '; if (l ~ /"' + id + '"[ \\t]*:[ \\t]*true/) ' + id + ' = 1'; }).join('') + ' }\n' +
        '        close("' + FILE + '")\n' +
        '    }\n' +
        '    if (boot) {\n' +
        '        system("/usr/bin/touch ' + BOOT_MARKERS.join(' ') + ' 2>/dev/null")\n' +
        // 6.5/9 replaced the default-target file unit with an lwipc event; setting it here is what the vendor unit does.
        '        system("[ -x /usr/bin/ewaiter ] && /usr/bin/ewaiter -d /run/systemd/system/default.target.done >/dev/null 2>&1")\n' +
        '    }\n' +
        '    # Every unit the saved choices want masked, in ONE mask call: each call reloads systemd (~2 s this early).\n' +
        '    units = ""; stops = ""\n' +
        '    if (lock) units = units " ' + FWUNITS.join(' ') + '"\n' +
        // The telemetry units without a file of their own and the mask switches: masked before the boot starts them (~10 s).
        '    if (tel) { units = units " ' + TELEMETRY_MASK.join(' ') + '"; stops = stops " ' + TELEMETRY_MASK.join(' ') + '" }\n' +
        MASK_IDS.map(function (id) { return '    if (' + id + ') { units = units " ' + MASK_WINS[id].units.join(' ') + '"; stops = stops " ' + MASK_WINS[id].units.join(' ') + '" }\n'; }).join('') +
        // The standalone guard's two files before that call, so its reload reads them (the shell's printf turns \n into lines; a
        // failed write only leaves the guard out, the boot goes on).
        '    if (lock) {\n' +
        ['path', 'service'].map(function (k) {
            return '        system("printf \'' + FW_GUARD_FILES[k].replace(/\n/g, '\\\\n') + '\' 2>/dev/null > ' + FW_GUARD_DIR + '/' + FW_GUARD + '.' + k + '")\n';
        }).join('') +
        '    }\n' +
        '    if (units != "") system("/usr/bin/systemctl mask --runtime" units " >/dev/null 2>&1 || for u in" units "; do /usr/bin/systemctl mask --runtime $u >/dev/null 2>&1; done")\n' +
        '    if (lock) {\n' +
        '        system("/usr/bin/systemctl stop --no-block ' + fwStoppable().join(' ') + ' >/dev/null 2>&1")\n' +
        '        system("/usr/bin/systemctl start --no-block ' + FW_GUARD + '.path >/dev/null 2>&1")\n' +
        '        system("/usr/bin/vconftool get ' + FW_STANDALONE_OTN + ' 2>/dev/null | grep -q True && /usr/bin/vconftool set -f -t bool ' + FW_STANDALONE_OTN + ' 0 >/dev/null 2>&1")\n' +
        '        system("/bin/rm -f ' + FWMARKERS.concat([STANDALONE_FLAG]).join(' ') + ' >/dev/null 2>&1")\n' +
        '    }\n' +
        '    if (stops != "") system("/usr/bin/systemctl stop --no-block" stops " >/dev/null 2>&1")\n' +
        '    repo = ""; model = ""\n' +
        '    while ((getline l < "/etc/prd_info.ini") > 0) {\n' +
        '        if (l ~ /^Build=/) { split(l,a,"="); v=a[2]; sub(/;.*/,"",v); repo=v }\n' +
        '        if (l ~ /^Model=/) { split(l,a,"="); v=a[2]; sub(/;.*/,"",v); model=v }\n' +
        '    }\n' +
        '    close("/etc/prd_info.ini")\n' +
        '    printf "__%s__%s\\n", repo, model > "/proc/target_version"\n' +
        '    close("/proc/target_version")\n' +
        '    exit 0\n' +
        '}\n';
}
// Replaces the vendor file once; the original is copied first and restored by fwHookRemoveScript. The write is skipped
// unless the file is the known script or a tiny bash script whose only job is the same /proc/target_version write; the
// backup is refreshed after a firmware update so Off puts back the script that firmware shipped.
function fwHookInstallScript() {
    var body = Buffer.from(fwHookScript()).toString('base64');
    return 'set +e\n' +
        'F=' + FW_HOOK + '\n' +
        'B=' + FW_HOOK_BAK + '\n' +
        'H=' + body + '\n' +
        'if [ ! -f "$F" ]; then echo "vetro-hook: no parseinfo"; exit 0; fi\n' +
        // Our own hook from an earlier Vetro is brought up to this one (the backup of the vendor script is already there).
        'if grep -q ' + FW_HOOK_MARK + ' "$F" 2>/dev/null; then echo "$H" | base64 -d > "$F.vetro" && ' +
        'if [ "$(sha256sum "$F.vetro" | cut -d" " -f1)" = "$(sha256sum "$F" | cut -d" " -f1)" ]; then rm -f "$F.vetro"; else chmod 755 "$F.vetro" && mv "$F.vetro" "$F"; fi; ' +
        'echo "vetro-hook: installed"; exit 0; fi\n' +
        'S=$(sha256sum "$F" 2>/dev/null | cut -d" " -f1); OK=0\n' +
        '[ "$S" = "' + FW_HOOK_SHA + '" ] && OK=1\n' +
        'if [ $OK -eq 0 ] && [ "$(wc -l < "$F")" -le 8 ] && head -1 "$F" | grep -q "^#!/bin/bash" && grep -q /proc/target_version "$F" && [ "$(wc -c < "$F")" -le 4096 ]; then OK=1; fi\n' +
        'if [ $OK -eq 0 ]; then echo "vetro-hook: unknown parseinfo"; exit 0; fi\n' +
        'if [ -f "$B" ] && [ -n "$S" ] && [ "$(sha256sum "$B" 2>/dev/null | cut -d" " -f1)" = "$S" ]; then :; else cp -p "$F" "$B" || { echo "vetro-hook: backup failed"; exit 0; }; fi\n' +
        'echo "$H" | base64 -d > "$F.vetro" && chmod 755 "$F.vetro" && mv "$F.vetro" "$F" && echo "vetro-hook: installed" || echo "vetro-hook: write failed"\n' +
        'true';
}
// Only puts back our own replacement, so a script the owner or a firmware update changed is left alone.
function fwHookRemoveScript() {
    return 'set +e\n' +
        'F=' + FW_HOOK + '\n' +
        'B=' + FW_HOOK_BAK + '\n' +
        'if [ -f "$B" ] && grep -q ' + FW_HOOK_MARK + ' "$F" 2>/dev/null; then cp -p "$B" "$F" && rm -f "$B" && echo "vetro-hook: restored"; ' +
        'else echo "vetro-hook: unchanged"; fi\n' +
        'true';
}

// What the diagnostic export says about the boot, read only, one "name|value" line each (main.js adds them to the firmware items): which
// kind of script /opt/etc/parseinfo.sh is (the kinds the installer tells apart: ours, the known Q80A one, a small bash one it would accept,
// anything else it would refuse, or none), its size and sha256 (the vendor script's own, from the backup, when ours is in place), the four
// boot markers (1 = present now), and when the three targets the boot waits for became active (ms since the kernel started). Nothing of
// the user's. The TV's own answer to "would the hook be accepted here" is what a report from a Tizen 6.5 / 9 / 10 TV needs.
function bootFactsScript() {
    return [
        'F=' + FW_HOOK + '; B=' + FW_HOOK_BAK,
        'if [ ! -f "$F" ]; then k=missing',
        'elif grep -q ' + FW_HOOK_MARK + ' "$F" 2>/dev/null; then k=ours',
        'elif [ "$(sha256sum "$F" 2>/dev/null | cut -d" " -f1)" = "' + FW_HOOK_SHA + '" ]; then k=known',
        'elif [ "$(wc -l < "$F")" -le 8 ] && head -1 "$F" | grep -q "^#!/bin/bash" && grep -q /proc/target_version "$F" && [ "$(wc -c < "$F")" -le 4096 ]; then k=small',
        'else k=other; fi',
        'echo "qbHookKind|$k"',
        '[ -f "$F" ] && echo "qbHookSize|$(wc -c < "$F" 2>/dev/null | tr -d " ")" && echo "qbHookSha|$(sha256sum "$F" 2>/dev/null | cut -d" " -f1)"',
        'if [ -f "$B" ]; then echo "qbBackup|1"; echo "qbBackupSha|$(sha256sum "$B" 2>/dev/null | cut -d" " -f1)"; else echo "qbBackup|0"; fi',
        'm=; for p in ' + BOOT_MARKERS.join(' ') + '; do if [ -e "$p" ]; then m="${m}1"; else m="${m}0"; fi; done; echo "qbMarkers|$m"',
        'echo "qbTargets|$(systemctl show -p Id -p ActiveEnterTimestampMonotonic basic.target graphical.target delayed.target 2>/dev/null | ' +
            "awk -F= '/^Id=/{id=$2; sub(/[.]target$/,\"\",id)} /^ActiveEnterTimestampMonotonic=/{if ($2+0>0) {printf \"%s%s=%.0f\", (n++?\",\":\"\"), id, $2/1000}}')\"",
        'true'
    ].join('\n');
}

// Installs or removes the shared early hook according to the saved choices. true only while the hook is installed.
Wins.prototype.ensureHook = function () {
    var mine = this.load(), wanted = hookWanted(mine);
    return this.execute(wrap(wanted ? fwHookInstallScript() : fwHookRemoveScript()), 20000).then(function (r) {
        return wanted && !!r && !r.exit_code && !r.timed_out && /vetro-hook: installed/.test(r.stdout || '');
    }, function () { return false; });
};

// One read for the values that must be remembered, then the lock or the undo, then a readback. A failure on the way
// in puts the previous switches and masks back; the error says what happened.
Wins.prototype.firmware = function (on) {
    var self = this;
    function current() { return self.execute(wrap(READ), 15000).then(function (r) { return parse(check(r)); }); }
    function setKey(key, value) { return self.execute(wrap(fwSet(key, value)), 6000); }
    var hookOn = false;
    // Installs the shared hook if the other win is still on; removes it only when both are off.
    function setHook() { return self.ensureHook().then(function (v) { hookOn = v; return v; }); }
    function lock(before) {
        var svc = before.fwService !== null ? '\n' + fwSet(FWSERVICE, 0) : '';
        return self.execute(wrap(fwMaskScript(true) + '\n' + fwSet(AUTOUPDATE, 0) + svc + '\ntrue'), 30000).then(function (r) {
            if (r.exit_code || r.timed_out) throw Error('The TV refused the update lock');
        }).then(function () { return setHook(); });
    }
    function undo() {
        // Only values Vetro saved are written back: an owner who had Auto update off before the lock keeps it off.
        var mine = self.load();
        return self.execute(wrap(fwUnmaskScript(wantedMasks(mine, 'firmware'))), 30000).then(function () { return setHook(); }).then(function () {
            return mine.autoupdatePrevious ? setKey(AUTOUPDATE, mine.autoupdatePrevious) : null;
        }).then(function () {
            return mine.fwServicePrevious !== null ? setKey(FWSERVICE, mine.fwServicePrevious) : null;
        }).then(function () {
            return mine.fwStandaloneOtnPrevious ? self.execute(wrap('vconftool set -f -t bool ' + FW_STANDALONE_OTN + ' 1 >/dev/null 2>&1'), 6000) : null;
        });
    }
    return current().then(function (before) {
        var mine = self.load(), state = fwState(before, wantedMasks(mine, 'firmware'));
        // 0.5.0 turned Auto update off and saved the value it had; it masked nothing, so the switch reads off. Turning it off (Restore
        // the TV) still puts that value back, once.
        var leftover = !on && state.status === 'off' && !!mine.autoupdatePrevious && before.autoupdate === 0;
        if (!leftover && (on ? state.status === 'on' : state.status === 'off')) {
            // A TV that is already locked still gets the early hook: an upgrade can have restored the vendor script.
            // Off also keeps it when quick boot is on, so the shared hook state is read either way.
            // The update hosts are checked too: a list changed by hand or by a loaded settings file may have lost them.
            return self.ensureHook().then(function (early) {
                return self.firmwareDns(on).then(function (dns) {
                    return {id: 'firmware', changed: false, status: state.status, value: before.autoupdate, hook: !!early, dns: dns};
                });
            });
        }
        // A value of 0 found now may be an earlier lock's (a reboot whose re-apply failed): the value saved then is kept.
        if (on) self.save({firmware: true, autoupdatePrevious: before.autoupdate > 0 ? before.autoupdate : self.load().autoupdatePrevious,
            fwServicePrevious: before.fwService > 0 ? before.fwService : self.load().fwServicePrevious,
            fwStandaloneOtnPrevious: before.standaloneOtn === true || self.load().fwStandaloneOtnPrevious});
        else self.save({firmware: false, firmwareBoot: null});
        return (on ? lock(before) : undo()).then(current).then(function (after) {
            var st = fwState(after, wantedMasks(self.load(), 'firmware'));
            // Only what the lock needed before the guard (masks, Auto update, the EMP switch) makes it fail and roll back. A guard that did
            // not start (not tried on every model yet) leaves the rest of the lock on, reads partial, and is tried again at the next restart.
            var core = fwState(Object.assign({}, after, {fwGuard: null, standaloneOtn: null}), wantedMasks(self.load(), 'firmware'));
            if (on && core.status !== 'on') throw Error('The TV did not keep the lock (' + st.masked + ' of ' + st.units + ' update unit' + (st.units === 1 ? '' : 's') + ' masked)');
            if (!on && st.masked > 0) throw Error('The TV did not end the lock (' + st.masked + ' of ' + st.units + ' update unit' + (st.units === 1 ? '' : 's') + ' still masked)');
            // The values are back: forgotten, so a later Off or Restore never writes an old value over one the owner chose since.
            self.save(on ? {firmwareRev: FW_LOCK_REV} : {autoupdatePrevious: null, fwServicePrevious: null, fwStandaloneOtnPrevious: false, firmwareRev: 0});
            // The DNS part follows the lock and never undoes it: a filter that cannot be changed is reported in dns.
            return self.firmwareDns(on).then(function (dns) {
                return {id: 'firmware', changed: true, status: st.status, value: after.autoupdate, previous: before.autoupdate, hook: hookOn, dns: dns, guard: st.guard};
            });
        }).catch(function (e) {
            // A lock that did not hold is not the owner's choice any more: the boot must not mask the units again.
            // An undo that failed is locked again below, so the boot must keep re-applying it.
            self.save(on ? {firmware: false, firmwareBoot: null} : {firmware: true});
            // Put the switches back the way they were found: undo if the lock failed, lock again if the undo failed.
            var back = on
                ? self.execute(wrap(fwUnmaskScript(wantedMasks(self.load(), 'firmware'))), 30000).then(function () { return setHook(); }).then(function () {
                    return setKey(AUTOUPDATE, before.autoupdate).then(function () {
                        return before.fwService !== null && before.fwService !== undefined ? setKey(FWSERVICE, before.fwService) : null;
                    });
                })
                : self.execute(wrap(fwMaskScript(true) + '\n' + fwSet(AUTOUPDATE, 0) + '\ntrue'), 30000).then(function () { return setHook(); });
            return back.then(function () { return current(); }).then(function (now) {
                var restored = now.autoupdate === before.autoupdate && (before.fwService === null || now.fwService === before.fwService) &&
                    (on ? fwState(now).masked === fwState(before).masked : fwState(now).status === fwState(before).status);
                throw Error(e.message + (restored ? ' · previous state restored' : ' · restore not confirmed'));
            }, function () { throw Error(e.message + ' · restore not confirmed'); });
        });
    });
};

// Quick boot: create the four boot-completion markers at ~10 s (see the header). Experimental; the shared hook is
// installed with the firmware lock, so either win keeps it and only the last one off restores the vendor script.
Wins.prototype.quickboot = function (on) {
    var self = this;
    this.save({quickboot: on});
    return this.ensureHook().then(function (installed) {
        if (on && !installed) {
            self.save({quickboot: false});
            throw Error('The early boot step is not available on this TV');
        }
        return self.read().then(function (state) {
            var st = state.wins.quickboot.status;
            if ((st === 'on') !== on) {
                if (on) {
                    self.save({quickboot: false});
                    return self.ensureHook().then(function () { throw Error('The TV did not keep quick boot'); });
                }
                throw Error('The TV did not end quick boot');
            }
            return {id: 'quickboot', changed: true, status: st, hook: installed};
        });
    });
};

// The file is the whole change. It persists across boots, so nothing has to run at startup.
Wins.prototype.multiscreen = function (on) {
    var self = this;
    var script = on
        ? 'set -e\ntouch ' + MULTISCREEN_FLAG + '\nchown owner:system_share ' + MULTISCREEN_FLAG + '\nchmod 664 ' + MULTISCREEN_FLAG + '\n' + stop(MULTISCREEN_ID)
        : 'rm -f ' + MULTISCREEN_FLAG;
    return this.execute(wrap(script), 12000).then(check).then(function () { return self.read(); }).then(function (state) {
        if ((state.wins.multiscreen.status === 'on') !== on) throw Error('The TV did not keep the change');
        return {id: 'multiscreen', changed: true, status: state.wins.multiscreen.status};
    });
};

// Ambient is stopped now and again at each boot, with screend out of the way (see the header). Turning it off lets Samsung's own launch run again.
Wins.prototype.ambient = function (on) {
    var self = this;
    if (on) this.save({ambient: true});
    var script = on ? AMBIENT_OFF : AMBIENT_LAUNCH;
    if (!on) this.save({ambient: false, ambientBoot: null});
    return this.execute(wrap(script + '\nsleep 1\ntrue'), 15000).then(check).then(function () { return self.read(); }).then(function (state) {
        if (on && state.wins.ambient.running) throw Error('AmbientApp is still running; it will be stopped again at the next boot');
        return {id: 'ambient', changed: true, status: state.wins.ambient.status};
    });
};

// The host that receives the KPI logs goes into the saved list of the local DNS filter. Vetro only removes it again
// if it was the one that added it. A failure here does not undo the services: the result says what happened.
Wins.prototype.telemetryDns = function (on) {
    var self = this, dns = this.dns;
    if (!dns) return Promise.resolve('unavailable');
    return dns.status().then(function (d) {
        var has = d.domains.indexOf(TELEMETRY_HOST) >= 0;
        if (on) {
            if (has) return d.enabled && d.applied ? 'blocked' : 'saved';
            // The filter Vetro switched off when this host was its only domain (below) is switched on again with it.
            var enable = d.enabled || (self.load().telemetryDnsWasOn && !d.domains.length);
            return dns.apply(enable, d.domains.concat([TELEMETRY_HOST])).then(function () { self.save({telemetryDns: true, telemetryDnsWasOn: false}); return enable ? 'blocked' : 'saved'; });
        }
        if (!has || !self.load().telemetryDns) { self.save({telemetryDns: false}); return 'unchanged'; }
        var rest = d.domains.filter(function (x) { return x !== TELEMETRY_HOST; });
        return dns.apply(d.enabled && rest.length > 0, rest).then(function () { self.save({telemetryDns: false, telemetryDnsWasOn: !!d.enabled && !rest.length}); return 'removed'; });
    }).catch(function () { return 'failed'; });
};

// The update hosts (FW_DNS_HOSTS) go into the local DNS filter's saved list with the lock, as the telemetry host does: the filter's
// own On/Off is the owner's and is not turned on for them (except back on after Vetro switched it off, below). Off takes out only the
// hosts Vetro added; one the owner had in the list already stays. The filter works only while Vetro runs (a bind mount over the hosts
// file put back when the service starts), so it covers the normal session, not Samsung's standalone boot. Never throws.
Wins.prototype.firmwareDns = function (on) {
    var self = this, dns = this.dns;
    if (!dns) return Promise.resolve('unavailable');
    return dns.status().then(function (d) {
        var mine = self.load();
        if (on) {
            var missing = FW_DNS_HOSTS.filter(function (h) { return d.domains.indexOf(h) < 0; });
            if (!missing.length) return d.enabled && d.applied ? 'blocked' : 'saved';
            var enable = d.enabled || (mine.firmwareDnsWasOn && !d.domains.length);
            return dns.apply(enable, d.domains.concat(missing)).then(function () {
                self.save({firmwareDnsAdded: mine.firmwareDnsAdded.concat(missing).filter(function (h, i, a) { return a.indexOf(h) === i; }), firmwareDnsWasOn: false});
                return enable ? 'blocked' : 'saved';
            });
        }
        var drop = mine.firmwareDnsAdded.filter(function (h) { return d.domains.indexOf(h) >= 0; });
        if (!drop.length) { if (mine.firmwareDnsAdded.length) self.save({firmwareDnsAdded: []}); return 'unchanged'; }
        var rest = d.domains.filter(function (x) { return drop.indexOf(x) < 0; });
        return dns.apply(d.enabled && rest.length > 0, rest).then(function () {
            self.save({firmwareDnsAdded: [], firmwareDnsWasOn: !!d.enabled && !rest.length});
            return 'removed';
        });
    }).catch(function () { return 'failed'; });
};

// Stops the viewing-data, analytics and usage-log services now and at every boot (see the header for what each one is).
Wins.prototype.telemetry = function (on) {
    var self = this;
    this.save({telemetry: on});
    if (!on) this.save({telemetryBoot: null});
    return this.execute(wrap(on ? TELEMETRY_OFF : TELEMETRY_ON), 30000).then(check).then(function () { return self.ensureHook(); }).then(function () { return self.telemetryDns(on); }).then(function (dns) {
        return self.read().then(function (state) {
            if (on && state.wins.telemetry.running) throw Error(state.wins.telemetry.running + ' collector' + (state.wins.telemetry.running === 1 ? '' : 's') + ' started again; they are stopped again at the next boot');
            return {id: 'telemetry', changed: true, status: state.wins.telemetry.status, dns: dns};
        });
    });
};

// AirPlay: the two "do not start" files for the receiver's units, the units stopped, the web app stopped. Off removes
// the files and starts the receiver again. Credit: zabique (see the header).
Wins.prototype.airplay = function (on) {
    var self = this;
    this.save({airplay: on});
    return this.execute(wrap(on ? AIRPLAY_OFF : AIRPLAY_ON), 20000).then(check).then(function () { return self.read(); }).then(function (state) {
        var st = state.wins.airplay.status;
        if (on && st !== 'on') throw Error(st === 'partial' ? 'AirPlay was started again right away; it is stopped again at the next boot' : 'The TV did not keep the change');
        if (!on && st !== 'off') throw Error('The TV did not keep the change');
        return {id: 'airplay', changed: true, status: st};
    });
};

// A mask switch (see "masks" in the header): the units masked at runtime and stopped, the apps of its list disabled; the early hook
// keeps the masks after each boot. Off unmasks what no other choice still wants and enables only the apps Vetro disabled.
Wins.prototype.maskWin = function (id, on) {
    var self = this, w = MASK_WINS[id];
    function appsCommand(ids, disable) {
        ids.forEach(function (a) { if (!APP_ID_RE.test(a)) throw Error('Invalid app ID'); });
        return 'for id in ' + ids.join(' ') + '; do pkgcmd ' + (disable ? '-D' : '-A') + ' -t app -n "$id" --global >/dev/null 2>&1; echo "$id $?"; done';
    }
    return this.read().then(function (before) {
        var st = before.wins[id];
        if (st.status === 'unavailable') { var e = Error('Not on this TV'); e.statusCode = 409; throw e; }
        var mine = self.load(), patch = {};
        patch[id] = on;
        if (on) {
            self.save(patch);
            // The apps of the list that are enabled now; the ones already off stay out of Vetro's list.
            return self.execute(wrap('sqlite3 -readonly ' + PKGDB + ' "SELECT app_id FROM package_app_info WHERE app_disable=\'false\' AND app_id IN (' +
                (w.apps || []).map(function (a) { return "'" + a + "'"; }).join(',') + ');" 2>/dev/null; true'), 10000).then(function (r) {
                var ids = (w.apps && w.apps.length ? String(r.stdout || '').split('\n') : []).map(function (x) { return x.trim(); }).filter(function (x) { return w.apps.indexOf(x) >= 0; });
                if (ids.length) self.save({deliveryApps: mine.deliveryApps.concat(ids).filter(function (a, i, all) { return all.indexOf(a) === i; })});
                return self.execute(wrap('set +e\n' + maskLines(w.units) + (ids.length ? '\n' + appsCommand(ids, true) : '') + '\nsleep 2\ntrue'), 60000);
            });
        }
        self.save(patch);
        var keep = wantedMasks(self.load(), id), free = w.units.filter(function (u) { return keep.indexOf(u) < 0; });
        var back = id === 'delivery' ? mine.deliveryApps : [];
        return self.execute(wrap('set +e\n' + unmaskLines(free, w.start.filter(function (u) { return free.indexOf(u) >= 0; })) +
            (back.length ? '\n' + appsCommand(back, false) : '') + '\ntrue'), 60000).then(function (r) {
            if (back.length && !r.exit_code && !r.timed_out) self.save({deliveryApps: []});
            return r;
        });
    }).then(function (r) {
        if (r.exit_code || r.timed_out) throw Error('The TV did not finish the change');
        return self.ensureHook();
    }).then(function (hook) {
        return self.read().then(function (state) {
            var st = state.wins[id].status;
            if (on && st !== 'on') throw Error(st === 'partial' ? 'Not every service could be stopped; it is stopped again at the next boot' : 'The TV did not keep the change');
            if (!on && st !== 'off') throw Error('The TV did not keep the change');
            return {id: id, changed: true, status: st, hook: !!hook};
        });
    });
};

// reclaimd protection: unavailable on TVs without nsenter, reclaimd.service, or /etc/reclaimd/block_list (or when
// reclaimd.service is inactive and neither chosen nor mounted). Leftover Vetro mount while off reads partial so Restore cleans it.
function reclaimdState(mine, s) {
    var r = s.reclaimd;
    if (!r) return {status: 'unknown'};
    if (!r.available) return {status: 'unavailable'};
    var chosen = !!mine.reclaimd;
    if (!chosen && !r.vetroMount && !r.active) return {status: 'unavailable'};
    var done = r.vetroMount && r.entries && r.active;
    var status = chosen ? (done ? 'on' : 'partial') : (r.vetroMount ? 'partial' : 'off');
    return {status: status, mounted: r.mounted, vetroMount: r.vetroMount, entries: r.entries, active: r.active, chosen: chosen};
}

function reclaimdApplyScript() {
    var filterExpr = RECLAIMD_COMMS.map(function (c) { return '$1=="' + c + '"'; }).join(' || ');
    var appendArgs = RECLAIMD_ENTRIES.map(function (line) { return '\'' + line + '\''; }).join(' ');
    var topVetroAwk = '$5=="' + RECLAIMD_TARGET + '"{top=($4 ~ /' + RECLAIMD_MOUNT_RE + '/)} END{exit !top}';
    return [
        'set -e',
        'command -v nsenter >/dev/null 2>&1 || { echo "nsenter unavailable" >&2; exit 1; }',
        'systemctl show -p LoadState ' + RECLAIMD_SERVICE + ' 2>/dev/null | grep -q "^LoadState=loaded$" || { echo "reclaimd.service unavailable" >&2; exit 1; }',
        'nsenter -t 1 -m -- /bin/sh -e <<\'VETRO_RECLAIMD_APPLY\'',
        'TARGET=' + RECLAIMD_TARGET,
        'STAGING=' + RECLAIMD_STAGING,
        'TMP="$STAGING.tmp.$$"',
        'trap \'rm -f "$TMP"\' EXIT',
        '[ -f "$TARGET" ] || { echo "block_list missing" >&2; exit 1; }',
        'st=$(awk \'$5=="' + RECLAIMD_TARGET + '"{m=1; if($4 ~ /' + RECLAIMD_MOUNT_RE + '/){v=1}else{o=1;v=0}} END{printf "%d|%d|%d", m+0, v+0, o+0}\' /proc/self/mountinfo)',
        'case "$st" in',
        '  *"|1") echo "block_list managed by another component" >&2; exit 1 ;;',
        'esac',
        'if [ "$st" = "1|1|0" ]; then',
        '  if awk \'{sub(/\\r$/,"");' + RECLAIMD_CHECK_EXPR + '} END{exit !(' + RECLAIMD_ALL_ENTRIES + ')}\' "$TARGET"; then',
        '    exit 0',
        '  fi',
        '  n=0',
        '  while [ $n -lt 4 ] && awk \'' + topVetroAwk + '\' /proc/self/mountinfo; do',
        '    umount "$TARGET"',
        '    n=$((n+1))',
        '  done',
        '  if awk \'$5=="' + RECLAIMD_TARGET + '"{f=1} END{exit !f}\' /proc/self/mountinfo; then',
        '    echo "could not replace existing block_list mount" >&2',
        '    exit 1',
        '  fi',
        'fi',
        'awk \'{sub(/\\r$/,"");if(!(' + filterExpr + '))print}\' "$TARGET" > "$TMP"',
        'printf \'%s\\n\' ' + appendArgs + ' >> "$TMP"',
        '[ -s "$TMP" ] || { echo "empty block_list" >&2; exit 1; }',
        'chmod 644 "$TMP"',
        'chown 0:0 "$TMP" 2>/dev/null || true',
        'if [ -d /sys/fs/smackfs ] && command -v chsmack >/dev/null 2>&1; then',
        '  lbl=$(chsmack "$TARGET" 2>/dev/null | sed -n \'s/.*access="\\([^"]*\\)".*/\\1/p\')',
        '  [ -n "$lbl" ] || lbl="_"',
        '  chsmack -a "$lbl" "$TMP"',
        'fi',
        'mv -f "$TMP" "$STAGING"',
        'mount --bind "$STAGING" "$TARGET" || { rm -f "$STAGING"; exit 1; }',
        'VETRO_RECLAIMD_APPLY',
        'old_pid=$(systemctl show -p MainPID ' + RECLAIMD_SERVICE + ' 2>/dev/null | sed -n \'s/^MainPID=//p\')',
        'systemctl restart --no-block ' + RECLAIMD_SERVICE,
        'i=0',
        'while [ $i -lt 16 ]; do',
        '  cur_state=$(systemctl is-active ' + RECLAIMD_SERVICE + ' 2>/dev/null || true)',
        '  cur_pid=$(systemctl show -p MainPID ' + RECLAIMD_SERVICE + ' 2>/dev/null | sed -n \'s/^MainPID=//p\')',
        '  if [ "$cur_state" = "active" ] && [ -n "$cur_pid" ] && [ "$cur_pid" != "0" ] && [ "$cur_pid" != "$old_pid" ]; then',
        '    break',
        '  fi',
        '  sleep 0.5',
        '  i=$((i+1))',
        'done',
        'true'
    ].join('\n');
}

function reclaimdRemoveScript() {
    var topVetroAwk = '$5=="' + RECLAIMD_TARGET + '"{top=($4 ~ /' + RECLAIMD_MOUNT_RE + '/)} END{exit !top}';
    var anyVetroAwk = '$5=="' + RECLAIMD_TARGET + '" && $4 ~ /' + RECLAIMD_MOUNT_RE + '/{f=1} END{exit !f}';
    return [
        'set -e',
        'if command -v nsenter >/dev/null 2>&1; then',
        '  nsenter -t 1 -m -- /bin/sh -e <<\'VETRO_RECLAIMD_REMOVE\'',
        'TARGET=' + RECLAIMD_TARGET,
        'STAGING=' + RECLAIMD_STAGING,
        'n=0',
        'while [ $n -lt 4 ] && awk \'' + topVetroAwk + '\' /proc/self/mountinfo 2>/dev/null; do',
        '  umount "$TARGET"',
        '  n=$((n+1))',
        'done',
        'rm -f "$STAGING".tmp "$STAGING".tmp.*',
        'if ! awk \'' + anyVetroAwk + '\' /proc/self/mountinfo 2>/dev/null; then',
        '  rm -f "$STAGING"',
        'fi',
        'if [ $n -gt 0 ]; then',
        '  case "$(systemctl is-active ' + RECLAIMD_SERVICE + ' 2>/dev/null || true)" in',
        '    active|activating|reloading)',
        '      old_pid=$(systemctl show -p MainPID ' + RECLAIMD_SERVICE + ' 2>/dev/null | sed -n \'s/^MainPID=//p\')',
        '      systemctl restart --no-block ' + RECLAIMD_SERVICE + ' >/dev/null 2>&1 || true',
        '      i=0',
        '      while [ $i -lt 16 ]; do',
        '        cur_state=$(systemctl is-active ' + RECLAIMD_SERVICE + ' 2>/dev/null || true)',
        '        cur_pid=$(systemctl show -p MainPID ' + RECLAIMD_SERVICE + ' 2>/dev/null | sed -n \'s/^MainPID=//p\')',
        '        if [ "$cur_state" = "active" ] && [ -n "$cur_pid" ] && [ "$cur_pid" != "0" ] && [ "$cur_pid" != "$old_pid" ]; then',
        '          break',
        '        fi',
        '        sleep 0.5',
        '        i=$((i+1))',
        '      done',
        '      ;;',
        '  esac',
        'fi',
        'true',
        'VETRO_RECLAIMD_REMOVE',
        'fi',
        'true'
    ].join('\n');
}

// Keep Vetro's launcher, input bridge, root agent and the TV compositor out of Samsung's reclaimd via a runtime /run bind mount over /etc/reclaimd/block_list.
Wins.prototype.reclaimd = function (on) {
    var self = this;
    function current() { return self.execute(wrap(READ), 15000).then(function (r) { return parse(check(r)); }); }
    var waitBoot = self.reclaimdBootPromise ? self.reclaimdBootPromise.catch(function () {}) : Promise.resolve();
    return waitBoot.then(current).then(function (before) {
        var mine = self.load(), st = reclaimdState(mine, before);
        if (on && st.status === 'unavailable') { var e = Error('Not on this TV'); e.statusCode = 409; throw e; }
        if (on && st.status === 'unknown') throw Error('reclaimd state could not be read');
        if (on && st.status === 'on') {
            var bid0 = self.bootId();
            if (bid0 && mine.reclaimdBoot !== bid0 + '#' + RECLAIMD_REV) self.save({reclaimdBoot: bid0 + '#' + RECLAIMD_REV});
            return {id: 'reclaimd', changed: false, status: 'on'};
        }
        if (!on && (st.status === 'off' || st.status === 'unavailable')) {
            if (mine.reclaimd || mine.reclaimdBoot) self.save({reclaimd: false, reclaimdBoot: null});
            return {id: 'reclaimd', changed: false, status: st.status};
        }
        if (on) self.save({reclaimd: true});
        else self.save({reclaimd: false, reclaimdBoot: null});
        return self.execute(wrap(on ? reclaimdApplyScript() : reclaimdRemoveScript()), 20000).then(check).then(current).then(function (after) {
            var next = reclaimdState(self.load(), after);
            if (on && next.status !== 'on') {
                throw Error(!next.vetroMount ? 'The TV did not keep the reclaimd bind mount'
                    : !next.entries ? 'The reclaimd block list is missing Vetro entries'
                        : 'reclaimd did not become active after restart');
            }
            if (!on && next.status === 'unknown') throw Error('reclaimd state could not be read');
            if (!on && next.vetroMount) throw Error('The TV did not unmount the reclaimd block list override');
            if (on) {
                var bid = self.bootId();
                if (bid) self.save({reclaimdBoot: bid + '#' + RECLAIMD_REV});
            }
            return {id: 'reclaimd', changed: true, status: next.status};
        }).catch(function (err) {
            if (!on) throw err;
            self.save({reclaimd: false, reclaimdBoot: null});
            return self.execute(wrap(reclaimdRemoveScript()), 20000).then(current).then(function (now) {
                var clean = !!(now.reclaimd && !now.reclaimd.vetroMount);
                throw Error(err.message + (clean ? ' · previous state restored' : ' · restore not confirmed'));
            }, function () {
                throw Error(err.message + ' · restore not confirmed');
            });
        });
    });
};

// The bind mount lives in /run (tmpfs), so after each boot re-apply it once if chosen.
// Keyed by boot id + RECLAIMD_REV so an in-place Vetro update with new entries refreshes the mount on the same boot.
Wins.prototype.bootReclaimd = function (mine, id, did) {
    var self = this;
    var key = id ? id + '#' + RECLAIMD_REV : null;
    if (!mine.reclaimd || (key && mine.reclaimdBoot === key) || self.changing === 'reclaimd' || self.reclaimdBootPromise) return Promise.resolve();
    var run = self.execute(wrap(reclaimdApplyScript()), 20000).then(function (r) {
        if (!r || r.exit_code || r.timed_out) return;
        if (self.changing === 'reclaimd') return;
        if (!self.load().reclaimd) {
            return self.execute(wrap(reclaimdRemoveScript()), 20000).catch(function () {});
        }
        return self.execute(wrap(READ), 15000).then(function (rd) {
            if (self.changing === 'reclaimd') return;
            if (!self.load().reclaimd) {
                return self.execute(wrap(reclaimdRemoveScript()), 20000).catch(function () {});
            }
            if (!rd || rd.exit_code || rd.timed_out) return;
            var after = parse(rd.stdout || '');
            var next = reclaimdState(self.load(), after);
            if (next.status === 'on') {
                did.push('reclaimd');
                if (key) self.save({reclaimdBoot: key});
            } else if (after.reclaimd && after.reclaimd.vetroMount && !after.reclaimd.active) {
                return self.execute(wrap(reclaimdRemoveScript()), 20000).catch(function () {});
            }
        }, function () {});
    }, function () {}).then(function () { self.reclaimdBootPromise = null; }, function (e) { self.reclaimdBootPromise = null; throw e; });
    self.reclaimdBootPromise = run;
    return run;
};

// After each boot: HbbTV's flag lives in /tmp and AmbientApp is started by the firmware 15 s after boot,
// so both are handled here, once the TV adapter is connected. AirPlay's files survive a boot; its web app is
// stopped if something starts it in the first minutes. Resolves with what it did.
Wins.prototype.boot = function (hbbtv) {
    var self = this, mine = this.load(), did = [], id = this.bootId();
    var start = mine.hbbtv && hbbtv ? hbbtv.enforce().then(function (r) { if (r && r.stopped) did.push('hbbtv'); }, function () {}) : Promise.resolve();
    return Promise.all([start, self.bootFirmware(mine, id, did), self.bootTelemetry(mine, id, did), self.bootAmbient(mine, id, did), self.bootAirplay(mine, did), self.bootReclaimd(mine, id, did)]).then(function () { return did; });
};

// Runtime masks live in /run, so after a boot the update units are free again: the lock is applied once per boot,
// before the SWU timer (OnActiveSec=120) and the background updater can do anything. No vconf write: that persisted.
Wins.prototype.bootFirmware = function (mine, id, did) {
    var self = this;
    // The pass is remembered with the lock's revision: a Vetro that brings a newer lock applies it once more in the same boot
    // (an update restarts the service, not the TV), so a TV that had the lock on reads "on" again without a toggle.
    var key = id ? id + '#' + FW_LOCK_REV : null;
    // Telemetry alone has its own boot pass (bootTelemetry), which also puts the hook back.
    if (!(mine.firmware || mine.quickboot || MASK_IDS.some(function (x) { return mine[x]; })) || (key && mine.firmwareBoot === key)) return Promise.resolve();
    // bootLock (as soon as the agent is up) and boot (after the launcher) can both arrive: one run is enough.
    if (self.fwBootBusy) return Promise.resolve();
    self.fwBootBusy = true;
    function chosen() {
        var now = self.load();
        return self.changing !== 'firmware' && self.changing !== 'quickboot' && MASK_IDS.indexOf(self.changing) < 0 &&
            (now.firmware || now.quickboot || MASK_IDS.some(function (x) { return now[x]; }));
    }
    function pass() {
        if (!chosen()) return Promise.resolve(false);
        // The early hook goes in the same command: an upgrade can have put the vendor script back. Only the firmware win
        // masks the update units; quick boot alone must leave them as they are (the vendor done units still fail).
        // The telemetry masks and the mask switches go in the same command (where the TV has no hook, this is their first pass).
        var now = self.load(), others = wantedMasks(now).filter(function (u) { return FWUNITS.indexOf(u) < 0; });
        var mask = (now.firmware ? fwMaskScript(true) + '\n' : '') + (others.length ? maskLines(others) + '\n' : '');
        return self.execute(wrap(mask + fwHookInstallScript()), 30000).then(function (r) { return !!r && !r.exit_code && !r.timed_out; }, function () { return false; });
    }
    return pass().then(function (first) {
        return self.sleep(FIRMWARE_RETRY_MS).then(pass).then(function (second) {
            if (!(first || second) || !chosen()) return;
            if (mine.firmware) did.push('firmware');
            if (mine.quickboot) did.push('quickboot');
            MASK_IDS.forEach(function (x) { if (mine[x]) did.push(x); });
            if (key) self.save({firmwareBoot: key});
            // A lock turned on by an older Vetro gets the update hosts once, then never again by itself (the owner may take them out).
            if (self.load().firmware && self.load().firmwareRev < FW_LOCK_REV) {
                return self.firmwareDns(true).then(function () { if (self.load().firmware) self.save({firmwareRev: FW_LOCK_REV}); });
            }
        });
    }).then(function (v) { self.fwBootBusy = false; return v; }, function (e) { self.fwBootBusy = false; throw e; });
};

Wins.prototype.bootAirplay = function (mine, did) {
    var self = this;
    if (!mine.airplay) return Promise.resolve();
    var n = 0;
    function chosen() { return self.changing !== 'airplay' && self.load().airplay; }
    function poll() {
        if (!chosen()) return Promise.resolve();
        return self.execute(wrap(AIRPLAY_WEB_RUNNING + ' && echo up || echo down'), 8000).then(function (r) {
            if (!chosen()) return;
            if (UP_RE.test(r.stdout || '') && !r.exit_code) {
                return self.execute(wrap(AIRPLAY_WEB_STOP + '\nsleep 1\ntrue'), 12000).then(function () { if (chosen()) did.push('airplay'); });
            }
            if (++n >= BOOT_POLLS) return null;
            return self.sleep(BOOT_POLL_MS).then(poll);
        }, function () {
            if (++n >= BOOT_POLLS) return null;
            return self.sleep(BOOT_POLL_MS).then(poll);
        });
    }
    return poll();
};

// The update units (and the early hook for quick boot) can act before the launcher is ready, so this half runs as soon
// as the root agent is up.
Wins.prototype.bootLock = function () { var did = []; return this.bootFirmware(this.load(), this.bootId(), did).then(function () { return did; }); };

// Some of these services start a minute or more after the TV answers, so the stop is repeated once.
Wins.prototype.bootTelemetry = function (mine, id, did) {
    var self = this;
    if (!mine.telemetry || (id && mine.telemetryBoot === id)) return Promise.resolve();
    function chosen() { return self.changing !== 'telemetry' && self.load().telemetry; }
    // true only if the stop really ran: a command that came back with an error or a timeout is not a pass, and neither a rejection.
    function pass() {
        if (!chosen()) return Promise.resolve(false);
        // The early hook goes in the same command, as in the firmware pass: an upgrade can have put the vendor script back.
        return self.execute(wrap(TELEMETRY_OFF + '\n' + fwHookInstallScript()), 30000).then(function (r) { return !!r && !r.exit_code && !r.timed_out; }, function () { return false; });
    }
    return pass().then(function (first) {
        return self.sleep(TELEMETRY_RETRY_MS).then(pass).then(function (second) {
            if (!(first || second) || !chosen()) return;
            did.push('telemetry');
            if (id) self.save({telemetryBoot: id});
        });
    });
};

Wins.prototype.bootAmbient = function (mine, id, did) {
    var self = this;
    if (self.skipAmbient || !mine.ambient || (id && mine.ambientBoot === id)) return Promise.resolve();
    var n = 0;
    function poll() {
        if (self.changing === 'ambient' || !self.load().ambient) return Promise.resolve();
        var cmd = n === 0 ? AMBIENT_FIRST_POLL : running(AMBIENT_ID) + ' && echo up || echo down';
        return self.execute(wrap(cmd), 8000).then(function (r) {
            if (self.changing === 'ambient' || !self.load().ambient) return;
            if (!r.exit_code && UP_RE.test(r.stdout || '')) {
                return self.execute(wrap(AMBIENT_OFF + '\nsleep 1\ntrue'), 15000).then(function (r) {
                    check(r);
                    if (!self.load().ambient) return;
                    did.push('ambient');
                    if (id) self.save({ambientBoot: id});
                });
            }
            if (!r.exit_code && ABSENT_RE.test(r.stdout || '')) {
                if (id) self.save({ambientBoot: id});
                return null;
            }
            if (++n >= BOOT_POLLS) return null;
            return self.sleep(BOOT_POLL_MS).then(poll);
        }, function () {
            if (++n >= BOOT_POLLS) return null;
            return self.sleep(BOOT_POLL_MS).then(poll);
        });
    }
    return poll();
};

module.exports = {Wins: Wins, stop: stop, parse: parse, IDS: IDS, MASK_WINS: MASK_WINS, MASK_IDS: MASK_IDS, TELEMETRY_MASK: TELEMETRY_MASK,
    wantedMasks: wantedMasks, bootFactsScript: bootFactsScript, hookWanted: hookWanted, maskState: maskState, fwUnmaskScript: fwUnmaskScript, FILE: FILE, AUTOUPDATE: AUTOUPDATE, FWSERVICE: FWSERVICE, FWUNITS: FWUNITS, FWMARKERS: FWMARKERS, FW_HOOK: FW_HOOK, fwHookScript: fwHookScript, MULTISCREEN_FLAG: MULTISCREEN_FLAG, AMBIENT_ID: AMBIENT_ID, TELEMETRY_HOST: TELEMETRY_HOST, TELEMETRY_UNITS: TELEMETRY_UNITS, TELEMETRY_BRAKES: TELEMETRY_BRAKES, MULTISCREEN_ID: MULTISCREEN_ID,
    AIRPLAY_FLAGS: AIRPLAY_FLAGS, AIRPLAY_UNITS: AIRPLAY_UNITS, currentBoot: currentBoot,
    STANDALONE_FLAG: STANDALONE_FLAG, FW_GUARD: FW_GUARD, FW_GUARD_DIR: FW_GUARD_DIR, FW_GUARD_FILES: FW_GUARD_FILES, FW_DNS_HOSTS: FW_DNS_HOSTS, FW_LOCK_REV: FW_LOCK_REV, FW_STANDALONE_OTN: FW_STANDALONE_OTN,
    RECLAIMD_TARGET: RECLAIMD_TARGET, RECLAIMD_STAGING: RECLAIMD_STAGING, RECLAIMD_SERVICE: RECLAIMD_SERVICE, RECLAIMD_REV: RECLAIMD_REV, RECLAIMD_ENTRIES: RECLAIMD_ENTRIES, RECLAIMD_READ: RECLAIMD_READ,
    reclaimdState: reclaimdState, reclaimdApplyScript: reclaimdApplyScript, reclaimdRemoveScript: reclaimdRemoveScript};
