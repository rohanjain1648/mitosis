// Reads gg's /libraries (Unified Graft Model) into a small surface description.
const kids = (n) => (n?.payload ?? []).filter((x) => x && typeof x === "object" && x.unifiedGraftModelType);
const scalars = (n) => (n?.payload ?? []).filter((x) => x === null || typeof x !== "object");

function typeName(usageNode) {
  const prim = kids(usageNode).find((k) => k.unifiedGraftModelType.startsWith("TYPE_USAGE"));
  if (!prim) return "void";
  const s = scalars(prim);
  return s[2] ?? s[1] ?? "unknown";
}

function method(node) {
  const [name] = scalars(node);
  const ret = kids(node).find((k) => k.unifiedGraftModelType === "TYPE_USAGE");
  const plist = kids(node).find((k) => k.unifiedGraftModelType === "PARAMETERS_ARRAY");
  const params = kids(plist).filter((k) => k.unifiedGraftModelType === "PARAMETER").map((p) => ({ name: scalars(p)[0], type: typeName(kids(p).find((k) => k.unifiedGraftModelType === "TYPE_USAGE")) }));
  return { name, returns: ret ? typeName(ret) : "void", params };
}

export function parseSurface(libraries) {
  const ugm = typeof libraries === "string" ? JSON.parse(libraries) : libraries;
  const libs = Array.isArray(ugm) ? ugm : [ugm];
  const lib = libs.find((n) => n.unifiedGraftModelType === "LIBRARY");
  if (!lib) throw new Error("no LIBRARY node in /libraries");
  const [group, name, version, runtime] = scalars(lib);
  const classes = {};
  for (const t of kids(lib).filter((k) => k.unifiedGraftModelType === "TYPE_DEF")) {
    const [namespace, cls] = scalars(t);
    classes[cls] = {
      namespace,
      staticMethods: kids(t).filter((k) => k.unifiedGraftModelType === "STATIC_METHOD").map(method),
      instanceMethods: kids(t).filter((k) => k.unifiedGraftModelType === "METHOD").map(method),
    };
  }
  return { library: { group, name, version, runtime }, classes };
}
