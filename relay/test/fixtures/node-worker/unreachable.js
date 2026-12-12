// Nothing imports this file, so its Node use is out of the Worker and must not be reported.
import { readFileSync } from "node:fs";
export const x = Buffer.from(readFileSync("x"));
