'use strict';
const assert = require('assert').strict;
const build = require('../build.cjs');
const info = require('../service/package-info.js');
const files = build.collectFiles(); const names = files.map(file => decodeURIComponent(file.uri));
assert.ok(names.includes('service/platform.js'));
for (const [name, source] of [['LICENSE','../../LICENSE'], ['THIRD_PARTY_NOTICES.md','../../THIRD_PARTY_NOTICES.md'], ['notices/LICENSE-phosphor.txt','../../dock/tools/glyphs/LICENSE-phosphor.txt']]) {
    assert.ok(files.find(f=>decodeURIComponent(f.uri)===name).data.equals(require('fs').readFileSync(require('path').join(__dirname,source))), 'full notice packaged: '+name);
}
const dockRes = names.filter(name => name.startsWith('native/dock/res/'));
['chev_down', 'chev_up', 'chev_left', 'chev_right', 'dock_bg', 'dock_glow', 'dock_glow_pill', 'dock_ring', 'glass_tile', 'shadow', 'icons/settings', 'icons/samsunghome', 'icons/livetv', 'icons/in-tv'].forEach(
    base => assert.ok(dockRes.includes('native/dock/res/' + base + '.png'), 'dock image packaged: ' + base));
assert.ok(dockRes.includes('native/dock/res/inputs.tsv'));
assert.ok(dockRes.every(name => /\.(png|tsv)$/.test(name)), 'only images and the inputs list are packaged from dock/res');
// The tuner ships its own glass pictures and the two files of the build, never Samsung's TV client DLL.
const tunerRes = names.filter(name => name.startsWith('native/tuner/res/'));
['veil_corner', 'progress', 'bar', 'hatch'].forEach(base => assert.ok(tunerRes.includes('native/tuner/res/' + base + '.png'), 'tuner image packaged: ' + base));
// The osd 123's material is the same file for the launcher and the tuner: shipped once, in native/dock/res, where the tuner also looks.
['pill_bg', 'pill_rim', 'pill_cap'].forEach(base => {
    assert.ok(!tunerRes.includes('native/tuner/res/' + base + '.png') && dockRes.includes('native/dock/res/' + base + '.png'), 'shipped once, with the launcher: ' + base);
    const read = dir => require('fs').readFileSync(require('path').join(__dirname, '../..', dir, 'res', base + '.png'));
    assert.ok(read('tuner').equals(read('dock')), 'the same picture: ' + base);
});
['dock_bg', 'ring', 'shadow', 'solid'].forEach(base => assert.ok(!tunerRes.includes('native/tuner/res/' + base + '.png'), 'the old card material is no longer packaged: ' + base));
assert.ok(tunerRes.every(name => /\.png$|\/lang-[a-z]{2}\.tsv$/.test(name)), 'only images and the languages are packaged from tuner/res');
// A language the service offers for the TV has its texts in both programs.
require('../service/tv-language.js').LANGUAGES.filter(l => l !== 'en').forEach(l => ['dock', 'tuner'].forEach(part =>
    assert.ok(names.includes('native/' + part + '/res/lang-' + l + '.tsv'), 'texts packaged: ' + part + ' ' + l)));
assert.ok(!names.some(name => /Tizen\.TV\.Broadcast\.TVService/i.test(name)), "Samsung's TV client is never packaged");
assert.deepEqual(names.filter(name => !name.startsWith('native/dock/res/') && !name.startsWith('native/tuner/res/')).sort(), [
    'LICENSE', 'THIRD_PARTY_NOTICES.md', 'notices/LICENSE-phosphor.txt',
    'config.xml', 'icon.png', 'index.html', 'native/TvState.dll', 'native/TvState.runtimeconfig.json', 'native/dashboard.html.gz', 'native/dotnet1720', 'native/libsystemd-shared-244.so', 'service/tv-state.js', 'service/volume-keys.js', 'service/key-routing.js', 'service/input-sources.js',
    'native/dock/tvlauncher-dotnet.dll', 'native/dock/tvlauncher-dotnet.runtimeconfig.json', 'service/dock.js', 'service/dock-catalog.js', 'service/dotnet.js',
    'native/tuner/vetro-tuner.dll', 'native/tuner/vetro-tuner.runtimeconfig.json', 'service/tv-language.js', 'service/i18n.js', 'service/i18n-cs.js', 'service/tuner.js', 'service/plugin-tuner.js', 'service/vetro-ui.js', 
    'service/auth.js', 'service/build-info.js', 'service/blocklist.js', 'service/exec-error.js', 'service/factory-apps.js', 'service/device-info.js', 'service/component-facts.js', 'service/about-photo.js','service/app-catalog.js', 'service/app-facts.js', 'service/app-groups.js','service/app-registry.js', 'service/atomic-file.js', 'service/physical-input.js', 'service/presence.js', 'service/apps.js', 'service/component-actions.js','service/control.js',     'service/debloat.js', 'service/diagnostic-report.js', 'service/firmware-key.js', 'service/report-key.js', 'service/report-crypto.js', 'service/hbbtv.js','service/home-order.js','service/home-cleanup.js','service/registry-version.js','service/local-dns.js','service/menu-settings.js','service/main.js',
    'service/mqtt-bridge.js', 'service/mqtt.js', 'service/compat.js', 'service/package-info.js', 'service/performance-mode.js',
    'service/platform.js',
    'service/plugin-host.js',
    'service/plugin-launcher.js', 'service/disabled-ledger.js', 'service/restore.js',
    'service/updater.js', 'service/update-key.js', 'service/plugin-key.js', 'service/plugin-keys.js',
    'service/privacy.js', 'service/probe.js', 'service/quick-settings.js', 'service/quick-uninstall.js', 'service/quick-wins.js', 'service/keep-removed.js', 'service/leftovers.js', 'service/remap.js', 'service/remap-gestures.js',
    'service/samsung-remote.js', 'service/screen-controls.js', 'service/screen-status.js', 'service/service-metadata.js', 'service/settings.js', 'service/settings-backup.js', 'service/stale-service.js', 'service/system-monitor.js', 'service/systemd-lib.js','service/tv-settings.js','service/tvstore-onboot.js'
].sort());
// Pre-rendered native/dashboard.html.gz matches auth.decorate(dashboard()) byte for byte.
{
    const gz = files.find(f => decodeURIComponent(f.uri) === 'native/dashboard.html.gz').data;
    const expected = require('../service/auth.js').decorate(require('../service/dashboard.js')());
    assert.equal(require('zlib').gunzipSync(gz).toString('utf8'), expected, 'pre-rendered dashboard.html.gz matches auth.decorate(dashboard())');
}
// A service file that requires a sibling the package does not carry crashes the whole service on the TV at start.
files.filter(file => /^service\/[^/]+\.js$/.test(decodeURIComponent(file.uri))).forEach(file => {
    const owner = decodeURIComponent(file.uri), text = file.data.toString(), pattern = /require\('\.\/([^']+)'\)/g;
    let match;
    while ((match = pattern.exec(text))) {
        // The one build-only require: main.js renders the page from dashboard.js only in a source checkout; a package serves the .gz.
        if (owner === 'service/main.js' && match[1] === 'dashboard.js') { assert.ok(names.includes('native/dashboard.html.gz'), 'a package without dashboard.js carries native/dashboard.html.gz'); continue; }
        assert.ok(names.includes('service/' + match[1]), owner + ' requires ./' + match[1] + ', which is not in the package');
    }
});
const metadata = files.find(file => decodeURIComponent(file.uri) === 'service/build-info.js').data.toString();
const context = {module: {exports: {}}};
require('vm').runInNewContext(metadata, context);
assert.equal(context.module.exports.version, require('../package.json').version);
assert.ok(context.module.exports.sourceRevision === null || /^[a-f0-9]{40}$/.test(context.module.exports.sourceRevision));
assert.ok(context.module.exports.sourceDirty === null || typeof context.module.exports.sourceDirty === 'boolean');
const platform = files.find(file => decodeURIComponent(file.uri) === 'service/platform.js').data.toString();
assert.ok(platform.includes('app-only'));
// The port is fixed at build time: the default package is untouched, a chosen port reaches the widget's access origin,
// the probe page and the service, and a port the package already uses is refused.
const text = (list, name) => list.find(file => decodeURIComponent(file.uri) === name).data.toString();
// The package's own version (config.xml) is what the TV and Apps2Samsung see; the TV page compares it with the service's. A release
// that bumps one and not the other shows up as "Version differs" (an older service) or as no update in the installer.
assert.equal(/<widget\b[^>]*\sversion="([^"]+)"/.exec(text(files, 'config.xml'))[1], require('../package.json').version, 'config.xml, package.json and build-info.js carry the same version');
assert.ok(text(files, 'config.xml').includes('http://127.0.0.1:8099"'));
assert.ok(text(files, 'index.html').includes("var BASE = 'http://127.0.0.1:8099'"));
assert.ok(!('port' in context.module.exports), 'the default build records no port');
process.env.VETRO_PORT = '9123';
try {
    const custom = build.collectFiles();
    assert.ok(text(custom, 'config.xml').includes('<access origin="http://127.0.0.1:9123" subdomains="false"/>'));
    assert.ok(text(custom, 'config.xml').includes('ws://127.0.0.1:8001'), 'other ports in config.xml are left alone');
    assert.ok(!/8099/.test(text(custom, 'config.xml') + text(custom, 'index.html')), 'no leftover default port in the widget');
    assert.ok(text(custom, 'index.html').includes("var BASE = 'http://127.0.0.1:9123'"));
    const customInfo = {module: {exports: {}}};
    require('vm').runInNewContext(text(custom, 'service/build-info.js'), customInfo);
    assert.equal(customInfo.module.exports.port, 9123);
    ['80', '70000', '8001', '8002', 'abc', '9000.5', '-9000'].forEach(bad => {
        process.env.VETRO_PORT = bad;
        assert.throws(() => build.collectFiles(), /VETRO_PORT/, 'refused: ' + bad);
    });
} finally { delete process.env.VETRO_PORT; }
info.fromBuffer(build.zip(files)).then(result => {
    assert.equal(result.packageId,'vetrotvapp'); console.log('PASS standalone package: app adapter only, valid WGT manifest');
}).catch(error => {console.error(error);process.exitCode=1;});
