// Each one-pixel image uses palette index zero (red). The screen background
// is index one (green). The third image treats red as transparent.
function pixel(x, delay, control) {
  const gce = Buffer.from([0x21, 0xf9, 4, control, delay, 0, 0, 0]);
  const image = Buffer.from([0x2c, x, 0, 0, 0, 1, 0, 1, 0, 0]);
  const codes = Buffer.from([2, 2, 0x44, 1, 0]); // clear, index 0, end
  return Buffer.concat([gce, image, codes]);
}

export const backgroundGif = Buffer.concat([
  Buffer.from("GIF89a"),
  Buffer.from([2, 0, 1, 0, 0x80, 1, 0]),
  Buffer.from([255, 0, 0, 0, 255, 0]),
  pixel(0, 3, 4),
  pixel(1, 7, 8),
  pixel(0, 13, 9),
  pixel(1, 5, 4),
  Buffer.from([0x3b]),
]);
