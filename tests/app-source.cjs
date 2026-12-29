"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const esbuild = require("esbuild");

const coreFiles = [
  "ui.ts",
  "dashboard.ts",
  "plugin.ts",
  "connections.ts",
  "external-clients.ts",
  "helpers.ts",
  "mobile.ts",
];
const printer = ts.createPrinter();
const classMethods = new Map();
const topFunctions = new Map();

for (const name of coreFiles) {
  const tsRaw = fs.readFileSync(
    path.join(__dirname, "../src/core", name),
    "utf8",
  );
  const raw = esbuild.transformSync(tsRaw, {
    loader: "ts",
    target: "es2022",
  }).code;
  const sourceFile = ts.createSourceFile(
    name,
    raw,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  for (const st of sourceFile.statements) {
    if (ts.isClassDeclaration(st) && st.name) {
      const map = classMethods.get(st.name.text) || new Map();
      for (const m of st.members) {
        if (ts.isMethodDeclaration(m) && ts.isIdentifier(m.name)) {
          const isAsync = m.modifiers?.some(
            (mod) => mod.kind === ts.SyntaxKind.AsyncKeyword,
          );
          const params = m.parameters
            .map((p) => printer.printNode(ts.EmitHint.Unspecified, p, sourceFile))
            .join(", ");
          const body = printer.printNode(
            ts.EmitHint.Unspecified,
            m.body,
            sourceFile,
          );
          map.set(
            m.name.text,
            `${isAsync ? "async " : ""}function (${params}) ${body}`,
          );
        }
      }
      classMethods.set(st.name.text, map);
    } else if (ts.isFunctionDeclaration(st) && st.name) {
      topFunctions.set(
        st.name.text,
        printer.printNode(ts.EmitHint.Unspecified, st, sourceFile),
      );
    }
  }
}

function methodSource(className, name) {
  const code = classMethods.get(className)?.get(name);
  if (!code) throw Error(`Missing method ${className}.${name}`);
  return code;
}

function fnSource(name) {
  const code = topFunctions.get(name);
  if (!code) throw Error(`Missing function ${name}`);
  return code;
}

function attach(className, names, context, extraFns = []) {
  const lines = [
    ...extraFns.map(fnSource),
    ...names.map(
      (name) => `${className}.prototype.${name} = ${methodSource(className, name)};`,
    ),
  ];
  return vm.runInNewContext(lines.join("\n"), context);
}

function loadFns(names, context = {}) {
  const lines = [
    ...names.map(fnSource),
    `({ ${names.join(", ")} })`,
  ];
  return vm.runInNewContext(lines.join("\n"), context);
}

module.exports = { attach, loadFns, methodSource, fnSource };
