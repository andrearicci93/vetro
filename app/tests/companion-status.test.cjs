const assert = require('assert').strict;
const apps = require('../service/apps.js');
const NOW = 1700000000000;
const AT = 1700000000;

function report(overrides) {
  return Object.assign({
    receivedAt: AT,
    probe: {packages: {ok: true}, apps: {ok: true}},
    packages: [], apps: []
  }, overrides || {});
}
function status(value) { return apps.companionStatus(value, NOW); }
function ui(name) { return {id: 'org.vetro.physmap', packageId: 'org.vetro.physmap', name: name}; }
function pkg() { return {id: 'org.vetro.physmap', version: '2.12.32'}; }

const empty = apps.companionStatus(null);
assert.equal(empty.installed, null, 'no probe means unknown, not absent');
assert.equal(empty.source, null);

const currentInstall = status(report({packages: [pkg()], apps: [ui('Vetro Root Companion')]}));
assert.equal(currentInstall.installed, true);
assert.equal(currentInstall.source, 'public-app-probe');
assert.equal(currentInstall.variant, 'install');
assert.equal(currentInstall.version, '2.12.32');
assert.equal(currentInstall.collectedAt, '2023-11-14T22:13:20.000Z');
assert.equal(currentInstall.stale, false);
assert.equal(currentInstall.label, 'Vetro Root Companion');

const legacyInstall = status(report({packages: [pkg()], apps: [ui('Vetro Physmap Persist')]}));
assert.equal(legacyInstall.installed, true, 'the recorded legacy install label remains supported');
assert.equal(legacyInstall.variant, 'install');
assert.equal(legacyInstall.label, 'Vetro Physmap Persist');

const legacyRestore = status(report({packages: [pkg()], apps: [ui('Vetro Physmap Restore')]}));
assert.equal(legacyRestore.installed, false);
assert.equal(legacyRestore.variant, 'restore');
assert.equal(legacyRestore.label, 'Vetro Physmap Restore');

const experimentalLabel = status(report({packages: [pkg()], apps: [ui('Vetro Physmap Probe')]}));
assert.equal(experimentalLabel.installed, null, 'experimental packages are not promoted to the install Companion');
assert.equal(experimentalLabel.variant, 'unknown');

const packageOnly = status(report({packages: [pkg()], apps: []}));
assert.equal(packageOnly.installed, null, 'package ID alone cannot distinguish install from Restore');
assert.equal(packageOnly.variant, 'unknown');
assert.equal(packageOnly.stale, false, 'current but ambiguous is not the same as old');

const serviceOnly = status(report({probe: {packages: {ok: false}, apps: {ok: true}}, apps: [{id: 'org.vetro.physmap.svc', packageId: 'org.vetro.physmap', name: 'Vetro Root Companion agent'}]}));
assert.equal(serviceOnly.installed, null, 'the shared service label cannot distinguish the variants');
assert.equal(serviceOnly.variant, 'unknown');

const appOnlyInstall = status(report({probe: {packages: {ok: false}, apps: {ok: true}}, apps: [ui('Vetro Root Companion')]}));
assert.equal(appOnlyInstall.installed, true, 'the current install UI label is positive evidence');
assert.equal(appOnlyInstall.variant, 'install');

const restore = status(report({packages: [pkg()], apps: [ui('Vetro Root Companion Restore')]}));
assert.equal(restore.installed, false, 'Restore is not the install Companion');
assert.equal(restore.variant, 'restore');
assert.equal(restore.stale, false);

const unknownLabel = status(report({packages: [pkg()], apps: [ui('Localized companion name')]}));
assert.equal(unknownLabel.installed, null, 'an unrecognised label stays unknown');
assert.equal(unknownLabel.variant, 'unknown');

const absent = status(report({packages: [{id: 'org.example.other'}], apps: []}));
assert.equal(absent.installed, false, 'a current successful package inventory proves absence');
assert.equal(absent.source, 'public-package-probe');

const appsOnlyAbsence = status(report({probe: {packages: {ok: false}, apps: {ok: true}}, apps: [{id: 'org.example.other'}]}));
assert.equal(appsOnlyAbsence.installed, null, 'a filtered app list cannot prove package absence');

const carriedPositive = status(report({probe: {}, carried: ['packages', 'apps'], packages: [pkg()], apps: [ui('Vetro Root Companion')]}));
assert.equal(carriedPositive.installed, true);
assert.equal(carriedPositive.stale, true, 'carried evidence is last-seen, not current');

const carriedNegative = status(report({probe: {}, carried: ['packages'], packages: [], apps: []}));
assert.equal(carriedNegative.installed, null, 'a carried empty list cannot prove current absence');

const failedProbe = status(report({probe: {packages: {ok: false}, apps: {ok: false}}, packages: [], apps: []}));
assert.equal(failedProbe.installed, null, 'a failed package read is unknown');

const oldNegative = status(report({receivedAt: 1, packages: [], apps: []}));
assert.equal(oldNegative.installed, null, 'an old saved probe cannot prove current absence');
const oldPositive = status(report({receivedAt: 1, packages: [pkg()], apps: [ui('Vetro Root Companion')]}));
assert.equal(oldPositive.installed, true);
assert.equal(oldPositive.stale, true, 'an old positive is last-seen evidence only');
const oldRestore = status(report({receivedAt: 1, packages: [pkg()], apps: [ui('Vetro Root Companion Restore')]}));
assert.equal(oldRestore.installed, null, 'an old Restore label cannot prove the current variant');
assert.equal(oldRestore.variant, 'restore');
assert.equal(oldRestore.stale, true);

const currentPackageWins = status(report({carried: ['apps'], packages: [], apps: [ui('Vetro Root Companion')]}));
assert.equal(currentPackageWins.installed, false, 'a current package absence beats a carried app positive');
const conflicting = status(report({packages: [], apps: [ui('Vetro Root Companion')]}));
assert.equal(conflicting.installed, null, 'contradictory current inventories stay unknown');
assert.equal(conflicting.source, 'conflicting-public-probes');

console.log('PASS companion presence is tri-state, variant-aware and keeps probe provenance');
