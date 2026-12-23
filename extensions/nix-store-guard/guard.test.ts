import assert from "node:assert/strict";
import { test } from "node:test";
import { commandStorePath, inputStorePath } from "./guard.ts";

const pkg = "/nix/store/abc123-pi-config";
process.env.PI_PACKAGE_DIR = pkg;

test("reports /nix/store access except allowed docs", () => {
	assert.equal(inputStorePath("/nix/store/abc123-foo"), "/nix/store/abc123-foo");
	assert.equal(inputStorePath(`${pkg}/docs/guide.md`), null);
	assert.equal(inputStorePath(`${pkg}/docs`), null);
	assert.equal(inputStorePath(`${pkg}/examples/demo`), null);
	assert.equal(inputStorePath(`${pkg}/README.md`), null);
	assert.equal(inputStorePath(`${pkg}/other`), `${pkg}/other`);
	assert.equal(commandStorePath("grep -r foo /nix/store"), "/nix/store");
	assert.equal(commandStorePath(`cat ${pkg}/docs/readme.md`), null);
});
