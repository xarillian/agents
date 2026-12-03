import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { maskSecrets } from "../mask.mjs";

const ALPHANUMERIC = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
// Made up on each run: a token-shaped literal in a public repository trips GitHub's own scanner.
const token = () => "ghp_" + Array.from(randomBytes(36), (byte) => ALPHANUMERIC[byte % ALPHANUMERIC.length]).join("");

test("a token is masked in the text that holds it, wherever that text sits among the others", () => {
  const secret = token();
  const texts = ["first\nevent\nof three lines", "plain prose about a tunnel", `export GITHUB_TOKEN=${secret}\nexport PORT=8443`, "last"];

  assert.deepEqual(maskSecrets(texts), [texts[0], texts[1], "export GITHUB_TOKEN=[masked: github-pat]\nexport PORT=8443", "last"]);
});

test("a token printed twice in one text is masked both times", () => {
  const secret = token();

  assert.deepEqual(maskSecrets([`${secret} and again ${secret}`]), ["[masked: github-pat] and again [masked: github-pat]"]);
});

test("a weak password that is also a word is masked where it was a password, and left alone as a word", () => {
  const texts = ["The password field is required.", 'db_password = "tunnel-of-moles-93"', "Dig the tunnel-of-moles-93 by hand."];

  const [prose, config, elsewhere] = maskSecrets(texts);

  assert.equal(prose, texts[0]);
  assert.match(config, /^db_password = "?\[masked: [\w-]+\]"?$/);
  assert.equal(elsewhere, texts[2]);
});

test("texts without secrets come back as they went in", () => {
  const texts = ["", "which port does the tunnel use?", "8443"];

  assert.deepEqual(maskSecrets(texts), texts);
});
