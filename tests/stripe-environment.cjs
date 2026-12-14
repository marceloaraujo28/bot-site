// Pure local checks for Stripe mode isolation. This test never imports the SDK
// or opens a database/network connection.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  module._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
};

const {
  configuredStripeEnvironment,
  stripeEnvironmentSqlLiteral,
  stripeModeMatches,
  stripeSecretKey,
} = require('../src/lib/stripe-environment.ts');

assert.equal(configuredStripeEnvironment(undefined), 'sandbox');
assert.equal(stripeSecretKey('sk_test_local', 'sandbox'), 'sk_test_local');
assert.equal(stripeSecretKey('rk_test_local', 'sandbox'), 'rk_test_local');
assert.throws(() => stripeSecretKey('sk_live_local', 'sandbox'), /stripe_key_environment_mismatch/);
assert.throws(() => stripeSecretKey('rk_live_local', 'sandbox'), /stripe_key_environment_mismatch/);
assert.equal(stripeSecretKey('sk_live_local', 'production'), 'sk_live_local');
assert.equal(stripeSecretKey('rk_live_local', 'production'), 'rk_live_local');
assert.throws(() => stripeSecretKey('sk_test_local', 'production'), /stripe_key_environment_mismatch/);
assert.throws(() => stripeSecretKey('rk_test_local', 'production'), /stripe_key_environment_mismatch/);
assert.throws(() => stripeSecretKey('pk_live_public', 'production'), /stripe_key_environment_mismatch/);
assert.throws(() => stripeSecretKey(undefined, 'production'), /stripe_key_environment_mismatch/);
assert.equal(stripeModeMatches(false, 'sandbox'), true);
assert.equal(stripeModeMatches(true, 'sandbox'), false);
assert.equal(stripeModeMatches(true, 'production'), true);
assert.equal(stripeEnvironmentSqlLiteral('production'), "'production'");
assert.throws(() => stripeEnvironmentSqlLiteral("production' OR true--"), /stripe_environment_configuration_unavailable/);
assert.throws(() => configuredStripeEnvironment('staging'), /stripe_environment_configuration_unavailable/);

console.log('Stripe environment isolation checks passed.');
