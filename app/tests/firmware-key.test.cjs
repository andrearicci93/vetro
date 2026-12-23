'use strict';
const assert = require('assert');
const crypto = require('crypto');
const dotnet = require('../service/dotnet.js');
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

// Real G85SB (T-PTMLWWC-1740.0, Tizen 6.5) vector: the 80 raw passphrase bytes VetroKeyProbe read
// from the TV, reformatted as the TA's 416-byte answer (8 lines x 10 "0xNN" tokens, a comma after
// every token but the last, ten trailing newlines). SHA-256 of the first 406 bytes (the answer with
// the trailing newlines stripped) is the board key that decrypts the T-PTMLDEUC 1720.7 package.
const G85SB_RAW = '55cd4416c88ba3575ffc3ab1827295d66691e4efd4b7bb69267b6812dadc7cb76219d26192a29bb6a696867715e1d8ed19f85a8ee7a747f9964eca57ccc49ed6515aab7921d425a9b6ba4e266729e222';
const G85SB_KEY = '1b15fb5f95426ebb5bbdd2c6cf4398964e07b4314e80b1eac52c6c723258d979';
function g85sbAnswer() {
    const tokens = Buffer.from(G85SB_RAW, 'hex').toString('hex').match(/../g).map(h => '0x' + h);
    const lines = [];
    for (let i = 0; i < 8; i++) lines.push(tokens.slice(i * 10, i * 10 + 10).join(',') + (i < 7 ? ',' : ''));
    return lines.join('\n') + '\n'.repeat(10);
}
const G85SB_ANSWER = Buffer.from(g85sbAnswer(), 'utf8');
const G85SB_HEX = G85SB_ANSWER.toString('hex');
const HELPER_G85SB = [
    'TIZEN 6.5',
    'PROFILE legacy',
    'BLOB /usr/share/org.tizen.tv.swu/itemsAESPassphraseEncrypted.txt 416 bytes',
    'SWEEP login=PUBLIC blob=itemsAESPassphraseEncrypted.txt profile=legacy',
    'TRY cmd=3 login=PUBLIC blob=itemsAESPassphraseEncrypted.txt legacy -> 0x00000000 origin 0x00000000 len 416',
    'ABI cmd=3 login=PUBLIC blob=itemsAESPassphraseEncrypted.txt legacy',
    'RESULT_LEN 416', 'TEXT ...', 'HEX ' + G85SB_HEX, 'DONE'
].join('\n') + '\n';

(async () => {
    // Parsing: only the items blob's HEX is kept, the longest answer wins; the OpenAPI (per-device) answer is excluded.
    assert.equal(fw.parseItemsHex(HELPER_OK), HEX416);
    assert.equal(fw.parseItemsHex(HELPER_G85SB), G85SB_HEX, 'v8 helper output (profile name in the ABI line) parses');
    assert.equal(fw.parseItemsHex(HELPER_REFUSED), null);
    assert.equal(fw.parseItemsHex(''), null);
    assert.equal(fw.parseItemsHex('ABI blob=itemsAESPassphraseEncrypted.txt\nHEX zz\nDONE'), null, 'non-hex dropped');
    assert.equal(fw.parseItemsHex('ABI blob=itemsAESPassphraseEncrypted.txt\nHEX ' + 'ab'.repeat(16) + '\nDONE\nABI blob=itemsAESPassphraseEncrypted.txt\nHEX ' + 'ab'.repeat(416) + '\nDONE'), 'ab'.repeat(416), 'longest wins');

    // Decrypted-file lines: only items* files are read, never the OpenAPI (per-device) ones.
    assert.equal(fw.parseFileAnswer(FILE_LINE), HEX416);
    assert.equal(fw.parseFileAnswer('FILE OpenAPIAESPassphraseDecrypted.txt ' + Buffer.from(Buffer.from(HEX80, 'hex')).toString('base64')), null, 'OpenAPI decrypted file never read');
    assert.equal(fw.parseFileAnswer('FILE itemsAESPassphraseDecrypted.txt !!!'), null, 'bad base64 dropped');
    assert.equal(fw.parseFileAnswer(''), null);

    // Format detection and key derivation. The G85SB vector is real: the derived SHA-256 key is the
    // known board key, and the stripped text is exactly the first 406 bytes of the 416-byte answer.
    assert.equal(G85SB_ANSWER.length, 416);
    assert.equal(fw.detectFormat(G85SB_ANSWER), 'formatted-ascii');
    assert.equal(fw.detectFormat(Buffer.from(HEX416, 'hex')), 'raw', 'binary answers are raw');
    assert.equal(fw.detectFormat(Buffer.from('0x55,0xcd', 'utf8')), 'formatted-ascii');
    assert.equal(fw.detectFormat(Buffer.from('hello world', 'utf8')), 'raw', 'printable but not a token list');
    const derived = fw.deriveKeys(G85SB_ANSWER);
    assert.equal(derived.format, 'formatted-ascii');
    assert.equal(derived.key32.toString('hex'), G85SB_KEY, 'SHA-256 of the stripped answer is the known G85SB board key');
    const stripped = G85SB_ANSWER.slice(0, 406);
    assert.equal(stripped.toString('utf8'), g85sbAnswer().replace(/\n+$/, ''), 'stripping trailing newlines equals the first 406 bytes');
    assert.equal(derived.key16.toString('hex'), crypto.createHash('md5').update(stripped).digest('hex'), 'MD5 of the same stripped text');
    assert.deepStrictEqual(fw.deriveKeys(Buffer.from(HEX416, 'hex')), {format: 'raw', key32: null, key16: null}, 'raw answers get no derivation');

    // Gating: the fingerprints and the raw material are exported only when the export's toggles asked for them.
    const sha = crypto.createHash('sha256').update(Buffer.from(HEX416, 'hex')).digest('hex');
    const key32 = Buffer.from(G85SB_KEY, 'hex');
    const shaKey = crypto.createHash('sha256').update(key32).digest('hex');
    const shaKey16 = crypto.createHash('sha256').update(derived.key16).digest('hex');
    const run = (out, opts) => fw.read(() => Promise.resolve({stdout: out, exit_code: 0}), opts);
    assert.deepStrictEqual(await run(HELPER_OK, {hash: true, raw: true}), {bytes: 416, source: 'swu-ta', format: 'raw', sha256: sha, hex: HEX416});
    assert.deepStrictEqual(await run(HELPER_OK, {}), {bytes: 416, source: 'swu-ta', format: 'raw'}, 'no hash, no raw key without the toggles');
    assert.deepStrictEqual(await run(HELPER_OK, {hash: true}), {bytes: 416, source: 'swu-ta', format: 'raw', sha256: sha});
    assert.deepStrictEqual(await run(FILE_LINE + '\n', {raw: true}), {bytes: 416, source: 'decrypted-file', format: 'raw', hex: HEX416}, 'a decrypted file on the TV wins without any TA call');
    assert.deepStrictEqual(await run(FILE_LINE + '\n' + HELPER_OK, {}), {bytes: 416, source: 'decrypted-file', format: 'raw'}, 'file answer takes precedence over the TA answer');
    // Formatted-ascii answer: the fingerprint is of the derived key, and keyraw adds the derived keys.
    assert.deepStrictEqual(await run(HELPER_G85SB, {}), {bytes: 416, source: 'swu-ta', format: 'formatted-ascii'});
    assert.deepStrictEqual(await run(HELPER_G85SB, {hash: true}), {bytes: 416, source: 'swu-ta', format: 'formatted-ascii', sha256: shaKey, sha256Md5: shaKey16});
    assert.deepStrictEqual(await run(HELPER_G85SB, {hash: true, raw: true}), {
        bytes: 416, source: 'swu-ta', format: 'formatted-ascii',
        sha256: shaKey, sha256Md5: shaKey16,
        hex: G85SB_HEX, keyHex: G85SB_KEY, keyHexMd5: derived.key16.toString('hex')
    });
    assert.deepStrictEqual(await run(HELPER_G85SB, {raw: true}), {
        bytes: 416, source: 'swu-ta', format: 'formatted-ascii',
        hex: G85SB_HEX, keyHex: G85SB_KEY, keyHexMd5: derived.key16.toString('hex')
    }, 'keyraw alone carries the material, no fingerprints');

    // The TA ran the sweep but refused the items blob; the helper itself failing is a different code.
    await assert.rejects(run(HELPER_REFUSED, {}), e => e.code === 'ta-refused');
    await assert.rejects(run('', {}), e => e.code === 'command-failed');
    await assert.rejects(run('HELPER_INTEGRITY_FAILED\n', {}), e => e.code === 'command-failed');
    await assert.rejects(fw.read(() => Promise.reject(Object.assign(new Error('gone'), {code: 'no-root-agent'})), {}), e => e.code === 'no-root-agent');

    // The upload fits the root agent's 64 KiB /exec body with margin, and the script is hardened:
    // private temp dir + trap cleanup, integrity check before exec, device-side timeout, decrypted-file read.
    const originalDotnetCommand = dotnet.command;
    let s, recovered, loaded;
    try {
        dotnet.command = () => '/usr/bin/dotnet';
        s = fw.runScript();
        dotnet.command = () => '/dev/shm/vetro-dotnet1720';
        recovered = fw.runScript();
        dotnet.command = () => '/lib/ld-linux.so.3 /dev/shm/vetro-dotnet1720';
        loaded = fw.runScript();
    } finally {
        dotnet.command = originalDotnetCommand;
    }
    const m = /^echo (\S+) \| base64 -d > "\$d\/keyhelper\.dll"$/m.exec(s);
    assert(m, 'the script drops the helper dll into the private temp dir');
    assert.equal(Buffer.from(m[1], 'base64').length, 14336, 'the dll is embedded whole');
    assert.equal(crypto.createHash('sha256').update(Buffer.from(m[1], 'base64')).digest('hex'), fw.DLL_SHA256, 'embedded dll matches the pinned sha256');
    assert(s.includes('mktemp -d /tmp/vetro-fwkey.XXXXXX'), 'private temp dir');
    assert(s.includes("trap 'rm -rf \"$d\"' EXIT"), 'cleanup trap');
    assert(s.includes('sha256sum -c -'), 'integrity check before exec');
    assert(s.includes('timeout 45 /usr/bin/dotnet'), 'device-side timeout with the CLI host');
    assert(recovered.includes('timeout 45 /dev/shm/vetro-dotnet1720 "$d/keyhelper.dll"'), 'recovered host keeps the device-side timeout');
    assert(recovered.includes('else /dev/shm/vetro-dotnet1720 "$d/keyhelper.dll"'), 'recovered host also runs without timeout(1)');
    assert(!recovered.includes('/usr/bin/dotnet'), 'recovered host does not fall back to a missing CLI');
    assert(loaded.includes('timeout 45 /lib/ld-linux.so.3 /dev/shm/vetro-dotnet1720 "$d/keyhelper.dll"'), 'loader host and its argument stay intact');
    assert(s.includes('itemsAESPassphraseDecrypted.txt'), 'reads decrypted passphrase files if present');
    assert(s.includes('DOTNET_ROLL_FORWARD=LatestMajor'), 'rolls forward to the TV runtime');
    const cmd = 'echo ' + Buffer.from(s).toString('base64') + ' | base64 -d | sh';
    assert(cmd.length < 49152, 'command stays under the 48 KiB budget, got ' + cmd.length);
    console.log('PASS firmware-key helper: parse, file answers, format detection, G85SB derivation vector, toggle gating, refusal codes, hardened script, size budget');
})().catch(e => { console.error(e); process.exit(1); });
