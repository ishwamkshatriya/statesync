export default [
  { ignores: ['node_modules/**', 'test/shots/**', 'public/vendor/**'] },
  {
    files: ['server/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        require: 'readonly', module: 'readonly', __dirname: 'readonly',
        Buffer: 'readonly', process: 'readonly', console: 'readonly',
        setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly',
        clearInterval: 'readonly', URL: 'readonly', fetch: 'readonly', URLSearchParams: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true, caughtErrorsIgnorePattern: '^_' }],
      'no-undef': 'error', 'no-constant-condition': 'error',
      'no-dupe-keys': 'error', 'no-unreachable': 'error',
    },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        window: 'readonly', document: 'readonly', navigator: 'readonly',
        localStorage: 'readonly', indexedDB: 'readonly', fetch: 'readonly',
        FormData: 'readonly', crypto: 'readonly', location: 'readonly',
        alert: 'readonly', confirm: 'readonly', prompt: 'readonly', setTimeout: 'readonly',
        clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
        console: 'readonly', EventSource: 'readonly', caches: 'readonly',
        self: 'readonly', URL: 'readonly', TextEncoder: 'readonly',
        TextDecoder: 'readonly', Image: 'readonly', HTMLElement: 'readonly',
        Blob: 'readonly', performance: 'readonly', requestAnimationFrame: 'readonly',
        matchMedia: 'readonly', CustomEvent: 'readonly', history: 'readonly',
        btoa: 'readonly', atob: 'readonly', google: 'readonly', AppleID: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true, caughtErrorsIgnorePattern: '^_' }],
      'no-undef': 'error', 'no-constant-condition': 'error',
      'no-dupe-keys': 'error', 'no-unreachable': 'error',
    },
  },
  {
    files: ['test/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        process: 'readonly', console: 'readonly', Buffer: 'readonly',
        setTimeout: 'readonly', clearTimeout: 'readonly', fetch: 'readonly',
        window: 'readonly', document: 'readonly', navigator: 'readonly', crypto: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true, caughtErrorsIgnorePattern: '^_' }],
      'no-undef': 'error', 'no-constant-condition': 'error',
      'no-dupe-keys': 'error', 'no-unreachable': 'error',
    },
  },
];
