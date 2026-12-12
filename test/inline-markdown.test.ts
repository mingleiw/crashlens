import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ts from "typescript";
import { inlineCode } from "../src/issue.js";
import { APP_JS } from "../src/web/page.js";

type DomNode = {
  tag: string;
  className: string;
  textContent: string;
  text?: string;
  children: DomNode[];
  appendChild(child: DomNode): DomNode;
};

function documentStub() {
  function createElement(tag: string): DomNode {
    const node: DomNode = {
      tag,
      className: "",
      textContent: "",
      children: [],
      appendChild(child) {
        this.children.push(child);
        return child;
      },
    };
    return node;
  }
  return {
    createElement,
    createTextNode(text: string): DomNode {
      const node = createElement("#text");
      node.text = text;
      return node;
    },
  };
}

function functionSource(name: string): string {
  const sf = ts.createSourceFile("app.js", APP_JS, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let source: string | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) source = node.getText(sf);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  assert.ok(source, `src/web/page.ts APP_JS is missing function ${name}`);
  return source;
}

function renderInline(text: string): DomNode {
  const document = documentStub();
  const run = new Function(
    "document",
    `${functionSource("el")}\n${functionSource("inline")}\nreturn inline;`,
  )(document) as (parent: DomNode, text: string) => DomNode;
  return run(document.createElement("div"), text);
}

function flat(node: DomNode): string {
  if (node.tag === "#text") return node.text ?? "";
  if (node.tag === "code") return `CODE{${node.textContent}}`;
  if (node.tag === "b") return `BOLD{${node.textContent}}`;
  return node.children.map(flat).join("");
}

describe("web inline Markdown", () => {
  it("renders inlineCode spans, including backtick runs inside the text, as code", () => {
    const cases: readonly (readonly [string, string])[] = [
      [inlineCode("plain"), "CODE{plain}"],
      [inlineCode("a `b` c"), "CODE{a `b` c}"],
      [inlineCode("a ``b`` c"), "CODE{a ``b`` c}"],
      [inlineCode("a ```b``` c"), "CODE{a ```b``` c}"],
      [inlineCode("a\nb``c"), "CODE{a\nb``c}"],
      [inlineCode("**not bold**"), "CODE{**not bold**}"],
      [`see ${inlineCode("a ``b`` c")} **now**`, "see CODE{a ``b`` c} BOLD{now}"],
      ["use `code` here", "use CODE{code} here"],
      ["before **bold** after", "before BOLD{bold} after"],
      ["a lone ` stays", "a lone ` stays"],
      ["**a*b**", "**a*b**"],
    ];
    assert.deepEqual(
      cases.map(([input]) => flat(renderInline(input))),
      cases.map(([, expected]) => expected),
      "src/web/page.ts inline() must render every span inlineCode() produces as one code node, and leave **bold** working outside those spans.",
    );
  });
});
