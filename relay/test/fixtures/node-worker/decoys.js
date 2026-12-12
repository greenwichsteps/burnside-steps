// Every name the guard looks for appears here, and none of them is a free reference to a Node
// global: Buffer, process, global, setImmediate and clearImmediate in a comment.
const global = { process: 1 };
function wrap(Buffer) { return Buffer; }
const opts = { setImmediate: true, clearImmediate: false };
export const label = `process ${global.process} ${wrap("Buffer")} ${opts.setImmediate} ${"clearImmediate"}`;
