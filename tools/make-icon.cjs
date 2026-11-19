const fs = require('node:fs');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');
const root = path.join(__dirname, '../assets');
fs.mkdirSync(root, { recursive: true });
const sizes = [16, 24, 32, 48, 64, 128, 256],
  images = [];
for (const size of sizes) {
  const c = createCanvas(size, size),
    ctx = c.getContext('2d');
  ctx.scale(size / 256, size / 256);
  ctx.fillStyle = '#b5dfa5';
  ctx.beginPath();
  ctx.roundRect(0, 0, 256, 256, 54);
  ctx.fill();
  ctx.strokeStyle = '#214530';
  ctx.lineWidth = 12;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  function stroke(points, close = false) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    points.slice(1).forEach((p) => ctx.lineTo(...p));
    if (close) ctx.closePath();
    ctx.stroke();
  }
  stroke(
    [
      [48, 89],
      [128, 46],
      [208, 89],
      [128, 133],
    ],
    true,
  );
  stroke([
    [48, 125],
    [128, 169],
    [208, 125],
  ]);
  stroke([
    [48, 162],
    [128, 206],
    [208, 162],
  ]);
  const data = c.toBuffer('image/png');
  images.push(data);
  if (size === 256) fs.writeFileSync(path.join(root, 'icon.png'), data);
}
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let cursor = header.length;
sizes.forEach((s, i) => {
  const n = 6 + 16 * i;
  header[n] = header[n + 1] = s % 256;
  header.writeUInt16LE(1, n + 4);
  header.writeUInt16LE(32, n + 6);
  header.writeUInt32LE(images[i].length, n + 8);
  header.writeUInt32LE(cursor, n + 12);
  cursor += images[i].length;
});
fs.writeFileSync(path.join(root, 'icon.ico'), Buffer.concat([header, ...images]));
