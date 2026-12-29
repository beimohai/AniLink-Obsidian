const ts = require("typescript"),
  fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const files = ["src", "v2", "scripts"].flatMap((dir) =>
  fs
    .readdirSync(dir, { recursive: true })
    .filter((f) => /\.(?:js|cjs|ts)$/.test(f))
    .map((f) => path.resolve(dir, f)),
);
const edges = new Map(),
  bodies = new Map(),
  cycles = [],
  seen = new Set(),
  chain = [];
const label = (f) => path.relative(process.cwd(), f);
let prototypes = 0;
for (const file of files) {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const deps = new Set();
  edges.set(file, deps);
  function visit(n) {
    const spec =
      ts.isImportDeclaration(n) || ts.isExportDeclaration(n)
        ? n.moduleSpecifier
        : ts.isCallExpression(n) && n.expression.getText(source) === "require"
          ? n.arguments[0]
          : null;
    if (spec && ts.isStringLiteral(spec) && spec.text.startsWith(".")) {
      const resolved = path.resolve(path.dirname(file), spec.text);
      const dep = ["", ".ts", ".js", ".cjs", "/index.ts"]
        .map((x) => path.normalize(resolved + x))
        .find((f) => files.includes(f));
      if (dep) deps.add(dep);
    }
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      n.left.getText(source).includes(".prototype.")
    )
      prototypes++;
    if (ts.isFunctionLike(n) && n.body && n.body.end - n.body.pos > 240) {
      const key = crypto
        .createHash("sha256")
        .update(n.body.getText(source))
        .digest("hex");
      const rows = bodies.get(key) || [];
      rows.push(
        label(file) +
          ":" +
          (source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1),
      );
      bodies.set(key, rows);
    }
    ts.forEachChild(n, visit);
  }
  visit(source);
}
function walk(f) {
  if (chain.includes(f)) {
    cycles.push([...chain.slice(chain.indexOf(f)), f].map(label));
    return;
  }
  if (seen.has(f)) return;
  seen.add(f);
  chain.push(f);
  for (const next of edges.get(f)) walk(next);
  chain.pop();
}
files.forEach(walk);
const duplicates = [...bodies.values()].filter((x) => x.length > 1);
fs.mkdirSync("test-results", { recursive: true });
fs.writeFileSync(
  "test-results/audit.json",
  JSON.stringify({ prototypes, cycles, duplicates }, null, 2),
);
console.log({
  files: files.length,
  prototypes,
  cycles: cycles.length,
  duplicateGroups: duplicates.length,
});
