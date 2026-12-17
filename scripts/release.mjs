import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { SUPPORTED_TARGETS } from '../apps/kimi-code/scripts/native/native-deps.mjs';

const command = process.argv[2];
const repo = process.env.GITHUB_REPOSITORY;
const sha = process.env.RELEASE_SHA || process.env.GITHUB_SHA;
const branch = process.env.GITHUB_REF_NAME;
if (process.env.GITHUB_REF !== `refs/heads/${branch}` || !branch?.startsWith('release/')) {
  throw new Error('Select a release/* branch');
}
if (!/^[a-f0-9]{40}$/.test(sha ?? '')) {
  throw new Error('Release SHA must be a full commit SHA');
}
const plan = JSON.parse(readFileSync('.changeset/release-plan.json', 'utf8'));
if (plan.branch !== branch || !Array.isArray(plan.packages) || plan.packages.length === 0) {
  throw new Error('Merge the version PR for this release branch first');
}
const pending = readdirSync('.changeset').filter((name) => name.endsWith('.md') && name !== 'README.md');
if (pending.length > 0) throw new Error(`Unconsumed changesets: ${pending.join(', ')}`);
for (const pkg of plan.packages) {
  const current = JSON.parse(readFileSync(`${pkg.path}/package.json`, 'utf8'));
  if (current.name !== pkg.name || current.version !== pkg.version || (current.private === true) !== pkg.private) {
    throw new Error(`Release plan no longer matches ${pkg.path}`);
  }
}
const cli = plan.packages.find((entry) => entry.name === '@moonshot-ai/kimi-code');
if (command === 'check-cli-retry') {
  const tag = process.env.RELEASE_TAG;
  if (!cli || tag !== `${cli.name}@${cli.version}`) throw new Error('CLI tag does not match the release plan');
  if (!verifyTag(tag)) throw new Error(`Missing tag for ${tag}`);
  const release = JSON.parse(execFileSync('gh', ['release', 'view', tag, '--repo', repo, '--json', 'assets'], { encoding: 'utf8' }));
  const uploaded = new Set(release.assets.filter(asset => asset.state === 'uploaded' && asset.size > 0).map(asset => asset.name));
  const files = readdirSync('dist-native-release').filter(name => name.startsWith('kimi-code-'));
  if (files.length === 0) throw new Error('No native release files to upload');
  const complete = uploaded.has('manifest.json') && files.every(name => uploaded.has(name));
  appendFileSync(process.env.GITHUB_OUTPUT, `complete=${complete}\n`);
  process.exit(0);
}
if (command === 'plan-cli') {
  let tag = '';
  if (cli) {
    const name = `${cli.name}@${cli.version}`;
    const ref = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${name}^{commit}`], { encoding: 'utf8' });
    if (ref.status === 1 || (ref.status === 0 && ref.stdout.trim() === sha)) tag = name;
    else if (ref.status !== 0) throw new Error(`Could not resolve ${name}`);
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\ntargets=${JSON.stringify(SUPPORTED_TARGETS)}\n`);
  process.exit(0);
}
if (command === 'prepare-cli') {
  const tag = process.env.RELEASE_TAG;
  if (!cli || tag !== `${cli.name}@${cli.version}`) throw new Error('CLI tag does not match the release plan');
  if (!verifyTag(tag)) api('git/refs', ['-f', `ref=refs/tags/${tag}`, '-f', `sha=${sha}`]);
  if (!findRelease(tag)) {
    const changelog = readFileSync(`${cli.path}/CHANGELOG.md`, 'utf8');
    const heading = `## ${cli.version}`;
    const notes = changelog.split(/(?=^## )/m).find((section) => section.split(/\r?\n/, 1)[0] === heading);
    if (!notes) throw new Error(`Missing changelog entry for ${tag}`);
    execFileSync('gh', ['release', 'create', tag, '--repo', repo, '--verify-tag', '--draft', '--title', `Kimi Code CLI ${cli.version}`, '--notes-file', '-', ...(cli.version.includes('-') ? ['--prerelease'] : [])], { input: `${notes.trimEnd()}\n`, stdio: ['pipe', 'inherit', 'inherit'] });
  }
  process.exit(0);
}
const packages = plan.packages.filter((pkg) => pkg.name === 'kimi-code-app');
if (packages.length > 1) throw new Error('Release plan lists kimi-code-app more than once');
if (packages.length === 0) {
  if (command === 'prepare') appendFileSync(process.env.GITHUB_OUTPUT, 'build=false\n');
  process.exit(0);
}

function api(endpoint, args = []) {
  return JSON.parse(execFileSync('gh', ['api', `repos/${repo}/${endpoint}`, ...args], { encoding: 'utf8' }));
}

function optionalApi(endpoint) {
  const result = spawnSync('gh', ['api', `repos/${repo}/${endpoint}`], { encoding: 'utf8' });
  if (result.status === 0) return JSON.parse(result.stdout);
  if (result.stderr.includes('(HTTP 404)')) return undefined;
  throw new Error(result.stderr.length > 0 ? result.stderr : 'GitHub API request failed');
}

function findRelease(tag) {
  const [owner, name] = repo.split('/');
  const query = 'query($owner:String!,$name:String!,$tag:String!){repository(owner:$owner,name:$name){release(tagName:$tag){isDraft}}}';
  const result = JSON.parse(execFileSync('gh', [
    'api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `tag=${tag}`,
  ], { encoding: 'utf8' }));
  if (!result.data?.repository) throw new Error('Cannot read repository releases');
  return result.data.repository.release;
}

function tagFor(pkg) {
  return `kimi-code-desktop@${pkg.version}`;
}

function verifyTag(tag) {
  let object = optionalApi(`git/ref/tags/${encodeURIComponent(tag)}`)?.object;
  if (!object) return false;
  while (object.type === 'tag') object = api(`git/tags/${object.sha}`).object;
  if (object.type !== 'commit' || object.sha !== sha) throw new Error(`Tag ${tag} belongs to another commit`);
  return true;
}

if (command === 'check') {
  for (const pkg of packages) verifyTag(tagFor(pkg));
} else if (command === 'prepare') {
  for (const pkg of packages) {
    const tag = tagFor(pkg);
    if (!verifyTag(tag)) api('git/refs', ['-f', `ref=refs/tags/${tag}`, '-f', `sha=${sha}`]);
    let release = findRelease(tag);
    if (!release) {
      const changelog = readFileSync(`${pkg.path}/CHANGELOG.md`, 'utf8');
      const heading = `## ${pkg.version}`;
      const sections = changelog.split(/(?=^## )/m);
      const notes = sections.find((section) => section.split(/\r?\n/, 1)[0] === heading);
      if (!notes) throw new Error(`Missing changelog entry for ${tag}`);
      const sources = `[Windows Bash sources](https://github.com/${repo}/releases/download/${tag}/Windows-Bash-Sources.tar)`;
      execFileSync('gh', ['release', 'create', tag, '--repo', repo, '--verify-tag', '--draft', '--title', `Kimi Code Desktop ${pkg.version}`, '--notes-file', '-', ...(pkg.version.includes('-') ? ['--prerelease'] : [])], { input: `${notes.trimEnd()}\n\n${sources}\n`, stdio: ['pipe', 'inherit', 'inherit'] });
      release = findRelease(tag);
      if (!release) throw new Error(`Release ${tag} was not created`);
    }
    if (pkg.name === 'kimi-code-app') {
      appendFileSync(process.env.GITHUB_OUTPUT, `build=${release.isDraft}\ntag=${tag}\n`);
    }
  }
} else if (command === 'finish') {
  for (const pkg of packages) {
    if (!verifyTag(tagFor(pkg))) throw new Error(`Missing tag for ${pkg.name}`);
    const release = findRelease(tagFor(pkg));
    if (!release) throw new Error(`Missing release for ${pkg.name}`);
    if (release.isDraft) execFileSync('gh', ['release', 'edit', tagFor(pkg), '--repo', repo, '--draft=false'], { stdio: 'inherit' });
  }
} else {
  throw new Error(`Unknown release command: ${command}`);
}
