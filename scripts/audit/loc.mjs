#!/usr/bin/env bun
import { buildInventory } from "./lib/loc.mjs";
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const jsonIndex = args.indexOf("--json");
const rootIndex = args.indexOf("--root");
const rootDir = rootIndex === -1 ? process.cwd() : args[rootIndex + 1];
const inventory = buildInventory(rootDir);
const serialized = `${JSON.stringify(inventory, null, 2)}\n`;
if (jsonIndex !== -1) {
  writeFileSync(args[jsonIndex + 1], serialized);
} else {
  process.stdout.write(serialized);
}
