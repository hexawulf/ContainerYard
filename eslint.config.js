import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tsParser from "@typescript-eslint/parser";
import tsPlugin from "@typescript-eslint/eslint-plugin";

// One door to the network: client/src/lib/transport.ts holds the only fetch,
// EventSource and WebSocket, and the only code that may link straight to an
// API address (window.open or an anchor href/src). A demo plugs in there;
// nothing else in client/src may reach the network.
const noNetworkOutsideTransport = {
  meta: {
    type: "problem",
    messages: {
      fetch: "fetch is forbidden outside client/src/lib/transport.ts — use apiFetch/apiFetchRaw from @/lib/transport",
      stream: "{{name}} is forbidden outside client/src/lib/transport.ts — use openEventStream from @/lib/transport",
      open: "window.open is forbidden outside client/src/lib/transport.ts — use openOrDownloadApiUrl from @/lib/transport",
      beacon: "{{name}} is forbidden outside client/src/lib/transport.ts — it reaches the network",
      apiLink: "an API address is not a page link — use openOrDownloadApiUrl from @/lib/transport",
    },
  },
  create(context) {
    const isIdent = (node, name) => node?.type === "Identifier" && node.name === name;
    // A member access whose property is the given name, however it is written:
    // window.fetch, window['fetch'], globalThis.fetch, navigator.sendBeacon, ...
    const propName = (prop) =>
      prop?.type === "Identifier" ? prop.name : prop?.type === "Literal" ? String(prop.value) : null;
    const isNetworkMember = (node, names) => {
      if (node.type !== "MemberExpression") return null;
      const name = propName(node.property);
      if (name && names.includes(name)) return name;
      return null;
    };
    return {
      CallExpression(node) {
        if (isIdent(node.callee, "fetch")) {
          context.report({ node, messageId: "fetch" });
          return;
        }
        const callee = node.callee;
        const member = isNetworkMember(callee, ["fetch", "open", "sendBeacon"]);
        if (member === "fetch") context.report({ node, messageId: "fetch" });
        else if (member === "open") context.report({ node, messageId: "open" });
        else if (member === "sendBeacon") context.report({ node, messageId: "beacon", data: { name: "sendBeacon" } });
      },
      VariableDeclarator(node) {
        // const f = fetch / const f = window.fetch — aliasing the globals must not bypass the rule
        const init = node.init;
        if (!init) return;
        if (
          isIdent(init, "fetch") ||
          isIdent(init, "EventSource") ||
          isIdent(init, "WebSocket") ||
          isIdent(init, "XMLHttpRequest")
        ) {
          context.report({ node, messageId: "stream", data: { name: init.name } });
          return;
        }
        const member = isNetworkMember(init, [
          "fetch",
          "open",
          "sendBeacon",
          "EventSource",
          "WebSocket",
          "XMLHttpRequest",
        ]);
        if (member)
          context.report({
            node,
            messageId: member === "fetch" || member === "open" || member === "sendBeacon" ? "fetch" : "stream",
            data: { name: member },
          });
      },
      NewExpression(node) {
        if (
          isIdent(node.callee, "EventSource") ||
          isIdent(node.callee, "WebSocket") ||
          isIdent(node.callee, "XMLHttpRequest")
        ) {
          context.report({ node, messageId: "stream", data: { name: node.callee.name } });
          return;
        }
        const member = isNetworkMember(node.callee, ["EventSource", "WebSocket", "XMLHttpRequest"]);
        if (member) context.report({ node, messageId: "stream", data: { name: member } });
      },
      Literal(node) {
        if (typeof node.value !== "string" || !node.value.startsWith("/api")) return;
        const attr = node.parent;
        if (
          attr?.type === "JSXAttribute" &&
          attr.value === node &&
          attr.name.type === "JSXIdentifier" &&
          ["href", "src", "action", "formAction"].includes(attr.name.name)
        ) {
          context.report({ node, messageId: "apiLink" });
        }
      },
      TemplateLiteral(node) {
        // href={`/api/${id}`} and friends
        const text = node.quasis.map((q) => q.value.cooked ?? "").join("${}");
        if (!text.startsWith("/api")) return;
        let p = node.parent;
        while (p && p.type === "TemplateLiteral") p = p.parent;
        if (
          p?.type === "JSXExpressionContainer" &&
          p.parent?.type === "JSXAttribute" &&
          p.parent.name.type === "JSXIdentifier" &&
          ["href", "src", "action", "formAction"].includes(p.parent.name.name)
        ) {
          context.report({ node, messageId: "apiLink" });
        }
      },
      JSXExpressionContainer(node) {
        // href={'/api/...'} — a string literal inside an expression container
        const expr = node.expression;
        if (expr.type === "Literal" && typeof expr.value === "string" && expr.value.startsWith("/api")) {
          const attr = node.parent;
          if (
            attr?.type === "JSXAttribute" &&
            attr.name.type === "JSXIdentifier" &&
            ["href", "src", "action", "formAction"].includes(attr.name.name)
          ) {
            context.report({ node: expr, messageId: "apiLink" });
          }
        }
      },
    };
  },
};

export default [
  js.configs.recommended,
  {
    files: ["**/*.{ts,tsx,js,jsx}"],
    plugins: {
      "react-hooks": reactHooks,
      "@typescript-eslint": tsPlugin,
      local: { rules: { "no-network": noNetworkOutsideTransport } },
    },
    languageOptions: {
      parser: tsParser,
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      // No explicit `any`: use real types, `unknown`
      // plus a narrowing helper (server/src/lib/httpError.ts errorInfo), or a
      // documented `as unknown as T` cast at an untyped boundary.
      "@typescript-eslint/no-explicit-any": "error",
      "no-unused-vars": "off",
      "no-undef": "off",
    },
  },
  {
    files: ["client/src/**/*.{ts,tsx,js,jsx}"],
    ignores: ["client/src/lib/transport.ts"],
    rules: {
      "local/no-network": "error",
    },
  },
  {
    ignores: ["dist/**", "node_modules/**", "*.config.js", "*.config.ts"],
  },
];
