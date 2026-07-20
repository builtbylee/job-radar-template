import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const unresolved = [
  "00000000-0000-0000-0000-000000000000",
].filter((placeholder) => source.includes(placeholder));

if (unresolved.length > 0) {
  console.error("Setup is incomplete. Replace every placeholder in wrangler.jsonc.");
  process.exit(1);
}

console.log("Required non-secret configuration is complete.");
