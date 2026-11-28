const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const extensionDir = path.resolve(__dirname, '../../extension');
const manifest = JSON.parse(fs.readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

for (const [field, icons, sizes] of [
  ['icons', manifest.icons, [16, 32, 48, 128]],
  ['action.default_icon', manifest.action?.default_icon, [16, 32, 48]],
]) {
  for (const size of sizes) {
    test(`manifest ${field} points to a ${size}x${size} PNG`, () => {
      const filename = icons?.[size];
      assert.ok(typeof filename === 'string' && filename.length > 0, `Missing ${field}[${size}]`);

      const iconPath = path.join(extensionDir, filename);
      assert.ok(fs.existsSync(iconPath), `Missing icon file: ${filename}`);
      const png = fs.readFileSync(iconPath);
      assert.deepEqual(png.subarray(0, 8), pngSignature, filename);
      assert.ok(png.length >= 33, `Truncated IHDR in ${filename}`);
      assert.equal(png.readUInt32BE(8), 13, filename);
      assert.equal(png.toString('ascii', 12, 16), 'IHDR', filename);
      assert.equal(png.readUInt32BE(16), size, `Width of ${filename}`);
      assert.equal(png.readUInt32BE(20), size, `Height of ${filename}`);
    });
  }
}
