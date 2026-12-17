import globals from 'globals';

const node = ['scripts/**', 'tests/**', 'research/**', '.github/**', 'weekly-*-contract.mjs', 'patreon-*-contract.mjs', 'lab-patreon-contract.mjs', 'daily-grade-gates.mjs'];
const server = ['worker/**', 'edge/**'];
export default [
  {ignores: ['mobile/**', 'data/**', 'artifacts/**', 'generated/**', 'coverage/**', 'dist/**', 'raw-data/**']},
  {
    files: ['**/*.{js,mjs,cjs}'],
    rules: {
      'no-undef': 'error',
      // Destructuring omissions strip fields from public projections and test fixtures.
      'no-unused-vars': ['error', {args:'none',caughtErrors:'none',ignoreRestSiblings:true}],
      'no-unreachable': 'error',
      'no-async-promise-executor': 'error',
      'no-new-native-nonconstructor': 'error',
      'no-unexpected-multiline': 'error',
      'no-unsafe-optional-chaining': 'error',
      'no-unsafe-negation': 'error',
      'no-unreachable-loop': 'error',
      'no-self-compare': 'error',
      'no-dupe-keys': 'error',
      'no-dupe-args': 'error',
      'no-duplicate-case': 'error',
      'no-self-assign': 'error',
      'no-const-assign': 'error',
      'no-import-assign': 'error',
      'valid-typeof': 'error',
    },
  },
  {files:['**/*.{js,mjs}'], ignores:[...node,...server],languageOptions:{globals:globals.browser}},
  {files:node,languageOptions:{globals:globals.nodeBuiltin}},
  // These Node harnesses also pass functions to browser page.evaluate().
  {files:['tests/*-e2e.mjs','tests/e2e.mjs','tests/*-browser*.mjs','tests/first-party-auth.test.mjs',
    'scripts/*render*.mjs','scripts/*preview*.mjs','scripts/*weekly*.mjs','scripts/sponsor-preview/*.mjs',
    'scripts/publish-featured-patreon.mjs','scripts/site-browser-check.mjs','scripts/patreon-weekly-pick-feed.mjs'],
    languageOptions:{globals:globals.browser}},
  {files:['tests/daily-reminder-settings-dom.mjs'],languageOptions:{globals:{...globals.browser,reminderFixture:'readonly'}}},
  {files:server,languageOptions:{globals:{...globals.worker,...globals.nodeBuiltin}}},
  {files:['**/*.cjs'],languageOptions:{globals:globals.node}},
];
