// Builds dist/spike-pricing-1.0.0.jar with javac + jar (no Maven), including Maven metadata.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "src");
const BUILD = path.join(HERE, "build");
const DIST = path.join(HERE, "dist");
const G = "dev.mitosis.spike", A = "spike-pricing", V = "1.0.0";
const JAR = path.join(DIST, `${A}-${V}.jar`);

const javaBin = (tool) => (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin", tool) : tool);
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`${path.basename(cmd)} failed (${r.status ?? r.error})`);
    process.exit(1);
  }
};
const walk = (d) => readdirSync(d).flatMap((f) => {
  const p = path.join(d, f);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith(".java") ? [p] : [];
});

rmSync(BUILD, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
run(javaBin("javac"), ["--release", "21", "-parameters", "-d", BUILD, ...walk(SRC)]);

const meta = path.join(BUILD, "META-INF", "maven", G, A);
mkdirSync(meta, { recursive: true });
writeFileSync(path.join(meta, "pom.properties"), `groupId=${G}\nartifactId=${A}\nversion=${V}\n`);
writeFileSync(
  path.join(meta, "pom.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>${G}</groupId>
  <artifactId>${A}</artifactId>
  <version>${V}</version>
  <packaging>jar</packaging>
</project>
`,
);
rmSync(JAR, { force: true });
run(javaBin("jar"), ["--create", "--file", JAR, "-C", BUILD, "."]);
console.log(`built ${JAR}`);
