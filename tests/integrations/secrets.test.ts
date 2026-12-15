import { afterEach, describe, expect, test } from "bun:test";
import {
  EnvSecretProvider,
  getSecretProvider,
  hasSecret,
  isValidSecretRef,
  resolveSecret,
  setSecretProvider,
  type SecretProvider,
} from "../../src/lib/integrations/secrets";

afterEach(() => {
  setSecretProvider(null);
  delete process.env.ASTROLABE_TEST_SECRET_A;
});

describe("secret provider", () => {
  test("an unset secret resolves to null and matches nothing", () => {
    expect(resolveSecret("ASTROLABE_TEST_SECRET_A")).toBeNull();
    expect(hasSecret("ASTROLABE_TEST_SECRET_A")).toBe(false);
    // An empty value is not a secret either.
    process.env.ASTROLABE_TEST_SECRET_A = "";
    expect(resolveSecret("ASTROLABE_TEST_SECRET_A")).toBeNull();
  });

  test("a configured secret resolves, and presence is reported without the value", () => {
    process.env.ASTROLABE_TEST_SECRET_A = "s3cr3t-value";
    expect(hasSecret("ASTROLABE_TEST_SECRET_A")).toBe(true);
    expect(resolveSecret("ASTROLABE_TEST_SECRET_A")).toBe("s3cr3t-value");
    expect(getSecretProvider().name).toBe("env");
  });

  test("a reference that looks like a value is refused", () => {
    // Newlines, spaces and credential-bearing URLs are not references.
    expect(isValidSecretRef("vault/emirates/hris")).toBe(true);
    expect(isValidSecretRef("ASTROLABE_WEBHOOK_SECRET_HRIS_PRIMARY")).toBe(true);
    expect(isValidSecretRef("sk-live with a space")).toBe(false);
    expect(isValidSecretRef("injected\nvalue")).toBe(false);
    expect(isValidSecretRef("https://user:pass@host")).toBe(false);
    process.env["bad ref"] = "x";
    expect(resolveSecret("bad ref")).toBeNull();
  });

  test("the backend can be swapped without changing a call site", () => {
    const vault: SecretProvider = {
      name: "vault",
      resolve: (ref) => (ref === "vault/emirates/hris" ? "from-vault" : null),
      has: (ref) => ref === "vault/emirates/hris",
    };
    setSecretProvider(vault);
    expect(getSecretProvider().name).toBe("vault");
    expect(resolveSecret("vault/emirates/hris")).toBe("from-vault");
    expect(hasSecret("vault/emirates/hris")).toBe(true);
    // The env value is no longer visible: the provider is the only source.
    process.env.ASTROLABE_TEST_SECRET_A = "env-only";
    expect(resolveSecret("ASTROLABE_TEST_SECRET_A")).toBeNull();
  });

  test("the env provider is the default", () => {
    expect(getSecretProvider()).toBeInstanceOf(EnvSecretProvider);
  });
});
