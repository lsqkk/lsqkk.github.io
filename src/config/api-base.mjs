import { readFileSync } from "node:fs";
import path from "node:path";

const FALLBACK_API_BASE = "https://api.130923.xyz";
const CONFIG_PATH = path.resolve("src/config/json/api.json");
const PLACEHOLDER = "__API_BASE__";

function readApiBase() {
  try {
    const { apiBase } = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
    return typeof apiBase === "string" && apiBase.trim() ? apiBase.trim() : FALLBACK_API_BASE;
  } catch {
    return FALLBACK_API_BASE;
  }
}

export const API_BASE = readApiBase();

export function injectApiBase(source) {
  return source.replaceAll(PLACEHOLDER, () => API_BASE);
}
