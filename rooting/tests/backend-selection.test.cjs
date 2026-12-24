'use strict';
const assert = require('assert').strict;
const platform = require('../service/platform.js');

assert.equal(platform.backendForPlatformVersion('10'), 'vddebugmenu');
assert.equal(platform.backendForPlatformVersion('10.0.0'), 'vddebugmenu');
assert.equal(platform.backendForPlatformVersion('9.0'), 'sdb-archive');
assert.equal(platform.backendForPlatformVersion('6.5'), 'sdb-archive');
assert.equal(platform.backendForPlatformVersion('Tizen10/TV'), null);
assert.equal(platform.backendForPlatformVersion(''), null);

assert.equal(platform.backendForFirmware('T-KSU2EBUABC-1722.0'), 'physmap');
assert.equal(platform.backendForFirmware('T-PTMDEDU-1722.1'), 'physmap');
assert.equal(platform.backendForFirmware('T-PTMUABC-1722.1'), 'physmap');
assert.equal(platform.backendForFirmware('T-PTMLWWC-1740.0'), 'physmap');
assert.equal(platform.backendForFirmware('T-PTMWWC-1740.1'), 'physmap');
assert.equal(platform.backendForFirmware('T-NKLBUABC-1722.1'), 'physmap');
assert.equal(platform.backendForFirmware('T-NKLBAKUC-1722.1'), 'physmap');
assert.equal(platform.backendForFirmware('T-NKLBWWC-1740.1'), 'physmap');
assert.equal(platform.backendForFirmware('T-X22UDDEUC-1722.0'), 'physmap');
assert.equal(platform.backendForFirmware('T-NKLDDEUC-0090'), 'physmap');
assert.equal(platform.backendForFirmware('T-NKLDAKUC-0090-2123.9'), 'physmap');
assert.equal(platform.backendForFirmware('T-PTMDEUC-1720.7'), null);
assert.equal(platform.backendForFirmware('T-PTMHDEUC-0100-1245.5'), null);
assert.equal(platform.backendForFirmware('T-XYZABC-1723.0'), null);
assert.equal(platform.backendForFirmware(''), null);
assert.equal(platform.backendForFirmware(null), null);

const release = 'Tizen10/TV 10.0.0 (arm)\nVERSION = 10.0.0\nCODENAME = TTEN\nBUILD_ID=T-PTMFDEUC-0100-REL-202609171320\n';
assert.equal(platform.parseReleasePlatformVersion(release), '10.0.0');
assert.equal(platform.backendForPlatformVersion(platform.parseReleasePlatformVersion(release)), 'vddebugmenu');
assert.equal(platform.parseReleasePlatformVersion('Tizen 9.0\nVERSION = 9.0.0\n'), '9.0.0');
assert.equal(platform.payloadRuntimeForPlatform('10.0.0'), '6.0');
assert.equal(platform.payloadRuntimeForPlatform('10'), '6.0');
assert.equal(platform.payloadRuntimeForPlatform('9.0'), '6.0');
assert.equal(platform.payloadRuntimeForPlatform('6.5'), '3.1');
assert.equal(platform.payloadRuntimeForPlatform('5.5'), '3.1');
assert.equal(platform.payloadRuntimeForPlatform(''), null);
assert.equal(platform.payloadRuntimeForPlatform('Tizen10/TV'), null);

assert.equal(platform.archiveGateRefused('###############.NET Development is not supproted on the connected device model#################'), true);
assert.equal(platform.archiveGateRefused('[SECURE_LOG] this model is not supported for .net dev'), true);
assert.equal(platform.archiveGateRefused('ok'), false);
assert.equal(platform.archiveGateRefused(''), false);
assert.equal(platform.archiveGateRefused(null), false);

console.log('PASS backend selection: Tizen 10 vddebugmenu, older versions legacy, payload net6 from Tizen 9, .NET gate detector');
