// Builds the Flashcart pricing receiver jar with javac + jar (no Maven).
// Usage: node scripts/build-java.mjs [--check]   (--check also compiles and runs PricingSelfCheck)
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MOD = path.join(ROOT, "workloads", "flashcart", "modules", "pricing");
const SRC = path.join(MOD, "src");
const TEST = path.join(MOD, "test");
const CLASSES = path.join(MOD, "build", "classes");
const TEST_CLASSES = path.join(MOD, "build", "test-classes");
const DIST = path.join(MOD, "dist");
const G = "dev.mitosis", A = "flashcart-pricing", V = "1.0.0";
export const JAR = path.join(DIST, `${A}-${V}.jar`);

const javaBin = (tool) => {
  const p = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin", tool) : tool;
  return process.env.JAVA_HOME && !existsSync(p) && !existsSync(p + ".exe") ? tool : p;
};
function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`${path.basename(cmd)} failed (${r.status ?? r.error?.message})`);
    process.exit(1);
  }
}
const javaFiles = (d) =>
  readdirSync(d).flatMap((f) => {
    const p = path.join(d, f);
    return statSync(p).isDirectory() ? javaFiles(p) : p.endsWith(".java") ? [p] : [];
  });

rmSync(path.join(MOD, "build"), { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
run(javaBin("javac"), ["--release", "21", "-parameters", "-d", CLASSES, ...javaFiles(SRC)]);

const meta = path.join(CLASSES, "META-INF", "maven", G, A);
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
  <name>Flashcart pricing (Mitosis workload)</name>
</project>
`,
);
rmSync(JAR, { force: true });
run(javaBin("jar"), ["--create", "--file", JAR, "-C", CLASSES, "."]);
console.log(`built ${path.relative(ROOT, JAR)}`);

if (process.argv.includes("--check")) {
  run(javaBin("javac"), ["--release", "21", "-cp", CLASSES, "-d", TEST_CLASSES, ...javaFiles(TEST)]);
  run(javaBin("java"), ["-cp", [CLASSES, TEST_CLASSES].join(path.delimiter), "flashcart.PricingSelfCheck"]);
}
