#!/usr/bin/env node
// Builds the two files our site serves for connecting a website, from site-kit/:
//
//   public/developers/connect-website.tgz       the command (npx <address> <key>)
//   public/developers/sales-xray-wordpress.zip  the WordPress plugin
//
//   node scripts/build-site-kit.mjs          writes them
//   node scripts/build-site-kit.mjs --check  exit 1 when they no longer match the source
//
// The same source always gives the same bytes: fixed times and names in order, nothing
// compressed (they are a few KB), no tool or package needed.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 as zlibCrc32 } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TIME = 1735689600; // 1 Jan 2025, for every entry

function crc32(data) {
  if (zlibCrc32) return zlibCrc32(data);
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

function files(folder, prefix) {
  return readdirSync(folder, { withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => item.name)
    .sort()
    .map((name) => ({
      name: `${prefix}/${name}`,
      data: readFileSync(join(folder, name)),
      run: name.endsWith(".mjs"),
    }));
}

function tar(entries) {
  const blocks = [];
  for (const { name, data, run } of entries) {
    const head = Buffer.alloc(512);
    const octal = (value, at, size) =>
      head.write(`${value.toString(8).padStart(size - 1, "0")}\0`, at, "ascii");
    head.write(name, 0, "ascii");
    octal(run ? 0o755 : 0o644, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(data.length, 124, 12);
    octal(TIME, 136, 12);
    head.write("        0", 148, "ascii");
    head.write("ustar\x0000", 257, "binary");
    const sum = head.reduce((total, byte) => total + byte, 0);
    head.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
    blocks.push(head, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

function gzip(data) {
  const parts = [Buffer.from([31, 139, 8, 0, 0, 0, 0, 0, 0, 255])];
  for (let at = 0; at < data.length; at += 65535) {
    const piece = data.subarray(at, at + 65535);
    const head = Buffer.alloc(5);
    head[0] = at + 65535 >= data.length ? 1 : 0;
    head.writeUInt16LE(piece.length, 1);
    head.writeUInt16LE(piece.length ^ 0xffff, 3);
    parts.push(head, piece);
  }
  const tail = Buffer.alloc(8);
  tail.writeUInt32LE(crc32(data), 0);
  tail.writeUInt32LE(data.length, 4);
  return Buffer.concat([...parts, tail]);
}

function zip(entries) {
  const DAY = ((2025 - 1980) << 9) | (1 << 5) | 1;
  const bodies = [];
  const list = [];
  let at = 0;
  for (const { name, data } of entries) {
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(DAY, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([
      Buffer.from("PK\x03\x04", "binary"),
      common,
      Buffer.from(name),
      data,
    ]);
    const end = Buffer.alloc(14);
    end.writeUInt32LE((0o100644 << 16) >>> 0, 6);
    end.writeUInt32LE(at, 10);
    list.push(
      Buffer.concat([
        Buffer.from("PK\x01\x02\x14\x03", "binary"),
        common,
        end,
        Buffer.from(name),
      ]),
    );
    bodies.push(local);
    at += local.length;
  }
  const directory = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "binary");
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...bodies, directory, end]);
}

export function build() {
  return {
    "public/developers/connect-website.tgz": gzip(
      tar(files(join(ROOT, "site-kit/npx"), "package")),
    ),
    "public/developers/sales-xray-wordpress.zip": zip(
      files(join(ROOT, "site-kit/wordpress/sales-xray"), "sales-xray"),
    ),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  for (const [path, data] of Object.entries(build())) {
    const full = join(ROOT, path);
    if (!check) {
      writeFileSync(full, data);
      console.log(`${path}: ${data.length} bytes`);
    } else if (!readFileSync(full).equals(data)) {
      console.error(`${path} is older than site-kit: run this without --check`);
      process.exitCode = 1;
    }
  }
}
