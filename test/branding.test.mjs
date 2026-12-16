import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../' + path, import.meta.url));
const pngSignature = '89504e470d0a1a0a';

test('platform and installer icon configuration uses the shipped brand assets', async () => {
  const { build } = JSON.parse(await read('package.json'));
  assert.equal(build.mac.icon, 'build/icon.icns');
  assert.equal(build.win.icon, 'build/icon.ico');
  for (const key of ['installerIcon', 'uninstallerIcon', 'installerHeaderIcon']) {
    assert.equal(build.nsis[key], build.win.icon);
  }
  assert.equal(build.linux.icon, 'renderer/assets/cap-tools.png');
  const png = await read(build.linux.icon);
  assert.equal(png.subarray(0, 8).toString('hex'), pngSignature);
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 256);
  assert.equal(png[25], 6);
  assert.match(await read('renderer/base.css').then(b => b.toString()), /url\("\.\/assets\/cap-tools\.svg"\)/);
});

test('Windows icon contains seven untruncated app and shell sizes', async () => {
  const ico = await read('build/icon.ico');
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 7);
  assert.deepEqual([...Array(7)].map((_, i) => {
    const entry = 6 + i * 16;
    const size = ico[entry] || 256;
    assert.equal(ico[entry + 1] || 256, size);
    assert.equal(ico.readUInt16LE(entry + 6), 32);
    const offset = ico.readUInt32LE(entry + 12);
    assert.ok(offset >= 118 && offset + ico.readUInt32LE(entry + 8) <= ico.length);
    assert.equal(ico.readUInt32LE(offset), 40);
    assert.equal(ico.readUInt32LE(offset + 4), size);
    assert.equal(ico.readUInt32LE(offset + 8), size * 2);
    const maskOffset = offset + 40 + size * size * 4;
    assert.equal(ico.readUInt32LE(entry + 8), 40 + size * size * 4 + Math.ceil(size / 32) * 4 * size);
    assert.ok(ico[maskOffset] & 128, 'corner must remain transparent in the legacy mask');
    // Even the 16 px file has solid dark and bright green pixels and a
    // separate, pale opening. An old or near-monochrome icon fails here.
    const colors=Array.from({length:size*size},(_,pixel)=>{
      const i=offset+40+pixel*4;
      return [ico[i+2],ico[i+1],ico[i],ico[i+3]];
    }).filter(([, , ,alpha])=>alpha>235);
    assert.ok(colors.some(([r,g,b])=>r<26&&g>=75&&g<145&&g-b>12),'dark green face');
    assert.ok(colors.some(([r,g,b])=>r<85&&g>157&&g-b>42),'bright green face');
    assert.ok(colors.some(([r,g,b])=>r>230&&g>244&&b>230),'light tile');
    return size;
  }), [16, 24, 32, 48, 64, 128, 256]);
});

test('Mac icon contains valid Retina PNG entries through 1024 px', async () => {
  const icns = await read('build/icon.icns');
  assert.equal(icns.toString('ascii', 0, 4), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length);
  const sizes = new Map();
  for (let offset = 8; offset < icns.length;) {
    const size = icns.readUInt32BE(offset + 4);
    assert.ok(size >= 8 && offset + size <= icns.length);
    if (icns.subarray(offset + 8, offset + 16).toString('hex') === pngSignature) {
      const width = icns.readUInt32BE(offset + 24);
      assert.equal(icns.readUInt32BE(offset + 28), width);
      sizes.set(icns.toString('ascii', offset, offset + 4), width);
    }
    offset += size;
  }
  assert.equal(sizes.get('ic11'), 32);
  assert.equal(sizes.get('ic13'), 256);
  assert.equal(sizes.get('ic10'), 1024);
});
