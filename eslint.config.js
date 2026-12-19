import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';

// One door to the network: client/src/lib/transport.ts holds the only fetch,
// EventSource and WebSocket, and the only code that may link straight to an
// API address (window.open or an anchor href/src). A demo plugs in there;
// nothing else in client/src may reach the network.
const noNetworkOutsideTransport = {
  meta: {
    type: 'problem',
    messages: {
      fetch: 'fetch is forbidden outside client/src/lib/transport.ts — use apiFetch/apiFetchRaw from @/lib/transport',
      stream: '{{name}} is forbidden outside client/src/lib/transport.ts — use openEventStream from @/lib/transport',
      open: 'window.open is forbidden outside client/src/lib/transport.ts — use openOrDownloadApiUrl from @/lib/transport',
      apiLink: 'an API address is not a page link — use openOrDownloadApiUrl from @/lib/transport',
    },
  },
  create(context) {
    const isIdent = (node, name) => node?.type === 'Identifier' && node.name === name;
    return {
      CallExpression(node) {
        if (isIdent(node.callee, 'fetch')) {
          context.report({ node, messageId: 'fetch' });
          return;
        }
        const callee = node.callee;
        if (
          callee.type === 'MemberExpression' &&
          isIdent(callee.object, 'window') &&
          callee.property.type === 'Identifier' &&
          callee.property.name === 'open'
        ) {
          context.report({ node, messageId: 'open' });
        }
      },
      NewExpression(node) {
        if (isIdent(node.callee, 'EventSource') || isIdent(node.callee, 'WebSocket')) {
          context.report({ node, messageId: 'stream', data: { name: node.callee.name } });
        }
      },
      Literal(node) {
        if (typeof node.value !== 'string' || !node.value.startsWith('/api')) return;
        const attr = node.parent;
        if (
          attr?.type === 'JSXAttribute' &&
          attr.value === node &&
          attr.name.type === 'JSXIdentifier' &&
          ['href', 'src', 'action', 'formAction'].includes(attr.name.name)
        ) {
          context.report({ node, messageId: 'apiLink' });
        }
      },
    };
  },
};

export default [
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx,js,jsx}'],
    plugins: {
      'react-hooks': reactHooks,
      '@typescript-eslint': tsPlugin,
      local: { rules: { 'no-network': noNetworkOutsideTransport } },
    },
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // No explicit `any`: use real types, `unknown`
      // plus a narrowing helper (server/src/lib/httpError.ts errorInfo), or a
      // documented `as unknown as T` cast at an untyped boundary.
      '@typescript-eslint/no-explicit-any': 'error',
      'no-unused-vars': 'off',
      'no-undef': 'off',
    },
  },
  {
    files: ['client/src/**/*.{ts,tsx}'],
    ignores: ['client/src/lib/transport.ts'],
    rules: {
      'local/no-network': 'error',
    },
  },
  {
    ignores: ['dist/**', 'node_modules/**', '*.config.js', '*.config.ts'],
  },
];
