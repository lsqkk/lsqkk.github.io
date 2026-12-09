import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const NAV_PATH = path.join(ROOT, "src", "config", "json", "nav.json");

function readJson(filePath, fallback = {}) {
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

const navConfig = readJson(NAV_PATH, {});

export const SITE_TITLE = typeof navConfig?.title?.text === "string" && navConfig.title.text.trim()
  ? navConfig.title.text.trim()
  : "奇夸克";

export const SITE_LOGO_URL = typeof navConfig?.logo?.url === "string" && navConfig.logo.url.trim()
  ? navConfig.logo.url.trim()
  : "/assets/img/logo_blue.png";

// Site identity
export const SITE_URL = "https://lsqkk.github.io";
export const SITE_DOMAIN = "lsqkk.github.io";
export const AUTHOR_NAME = "蓝色奇夸克";
export const AUTHOR_URL = "https://github.com/lsqkk";
export const SITE_DESCRIPTION = "蓝色奇夸克的个人博客，分享技术、生活与思考。";

export { API_BASE } from "./api-base.mjs";
