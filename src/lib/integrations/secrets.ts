/**
 * ASTROLABE — Secret provider (integration directive §8).
 *
 * Connectors never read credentials from the environment themselves. They name
 * a secret reference (a connector's `auth.secretEnv`, a webhook's signing key)
 * and this module resolves it.
 *
 * What exists today is one provider, backed by the process environment, which
 * is exactly the behaviour every call site had before this seam existed. What
 * the seam buys is the swap: a real deployment points the same reference
 * (`vault/emirates/hris`) at a vault or cloud secret manager by implementing
 * `SecretProvider` and calling `setSecretProvider`. Nothing in the connector,
 * webhook or SCIM code changes, and no secret VALUE can reach the client
 * because the only thing that ever crosses to it is the reference name.
 *
 * Fail-closed rules, same as the privileged-console keys:
 *  - an unset secret resolves to null and matches nothing (not "");
 *  - a reference that is not configured is reported absent, never defaulted;
 *  - presence is a boolean (`has`), never the value itself.
 */

export interface SecretProvider {
  /** Human-readable backend name, e.g. "env" or "vault". */
  readonly name: string;
  /** The secret for this reference, or null when it is not configured. */
  resolve(ref: string): string | null;
  /** Whether the reference is configured. Never returns the value. */
  has(ref: string): boolean;
}

/**
 * Reference shape: a dotted path or an env-var style name. Rejecting anything
 * else keeps a reference from being used as a smuggling channel (a URL with
 * credentials, a newline, a value pasted where a name belongs).
 */
const REF_PATTERN = /^[A-Za-z0-9_./:-]{1,160}$/;

export function isValidSecretRef(ref: string): boolean {
  return REF_PATTERN.test(ref);
}

/** The environment-backed provider: the only one shipped. */
export class EnvSecretProvider implements SecretProvider {
  readonly name = "env";

  resolve(ref: string): string | null {
    if (!isValidSecretRef(ref)) return null;
    const value = process.env[ref];
    return value === undefined || value === "" ? null : value;
  }

  has(ref: string): boolean {
    return this.resolve(ref) !== null;
  }
}

let provider: SecretProvider = new EnvSecretProvider();

export function getSecretProvider(): SecretProvider {
  return provider;
}

/**
 * Swap the backend (a vault implementation in a deployment, a fake in a test).
 * Pass null to return to the environment provider.
 */
export function setSecretProvider(next: SecretProvider | null): void {
  provider = next ?? new EnvSecretProvider();
}

/** Resolve a secret by reference. Null when absent or malformed. */
export function resolveSecret(ref: string | null | undefined): string | null {
  if (!ref) return null;
  return provider.resolve(ref);
}

/** Whether a reference is configured, without ever touching its value. */
export function hasSecret(ref: string | null | undefined): boolean {
  if (!ref) return false;
  return provider.has(ref);
}
