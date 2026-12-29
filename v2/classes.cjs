// Resolve ordered legacy decorators once, before shipping the desktop/mobile bundle.
const ts = require("typescript");
const f = ts.factory;
module.exports = function classes(input) {
  const source = ts.createSourceFile(
    "legacy.js",
    input,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  if (source.parseDiagnostics.length) throw Error("Invalid legacy module");
  const groups = new Map(),
    captures = new Map(),
    skip = new Set();
  function ref(node) {
    if (!node || !ts.isPropertyAccessExpression(node)) return;
    const p = node.expression;
    if (
      !ts.isPropertyAccessExpression(p) ||
      p.name.text !== "prototype" ||
      !ts.isIdentifier(p.expression)
    )
      return;
    return [p.expression.text, node.name.text];
  }
  function add(owner, name, node) {
    const group = groups.get(owner);
    if (!group) throw Error("Unknown class " + owner);
    const slot = group.get(name) || [];
    slot.push({ node, uses: [] });
    group.set(name, slot);
  }
  for (const st of source.statements) {
    if (ts.isClassDeclaration(st)) {
      const owner = st.name.text;
      groups.set(owner, new Map());
      for (const m of st.members)
        if (ts.isMethodDeclaration(m) && ts.isIdentifier(m.name))
          add(owner, m.name.text, m);
    }
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) {
        const key = ref(d.initializer);
        if (!key) continue;
        const old = groups.get(key[0])?.get(key[1])?.at(-1);
        if (!old) throw Error("Missing captured method " + key);
        old.uses.push(d);
      }
    if (!ts.isExpressionStatement(st) || !ts.isBinaryExpression(st.expression))
      continue;
    const { left, right } = st.expression;
    const key = ref(left);
    if (!key) continue;
    const [owner, name] = key;
    if (ts.isFunctionExpression(right)) {
      add(
        owner,
        name,
        f.createMethodDeclaration(
          right.modifiers,
          right.asteriskToken,
          name,
          undefined,
          undefined,
          right.parameters,
          undefined,
          right.body,
        ),
      );
    } else if (name.startsWith("bundled")) {
      add(
        owner,
        name,
        f.createGetAccessorDeclaration(
          undefined,
          name,
          [],
          undefined,
          f.createBlock([f.createReturnStatement(right)]),
        ),
      );
    } else throw Error("Unsupported class property " + name);
    skip.add(st);
  }
  let dropped = 0;
  const output = [];
  for (const st of source.statements) {
    if (skip.has(st)) continue;
    if (ts.isClassDeclaration(st)) {
      const members = st.members.filter(
        (m) => !ts.isMethodDeclaration(m) || !ts.isIdentifier(m.name),
      );
      for (const [name, slots] of groups.get(st.name.text)) {
        for (const [index, { node, uses }] of slots.entries()) {
          if (index === slots.length - 1) {
            members.push(node);
            continue;
          }
          if (!uses.length) {
            dropped++;
            continue;
          }
          const alias = f.createIdentifier("__" + uses[0].name.text);
          members.push(
            f.updateMethodDeclaration(
              node,
              node.modifiers,
              node.asteriskToken,
              alias,
              node.questionToken,
              node.typeParameters,
              node.parameters,
              node.type,
              node.body,
            ),
          );
          for (const d of uses) captures.set(d, alias);
        }
      }
      output.push(
        f.updateClassDeclaration(
          st,
          st.modifiers,
          st.name,
          st.typeParameters,
          st.heritageClauses,
          members,
        ),
      );
    } else if (ts.isVariableStatement(st)) {
      const ds = st.declarationList;
      output.push(
        f.updateVariableStatement(
          st,
          st.modifiers,
          f.updateVariableDeclarationList(
            ds,
            ds.declarations.map((d) =>
              captures.has(d)
                ? f.updateVariableDeclaration(
                    d,
                    d.name,
                    undefined,
                    undefined,
                    f.createPropertyAccessExpression(
                      d.initializer.expression,
                      captures.get(d),
                    ),
                  )
                : d,
            ),
          ),
        ),
      );
    } else output.push(st);
  }
  console.log(
    "Class members integrated:",
    skip.size,
    "unused versions removed:",
    dropped,
  );
  return ts
    .createPrinter({ removeComments: true })
    .printFile(f.updateSourceFile(source, output));
};
