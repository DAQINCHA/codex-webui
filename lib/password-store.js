import { existsSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { isStoredPassword } from "./server-security.js";

export function passwordStorePath(env = process.env, dataDir) {
  if (env.CODEX_WEBUI_AUTH_STORE) return resolve(env.CODEX_WEBUI_AUTH_STORE);
  const codexHome = env.CODEX_HOME || join(homedir(), ".codex");
  const legacy = join(codexHome, "codex-webui-auth.json");
  // Keep existing credentials in place when upgrading an installation.
  if (!dataDir || existsSync(legacy)) return legacy;
  return join(dataDir, "codex-webui-auth.json");
}

export function loadStoredPassword(path) {
  let raw;
  try { raw = readFileSync(path, "utf8"); }
  catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const credential = JSON.parse(raw);
  if (!isStoredPassword(credential)) throw new Error(`Invalid Codex WebUI password store: ${path}`);
  return credential;
}

export function saveStoredPassword(path, credential) {
  if (!isStoredPassword(credential)) throw new Error("Invalid stored password credential");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(credential, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
  chmodSync(path, 0o600);
}
