process.once("message", (m) => {
  process.send(m, () => process.exit(0));
});
