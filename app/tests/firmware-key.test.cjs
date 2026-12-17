'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fw = require('../service/firmware-key.js');

const HEX416 = 'ab'.repeat(416);
const HEX80 = 'ee'.repeat(80);
const HELPER_OK = [
    'SWEEP login=USER blob=OpenAPIAESPassphraseEncrypted.txt',
    'TRY cmd=3 login=USER blob=OpenAPIAESPassphraseEncrypted.txt v0 -> 0x00000000 origin 0x00000000 len 80',
    'ABI cmd=3 login=USER blob=OpenAPIAESPassphraseEncrypted.txt v0',
    'RESULT_LEN 80', 'TEXT ...', 'HEX ' + HEX80, 'DONE',
    'SWEEP login=USER blob=itemsAESPassphraseEncrypted.txt',
    'TRY cmd=3 login=USER blob=itemsAESPassphraseEncrypted.txt v0 -> 0x00000000 origin 0x00000000 len 416',
    'ABI cmd=3 login=USER blob=itemsAESPassphraseEncrypted.txt v0',
    'RESULT_LEN 416', 'TEXT ...', 'HEX ' + HEX416, 'DONE'
].join('\n') + '\n';
const HELPER_REFUSED = 'SWEEP login=USER blob=itemsAESPassphraseEncrypted.txt\n' +
    'TRY cmd=3 login=USER blob=itemsAESPassphraseEncrypted.txt v0 -> 0xffff0000 origin 0x00000004 len 0\n';

(async () => {
    // Parsing: only the items blob's HEX is kept, the longest answer wins; the OpenAPI (per-device) answer is excluded.
    assert.equal(fw.parseItemsHex(HELPER_OK), HEX416);
    assert.equal(fw.parseItemsHex(HELPER_REFUSED), null);
    assert.equal(fw.parseItemsHex(''), null);
    assert.equal(fw.parseItemsHex('ABI blob=itemsAESPassphraseEncrypted.txt\nHEX zz\nDONE'), null, 'non-hex dropped');
    assert.equal(fw.parseItemsHex('ABI blob=itemsAESPassphraseEncrypted.txt\nHEX ' + 'ab'.repeat(16) + '\nDONE\nABI blob=itemsAESPassphraseEncrypted.txt\nHEX ' + 'ab'.repeat(416) + '\nDONE'), 'ab'.repeat(416), 'longest wins');

    // Gating: the hash and the raw answer are exported only when the export's toggles asked for them.
    const sha = crypto.createHash('sha256').update(Buffer.from(HEX416, 'hex')).digest('hex');
    const run = (out, opts) => fw.read(() => Promise.resolve({stdout: out, exit_code: 0}), opts);
    assert.deepStrictEqual(await run(HELPER_OK, {hash: true, raw: true}), {bytes: 416, sha256: sha, hex: HEX416});
    assert.deepStrictEqual(await run(HELPER_OK, {}), {bytes: 416}, 'no hash, no raw key without the toggles');
    assert.deepStrictEqual(await run(HELPER_OK, {hash: true}), {bytes: 416, sha256: sha});
    assert.deepStrictEqual(await run(HELPER_OK, {raw: true}), {bytes: 416, hex: HEX416});

    // The TA ran the sweep but refused the items blob; the helper itself failing is a different code.
    await assert.rejects(run(HELPER_REFUSED, {}), e => e.code === 'ta-refused');
    await assert.rejects(run('', {}), e => e.code === 'command-failed');
    await assert.rejects(fw.read(() => Promise.reject(Object.assign(new Error('gone'), {code: 'no-root-agent'})), {}), e => e.code === 'no-root-agent');

    // The upload fits the root agent's 64 KiB /exec body: one base64'd script carrying the whole helper.
    const s = fw.runScript();
    const m = /^echo (\S+) \| base64 -d > \/tmp\/vetro-fwkey\/keyhelper\.dll$/m.exec(s);
    assert(m, 'the script drops the helper dll first');
    assert.equal(Buffer.from(m[1], 'base64').length, 14336, 'the dll is embedded whole');
    assert(s.includes('DOTNET_ROLL_FORWARD=LatestMajor'), 'rolls forward to the TV\'s runtime');
    assert(s.includes('rm -rf /tmp/vetro-fwkey'), 'cleans up after itself');
    const cmd = 'echo ' + Buffer.from(s).toString('base64') + ' | base64 -d | sh';
    assert(cmd.length + 16 < 65536, 'command fits the /exec body limit, got ' + cmd.length);
    console.log('PASS firmware-key helper: parse, toggle gating, refusal codes, embedded size');
})().catch(e => { console.error(e); process.exit(1); });
