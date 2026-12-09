import { readFileSync, writeFileSync } from "node:fs";

const root = "specs/miles-morales-animal-man-dove/evidence/dead-code";
const analysis = JSON.parse(readFileSync(`${root}/analysis-smoke.json`, "utf8"));
const candidates = analysis.candidates.filter(
  (candidate) => candidate.kind === "export" && candidate.classification === "unreferenced",
);
const names = [...new Set(candidates.map((candidate) => candidate.name))];
const escape = (value) => value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
const patterns = new Map(names.map((name) => [name, new RegExp(`(?:^|[^\\w$])${escape(name)}(?:[^\\w$]|$)`)]));
const hits = new Map(names.map((name) => [name, []]));
for (const raw of readFileSync(`${root}/rg-tier-a-exports.txt`, "utf8").split(/\r?\n/)) {
  let line = raw;
  if (line.startsWith(".\\") || line.startsWith("./")) line = line.slice(2);
  const match = /^(.+?):(\d+):(.*)$/.exec(line);
  if (match === null) continue;
  const path = match[1].replaceAll("\\", "/").replace(/^[\\/]+/, "");
  const text = match[3];
  for (const name of names) {
    if (patterns.get(name).test(text)) hits.get(name).push({ path, line: Number(match[2]), text });
  }
}
const results = [];
for (const candidate of candidates) {
  const own = hits.get(candidate.name) ?? [];
  const other = own.filter((hit) => hit.path !== candidate.path);
  results.push({
    name: candidate.name,
    path: candidate.path,
    ownHits: own.length,
    otherHits: other.length,
    samples: other.slice(0, 3),
  });
}
results.sort((left, right) => right.otherHits - left.otherHits || left.name.localeCompare(right.name));
writeFileSync(`${root}/tier-a-export-rg-review.json`, `${JSON.stringify(results, null, 2)}\n`);
process.stdout.write(
  `${JSON.stringify({
    total: results.length,
    withOtherHits: results.filter((result) => result.otherHits > 0).length,
    zeroOwn: results.filter((result) => result.ownHits === 0).length,
  })}\n`,
);
for (const result of results.filter((entry) => entry.otherHits > 0).slice(0, 8)) {
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
