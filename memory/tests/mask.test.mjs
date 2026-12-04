import assert from "node:assert/strict";
import test from "node:test";
import { maskSecrets } from "../mask.mjs";
import { fakeToken as token } from "./support.mjs";

test("masks secrets only in the text entries containing them", () => {
  const secret = token();
  const texts = ["first\nevent\nof three lines", "plain prose about a tunnel", `export GITHUB_TOKEN=${secret}\nexport PORT=8443`, "last"];

  assert.deepEqual(maskSecrets(texts), [texts[0], texts[1], "export GITHUB_TOKEN=[masked: github-pat]\nexport PORT=8443", "last"]);
});

test("masks repeated occurrences of the same secret in one text", () => {
  const secret = token();

  assert.deepEqual(maskSecrets([`${secret} and again ${secret}`]), ["[masked: github-pat] and again [masked: github-pat]"]);
});

test("masks password assignments without altering ordinary uses of the word", () => {
  const texts = ["The password field is required.", 'db_password = "tunnel-of-moles-93"', "Dig the tunnel-of-moles-93 by hand."];

  const [prose, config, elsewhere] = maskSecrets(texts);

  assert.equal(prose, texts[0]);
  assert.match(config, /^db_password = "?\[masked: [\w-]+\]"?$/);
  assert.equal(elsewhere, texts[2]);
});

test("masks the whole line of a token hidden in base64 and keeps the lines around it", () => {
  const encoded = Buffer.from(`GITHUB_TOKEN=${token()}\n`).toString("base64");
  const texts = ["kind: Secret", `data:\n  env: ${encoded}\ntype: Opaque`, "last"];

  assert.deepEqual(maskSecrets(texts), ["kind: Secret", "data:\n[masked: github-pat]\ntype: Opaque", "last"]);
});

test("returns clean texts unchanged", () => {
  const texts = ["", "which port does the tunnel use?", "8443"];

  assert.deepEqual(maskSecrets(texts), texts);
});
