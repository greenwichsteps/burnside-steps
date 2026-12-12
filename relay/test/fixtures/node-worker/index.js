// Each real use below must be reported, and nothing in decoys.js may be.
import { createHash } from "node:crypto";
import { EventEmitter } from "events";
import { label } from "./decoys.js";

export default {
  fetch() {
    const id = Buffer.from(label).toString("base64");
    const env = globalThis.process?.env;
    setImmediate(() => new EventEmitter().emit(id, env, createHash));
    return new Response(id);
  },
};
