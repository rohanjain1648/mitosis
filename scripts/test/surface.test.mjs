import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSurface } from "../lib/surface.mjs";

const prim = (ns, name) => ({ runtimeName: "Jvm", unifiedGraftModelType: "TYPE_USAGE_PRIMITIVE", payload: ["0", ns, name, "1", "java.base", ""] });
const usage = (t) => ({ runtimeName: "Jvm", unifiedGraftModelType: "TYPE_USAGE", payload: [t] });
const param = (name, t) => ({ runtimeName: "Jvm", unifiedGraftModelType: "PARAMETER", payload: [name, "0", usage(t)] });
const params = (...ps) => ({ runtimeName: "Jvm", unifiedGraftModelType: "PARAMETERS_ARRAY", payload: ps });
const UGM = [
  {
    runtimeName: "Jvm",
    unifiedGraftModelType: "LIBRARY",
    payload: [
      "dev.mitosis", "flashcart-pricing", "1.0.0", "JVM", "1.0.1",
      {
        runtimeName: "Jvm",
        unifiedGraftModelType: "TYPE_DEF",
        payload: [
          "flashcart", "PricingEngine", "flashcart-pricing-1.0.0.jar", "1", "0",
          { runtimeName: "Jvm", unifiedGraftModelType: "CONSTRUCTOR", payload: ["PricingEngine", "0", params()] },
          { runtimeName: "Jvm", unifiedGraftModelType: "STATIC_METHOD", payload: ["quote", "0", usage(prim("", "double")), params(param("sku", prim("java.lang", "String")), param("qty", prim("", "int")))] },
          { runtimeName: "Jvm", unifiedGraftModelType: "METHOD", payload: ["toString", "0", usage(prim("java.lang", "String")), params()] },
        ],
      },
    ],
  },
];

test("parseSurface extracts library, classes, static and instance methods with typed params", () => {
  const s = parseSurface(UGM);
  assert.deepEqual(s.library, { group: "dev.mitosis", name: "flashcart-pricing", version: "1.0.0", runtime: "JVM" });
  assert.deepEqual(Object.keys(s.classes), ["PricingEngine"]);
  const pe = s.classes.PricingEngine;
  assert.equal(pe.namespace, "flashcart");
  assert.deepEqual(pe.staticMethods, [{ name: "quote", returns: "double", params: [{ name: "sku", type: "String" }, { name: "qty", type: "int" }] }]);
  assert.deepEqual(pe.instanceMethods, [{ name: "toString", returns: "String", params: [] }]);
});

test("parseSurface accepts the raw /libraries JSON string", () => {
  assert.deepEqual(Object.keys(parseSurface(JSON.stringify(UGM)).classes), ["PricingEngine"]);
});
