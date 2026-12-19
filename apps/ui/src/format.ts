export const num = (x: number | null | undefined, d = 0) => (x == null || Number.isNaN(x) ? "–" : x.toFixed(d));
export const ms = (x: number | null | undefined) => (x == null ? "–" : x >= 100 ? `${Math.round(x)} ms` : `${x.toFixed(1)} ms`);
export const pct = (x: number | null | undefined, d = 0) => (x == null ? "–" : `${(x * 100).toFixed(d)}%`);
export const mb = (b: number | null | undefined) => (b == null ? "–" : `${Math.round(b / 1048576)} MB`);
export const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false });
export const STAIN: Record<string, string> = { python: "var(--stain-python)", java: "var(--stain-java)", jvm: "var(--stain-java)", node: "var(--stain-node)", nodejs: "var(--stain-node)", javascript: "var(--stain-node)" };
export const stainOf = (lang: string) => STAIN[lang?.toLowerCase()] || "var(--light)";
