export type StripeEnvironment = "sandbox" | "production";

/** Stripe test and live mode use separate credentials and object stores. */
export function configuredStripeEnvironment(value = process.env.STRIPE_ENVIRONMENT): StripeEnvironment {
  const environment = value ?? "sandbox";
  if (environment !== "sandbox" && environment !== "production") {
    throw new Error("stripe_environment_configuration_unavailable");
  }
  return environment;
}

export function stripeModeMatches(livemode: boolean, environment = configuredStripeEnvironment()) {
  return livemode === (environment === "production");
}

// The value is validated against the closed union above before interpolation.
export function stripeEnvironmentSqlLiteral(environment = configuredStripeEnvironment()) {
  return `'${configuredStripeEnvironment(environment)}'`;
}

export function stripeSecretKey(value: string | undefined, environment = configuredStripeEnvironment()) {
  const expectedPrefix = environment === "production" ? "sk_live_" : "sk_test_";
  if (!value?.startsWith(expectedPrefix)) throw new Error("stripe_key_environment_mismatch");
  return value;
}
