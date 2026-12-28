// Generate the local PNG and ICO resources from our own vector mark. No external artwork is fetched.
import { readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";
const root = "site/brand/";
const mark = readFileSync(root + "logo.svg");
const raster = (size: number) => sharp(mark).resize(size, size).png().toBuffer();
for (const [file, size] of [["icon.png", 512], ["icon-192.png", 192], ["apple-icon.png", 180]] as const) {
  writeFileSync(root + file, await raster(size));
}
const sizes = [16, 32, 48, 64];
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
const data: Buffer[] = [header];
let offset = header.length;
for (const [i, size] of sizes.entries()) {
  const entry = 6 + i * 16;
  const frame = await raster(size);
  header[entry] = header[entry + 1] = size;
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(frame.length, entry + 8);
  header.writeUInt32LE(offset, entry + 12);
  data.push(frame);
  offset += frame.length;
}
writeFileSync(root + "favicon.ico", Buffer.concat(data));
