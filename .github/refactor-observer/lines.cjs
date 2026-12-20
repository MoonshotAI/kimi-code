// Only the pilot uses markers. The measured coverage comes from unmodified sources.
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const root = process.cwd();
const [,, mode, arg] = process.argv;
const read = file => fs.readFileSync(file, 'utf8');
const emit = value => console.log(JSON.stringify(value));
const hash = text => createHash('sha256').update(text).digest('hex');

async function main() {
  if (mode === 'reduce') {
    const { reduceRaw, emptyLines, toRanges } = await import(pathToFileURL(root+'/scripts/e2e-code-coverage.mjs'));
    const data = emptyLines();
    reduceRaw({ rawDir:arg, data, root, readSource: file => fs.existsSync(file) ? read(file) : undefined });
    if (!data.processes || data.unreadable || !data.files.size) throw Error('Incomplete product coverage');
    emit({processes:data.processes, files:Object.fromEntries([...data.files].map(([p,f]) =>
      [p,[toRanges(f.lines), toRanges(f.executed)]]))});
    return;
  }
  const ts = createRequire(root+'/package.json')('typescript-legacy');
  const kinds = new Set(['ExpressionStatement','ReturnStatement','IfStatement','ThrowStatement',
    'ForStatement','ForOfStatement','ForInStatement','WhileStatement','SwitchStatement',
    'DoStatement','TryStatement'].map(k=>ts.SyntaxKind[k]));
  const candidates = [];
  const points = {};
  for (const [path, lines] of Object.entries(JSON.parse(read(0)))) {
    const text = read(path);
    const file = ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true);
    if (file.parseDiagnostics.length) throw Error('Parse failed: '+path);
    const wanted = new Set(lines);
    function visit(node) {
      if (node.flags & ts.NodeFlags.Ambient) return;
      if (kinds.has(node.kind) || (ts.isVariableStatement(node) && node.declarationList.declarations.some(n=>n.initializer))) {
        const pos = node.getStart(file);
        const line = file.getLineAndCharacterOfPosition(pos).line+1;
        if (wanted.delete(line)) {
          (points[path] ??= []).push(line);
          if (ts.isBlock(node.parent) && !text.slice(text.lastIndexOf('\n',pos-1)+1,pos).trim()) {
            candidates.push({path,line,pos,key:hash(path+'#'+line)});
          }
        }
      }
      ts.forEachChild(node,visit);
    }
    visit(file);
  }
  if (mode === 'inventory') return emit(points);
  const selected = candidates.sort((a,b)=>a.key.localeCompare(b.key)).slice(0,48);
  const files = new Map();
  selected.forEach(({path,pos},i)=>{
    if (!files.has(path)) files.set(path,[]);
    files.get(path).push({pos,i});
  });
  for (const [path,rows] of files) {
    let text = read(path);
    for (const {pos,i} of rows.sort((a,b)=>b.pos-a.pos)) {
      const marker = "globalThis.process.getBuiltinModule('fs').appendFileSync("+JSON.stringify(arg)+",'"+i+",'); ";
      text = text.slice(0,pos)+marker+text.slice(pos);
    }
    fs.writeFileSync(path,text);
  }
  emit(selected.map(({path,line})=>[path,line]));
}
main().catch(error=>{console.error(error); process.exitCode=1;});
