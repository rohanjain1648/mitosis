"use strict";
// Holds the running control plane (commands, view builder, architect) for the facade.
let current = null;

function set(rt) {
  current = rt || null;
}

function get() {
  if (!current) throw new Error("control plane not started");
  return current;
}

module.exports = { set, get };
