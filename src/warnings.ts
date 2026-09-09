/**
 * node:sqlite is stable enough to build on (it shipped in Node 22.5, the API
 * was frozen in 22.13) but still prints an ExperimentalWarning on first
 * import. Replace Node's default warning listener with one that drops only
 * that warning. Import this module before anything that loads node:sqlite.
 */

process.removeAllListeners("warning");
process.on("warning", (warning: Error) => {
  if (warning.name === "ExperimentalWarning" && /sqlite/i.test(warning.message)) return;
  process.stderr.write(`${warning.name}: ${warning.message}\n`);
});
