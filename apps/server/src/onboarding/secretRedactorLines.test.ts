import { describe, expect, it } from "vitest";

import { redactOnboardingText } from "./secretRedactor.ts";

const kept = (text: string) => redactOnboardingText(text).text;

describe("a value over several lines", () => {
  it.each([
    ["a block with an empty line", "api_key: |\n  first-part\n\n  SECOND\n", "SECOND"],
    ["a block with a note", "api_key: | # production\n  VALUE_1\n", "VALUE_1"],
    ["two plain lines", "api_key:\n  part1\n  SECOND\n", "SECOND"],
    ["words", "password:\n  correct horse battery\n", "horse"],
    ["three quotes", 'password = """\nSOME_WORDS\n"""', "SOME_WORDS"],
    ["back quotes", "const password = `alpha bravo charlie`;", "bravo"],
    ["the value on the next line", 'API_KEY =\n  "s1234"', "s1234"],
  ])("%s", (_name, text, secret) => {
    expect(kept(text)).not.toContain(secret);
  });
});

describe("keys by their look", () => {
  it.each([
    ["GitLab", ["gl", "pat-", "AbCdEfGh1234567890Xy"]],
    ["OpenAI service account", ["sk-", "svcacct-", "abcde12345abcde12345"]],
  ])("%s", (_name, parts) => {
    expect(kept(`x ${parts.join("")} y`)).toBe("x [redacted] y");
  });

  it("the key inside a webhook's address", () => {
    const text = kept(["https://discord.com", "api/webhooks/1234/aB3dE6gH9jK2mN5p"].join("/"));
    expect(text).toBe("https://discord.com/api/webhooks/[redacted]");
  });
});

describe("a long file", () => {
  it.each([
    ["empty lines", `password: |\n${"\n".repeat(50_000)}x`],
    ["lines of spaces", `password: |\n${" \n".repeat(25_000)}x`],
    ["lines of a value", `password:\n${"  a b\n".repeat(10_000)}`],
    ["open quotes", 'password = """'.repeat(4_000)],
  ])("%s take no time", (_name, text) => {
    const from = performance.now();
    kept(text);
    expect(performance.now() - from).toBeLessThan(1_500);
  });
});
