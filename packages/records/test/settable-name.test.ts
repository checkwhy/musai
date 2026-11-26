import { describe, expect, test } from "vitest";
import { recipeProblems, unsettableName } from "../src/index.js";

describe("the names a received recipe may set", () => {
  test.each(["CI", "RUST_BACKTRACE", "EXAMPLE_NAME", "A", "TOKEN", "REGION"])("admits %s", (name) => {
    expect(unsettableName(name)).toBeNull();
  });

  test.each<readonly [string, string]>([
    ["npm_config_script_shell", "is no portable name"],
    ["BASH_FUNC_node%%", "is no portable name"],
    ["HOME", "is set by the kernel"],
    ["PATH", "is set by the kernel"],
    ["TZ", "is set by the kernel"],
    ["NPM_CONFIG_PREFIX", "steers"],
    ["GOFLAGS", "steers"],
    ["PYTHONUSERBASE", "steers"],
    ["PERL5DB", "steers"],
    ["XDG_CONFIG_DIRS", "steers"],
    ["LD_AUDIT", "steers"],
    ["GIT_PROXY_COMMAND", "steers"],
    ["CFLAGS", "steers"],
    ["CC", "steers"],
    ["NODE_EXTRA_CA_CERTS", "steers"],
    ...[
      "SSL_CERT_FILE",
      "SSL_CERT_DIR",
      "CURL_CA_BUNDLE",
      "OPENSSL_CONF",
      "HTTPS_PROXY",
      "ALL_PROXY",
      "EDITOR",
      "VISUAL",
      "PAGER",
      "LESSOPEN",
      "PYTEST_ADDOPTS",
      "PKG_CONFIG_PATH",
      "MANPATH",
      "HISTFILE",
    ].map((name) => [name, "steers"] as const),
    ["http_proxy", "is no portable name"],
  ])("refuses %s, saying it %s", (name, why) => {
    expect(unsettableName(name)).toContain(why);
  });

  test("a recipe's refusal names each name it may not set and why, a declared one with a literal one", () => {
    const [problem] = recipeProblems({
      command: ["node"],
      environment: { CI: "1", GOFLAGS: "-x" },
      declared: [{ name: "HOME", secret: false }],
    });
    expect(problem).toEqual({
      code: "recipe.environment",
      detail:
        "it sets GOFLAGS, which steers what a runtime loads or which program runs; HOME, which is set by the kernel for every run",
    });
  });
});
