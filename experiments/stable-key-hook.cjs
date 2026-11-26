// Experiment, not part of the reproduction: runs Next.js 16.4.6 with the head's Viewport and
// Metadata keyed by constants instead of `requestId + "v"` and `requestId + "m"`. It rewrites the
// minified app-page runtime in memory when Node loads it; no file on disk changes.
//
//   NODE_OPTIONS="--require ./experiments/stable-key-hook.cjs" npm run build
//   NODE_OPTIONS="--require ./experiments/stable-key-hook.cjs" npm run start -- -p 3160
//
// It matches the 16.4.6 runtime only. It prints one line per runtime file it changes, and a
// warning for an app-page runtime it could not change.
const Module = require("node:module");
const fs = require("node:fs");

const original = Module._extensions[".js"];
const before = 'a(t,{key:l+"v"}),a(c,{key:l+"m"})';
const after = 'a(t,{key:"v"}),a(c,{key:"m"})';

Module._extensions[".js"] = function (module, filename) {
  if (/next-server[\\/]app-page.*\.runtime\.prod\.js$/.test(filename)) {
    const source = fs.readFileSync(filename, "utf8");
    if (source.includes(before)) {
      console.error(`[stable-key-hook] constant head keys in ${filename}`);
      return module._compile(source.replace(before, after), filename);
    }
    console.error(`[stable-key-hook] warning: no head keys found in ${filename}; this hook matches Next.js 16.4.6 only`);
  }
  return original(module, filename);
};
