const { fork } = require("node:child_process");
const path = require("node:path");

let counter = 0;
const timer = setInterval(() => {
  counter++;
}, 100);

class SpikeCP {
  /** @returns {string} */
  static ping() {
    return "pong";
  }

  /** @returns {number} */
  static ticks() {
    return counter;
  }

  /**
   * @param {string} text
   * @returns {Promise<string>}
   */
  static childEcho(text) {
    return new Promise((resolve, reject) => {
      const child = fork(path.join(__dirname, "child.js"), [], { execPath: process.env.SPIKE_NODE || "node", stdio: ["ignore", "ignore", "ignore", "ipc"] });
      const t = setTimeout(() => {
        child.kill();
        reject(new Error("child timeout"));
      }, 5000);
      child.once("message", (m) => {
        clearTimeout(t);
        resolve(String(m));
        child.disconnect();
      });
      child.once("error", reject);
      child.send(text);
    });
  }

  /** @returns {string} */
  static execPath() {
    return `${process.execPath} | node ${process.version} | pid ${process.pid}`;
  }
}

module.exports = { SpikeCP };
