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
const FILE_LINE = 'FILE itemsAESPassphraseDecrypted.txt ' + Buffer.from(Buffer.from(HEX416, 'hex')).toString('base64');

(async () => {
    // Parsing: only the items blob's HEX is kept, the longest answer wins; the OpenAPI (per-device) answer is excluded.
    assert.equal(fw.parseItemsHex(HELPER_OK), HEX416);
    assert.equal(fw.parseItemsHex(HELPER_REFUSED), null);
    assert.equal(fw.parseItemsHex(''), null);
    assert.equal(fw.parseItemsHex('ABI blob=itemsAESPassphraseEncrypted.txt\nHEX zz\nDONE'), null, 'non-hex dropped');
    assert.equal(fw.parseItemsHex('ABI blob=itemsAESPassphraseEncrypted.txt\nHEX ' + 'ab'.repeat(16) + '\nDONE\nABI blob=itemsAESPassphraseEncrypted.txt\nHEX ' + 'ab'.repeat(416) + '\nDONE'), 'ab'.repeat(416), 'longest wins');

    // Decrypted-file lines: only items* files are read, never the OpenAPI (per-device) ones.
    assert.equal(fw.parseFileAnswer(FILE_LINE), HEX416);
    assert.equal(fw.parseFileAnswer('FILE OpenAPIAESPassphraseDecrypted.txt ' + Buffer.from(Buffer.from(HEX80, 'hex')).toString('base64')), null, 'OpenAPI decrypted file never read');
    assert.equal(fw.parseFileAnswer('FILE itemsAESPassphraseDecrypted.txt !!!'), null, 'bad base64 dropped');
    assert.equal(fw.parseFileAnswer(''), null);

    // Gating: the hash and the raw answer are exported only when the export's toggles asked for them.
    const sha = crypto.createHash('sha256').update(Buffer.from(HEX416, 'hex')).digest('hex');
    const run = (out, opts) => fw.read(() => Promise.resolve({stdout: out, exit_code: 0}), opts);
    assert.deepStrictEqual(await run(HELPER_OK, {hash: true, raw: true}), {bytes: 416, source: 'swu-ta', sha256: sha, hex: HEX416});
    assert.deepStrictEqual(await run(HELPER_OK, {}), {bytes: 416, source: 'swu-ta'}, 'no hash, no raw key without the toggles');
    assert.deepStrictEqual(await run(HELPER_OK, {hash: true}), {bytes: 416, source: 'swu-ta', sha256: sha});
    assert.deepStrictEqual(await run(FILE_LINE + '\n', {raw: true}), {bytes: 416, source: 'decrypted-file', hex: HEX416}, 'a decrypted file on the TV wins without any TA call');
    assert.deepStrictEqual(await run(FILE_LINE + '\n' + HELPER_OK, {}), {bytes: 416, source: 'decrypted-file'}, 'file answer takes precedence over the TA answer');

    // The TA ran the sweep but refused the items blob; the helper itself failing is a different code.
    await assert.rejects(run(HELPER_REFUSED, {}), e => e.code === 'ta-refused');
    await assert.rejects(run('', {}), e => e.code === 'command-failed');
    await assert.rejects(run('HELPER_INTEGRITY_FAILED\n', {}), e => e.code === 'command-failed');
    await assert.rejects(fw.read(() => Promise.reject(Object.assign(new Error('gone'), {code: 'no-root-agent'})), {}), e => e.code === 'no-root-agent');

    // The upload fits the root agent's 64 KiB /exec body with margin, and the script is hardened:
    // private temp dir + trap cleanup, integrity check before exec, device-side timeout, decrypted-file read.
    const s = fw.runScript();
    const m = /^echo (\S+) \| base64 -d > "\$d\/keyhelper\.dll"$/m.exec(s);
    assert(m, 'the script drops the helper dll into the private temp dir');
    assert.equal(Buffer.from(m[1], 'base64').length, 14336, 'the dll is embedded whole');
    assert.equal(crypto.createHash('sha256').update(Buffer.from(m[1], 'base64')).digest('hex'), fw.DLL_SHA256, 'embedded dll matches the pinned sha256');
    assert(s.includes('mktemp -d /tmp/vetro-fwkey.XXXXXX'), 'private temp dir');
    assert(s.includes("trap 'rm -rf \"$d\"' EXIT"), 'cleanup trap');
    assert(s.includes('sha256sum -c -'), 'integrity check before exec');
    assert(s.includes('timeout 45 /usr/bin/dotnet'), 'device-side timeout');
    assert(s.includes('itemsAESPassphraseDecrypted.txt'), 'reads decrypted passphrase files if present');
    assert(s.includes('DOTNET_ROLL_FORWARD=LatestMajor'), 'rolls forward to the TV runtime');
    const cmd = 'echo ' + Buffer.from(s).toString('base64') + ' | base64 -d | sh';
    assert(cmd.length < 49152, 'command stays under the 48 KiB budget, got ' + cmd.length);
    console.log('PASS firmware-key helper: parse, file answers, toggle gating, refusal codes, hardened script, size budget');
})().catch(e => { console.error(e); process.exit(1); });
