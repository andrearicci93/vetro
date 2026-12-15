'use strict';
const assert=require('assert').strict;
const catalog=require('../service/app-catalog.js'),facts=require('../service/app-facts.js'),apps=require('../service/apps.js');
const d=id=>catalog.describe({appId:id,packageId:id});
assert.equal(d('com.samsung.tv.acr-service-app').role,'tracking');
assert.equal(d('com.samsung.tv.alexa-client').area,'voice');
assert.equal(d('org.tizen.ep-hotel-factory').role,'unused');
assert.equal(d('org.tizen.tv-viewer').role,'keep');
assert.equal(d('com.samsung.tv.csfs').role,'keep');
assert.equal(d('com.samsung.tv.coba.adagent').role,'keep','protected Smart Hub dependency stays keep');
assert.equal(d('org.tizen.provider-resetpsid').area,'samsung','resetting the advertising ID is not tracking');
assert.equal(d('com.samsung.tv.coba.setting.aitech').area,'home');
assert.equal(d('vetrotvapp').role,'keep');
assert.deepEqual(d('com.samsung.tv.aov-service').startsOn,['system event'],'event launches come from the manifest');
assert.ok(d('com.samsung.tv.alexa-client').access.includes('microphone'));
assert.ok(d('com.samsung.tv.alexa-client').referencedBy.length>5);
assert.equal(d('unknown.package.id').source,'name rules');
assert.ok(Object.keys(facts.packages).length>300);
assert.ok(!JSON.stringify(facts).match(/192\.168|\/Users\/|keysequence:\/\//),'no local data or key sequences shipped');
const rows=apps.normalize([{id:'com.samsung.tv.acr-service-app',packageId:'com.samsung.tv.acr-service-app'}],[]);
assert.equal(rows[0].role,'tracking','probe-only rows carry the catalog too');
// Apps seen on three other TVs (issues #14, #17, #26), whose names the rules did not know
['com.samsung.tv.coba.privacychoice','com.samsung.tv.adagent-service','org.tizen.pisa-control-service'].forEach(id=>assert.equal(d(id).area,'tracking',id));
['AQKO41xyKP.AmazonAlexa','com.samsung.tv.device-assistant-service','com.samsung.tv.salute-assistant','com.samsung.tv.google-fullscreen-app','org.tizen.tts-download-service'].forEach(id=>assert.equal(d(id).area,'voice',id));
assert.equal(catalog.describe({appId:'IkWsFHtOY9.StremioService',packageId:'IkWsFHtOY9',origin:'installed'}).role,'optional','a store-installed app is optional, not a system service to keep');
assert.equal(catalog.describe({appId:'com.samsung.tv.unknown-core',packageId:'com.samsung.tv.unknown-core',origin:'system'}).role,'keep','unknown system packages stay protected by default');
// Tizen 9 voice & AI Sound entries
assert.equal(d('com.samsung.tv.wakeupless').area,'voice');
assert.equal(d('com.samsung.tv.wakeupless').role,'optional');
assert.ok(d('com.samsung.tv.wakeupless').purpose);
['com.samsung.tv.utterance-recommender-app','com.samsung.tv.utterance-recommender-core'].forEach(id=>{
 const desc=catalog.describe({appId:id,packageId:'com.samsung.tv.utterance-recommender-service'});
 assert.equal(desc.area,'voice',id);assert.equal(desc.role,'optional',id);assert.ok(desc.purpose,id);
});
['com.samsung.tv.aisound-app','com.samsung.tv.aisound-app-engine'].forEach(id=>{
 assert.equal(d(id).area,'devices',id);assert.equal(d(id).role,'optional',id);assert.ok(d(id).purpose,id);
});
['com.samsung.tv.passthru-service','com.samsung.tv.aov-service'].forEach(id=>{
 assert.equal(d(id).area,'voice',id);assert.equal(d(id).role,'optional',id);assert.ok(d(id).purpose,id);
});
['org.tizen.ScreenMirroring-app-tv','dmr_service_app'].forEach(id=>{
 assert.equal(d(id).area,'sharing',id);assert.equal(d(id).role,'optional',id);assert.ok(d(id).purpose,id);
});
assert.equal(d('com.samsung.tv.mde-framework').area,'samsung');
assert.equal(d('com.samsung.tv.mde-framework').role,'optional');
assert.ok(d('com.samsung.tv.mde-framework').purpose);
console.log('PASS app catalog: areas, roles, protected keeps, firmware facts, no private data');
