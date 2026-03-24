import { Request, Response, NextFunction } from "express";
import { randomBytes } from "crypto";
import bcrypt from "bcrypt";
import Database from "better-sqlite3";
import { resolve } from "path";

const SALT_ROUNDS = 12;
const SESSION_COOKIE = "smolclaw_session";
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

let db: Database.Database;

/**
 * Initialize auth with an SQLite database.
 * Creates the users and sessions tables if they don't exist.
 * If AUTH_PASSWORD is provided and no users exist, creates a default "admin" user.
 */
export async function initAuth(dbPath: string, defaultPassword?: string): Promise<void> {
  db = new Database(resolve(dbPath));
  db.pragma("journal_mode = WAL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      expires_at INTEGER NOT NULL
    );
  `);

  const userCount = (db.prepare("SELECT COUNT(*) as count FROM users").get() as { count: number }).count;

  if (userCount === 0 && defaultPassword) {
    const hash = await bcrypt.hash(defaultPassword, SALT_ROUNDS);
    db.prepare("INSERT INTO users (username, password_hash) VALUES (?, ?)").run("admin", hash);
    console.log("[auth] Created default admin user");
  }

  // Cleanup expired sessions on startup
  db.prepare("DELETE FROM sessions WHERE expires_at < unixepoch()").run();

  console.log(`[auth] SQLite auth initialized (${userCount || 1} user(s))`);
}

export function isAuthEnabled(): boolean {
  return !!db;
}

function generateSessionId(): string {
  return randomBytes(32).toString("hex");
}

function isValidSession(sessionId: string | undefined): boolean {
  if (!db || !sessionId) return false;
  const session = db.prepare(
    "SELECT id FROM sessions WHERE id = ? AND expires_at > unixepoch()"
  ).get(sessionId);
  return !!session;
}

// Cleanup expired sessions every 10 minutes
setInterval(() => {
  if (db) {
    db.prepare("DELETE FROM sessions WHERE expires_at < unixepoch()").run();
  }
}, 10 * 60 * 1000).unref();

/**
 * Middleware that protects browser-facing routes.
 * Allows unauthenticated access to /login, /api/login, and /mcp-tokens.
 */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!isAuthEnabled()) {
    next();
    return;
  }

  const path = req.path;
  if (path === "/login" || path === "/api/login" || path.startsWith("/mcp-tokens")) {
    next();
    return;
  }

  const sessionId = req.cookies?.[SESSION_COOKIE];
  if (isValidSession(sessionId)) {
    next();
    return;
  }

  if (req.headers.accept?.includes("application/json") || req.path.startsWith("/api/")) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  res.redirect("/login");
}

/**
 * Validate a WebSocket upgrade request has a valid session cookie.
 */
export function validateWsSession(cookieHeader: string | undefined): boolean {
  if (!isAuthEnabled()) return true;
  if (!cookieHeader) return false;

  const cookies = parseCookies(cookieHeader);
  return isValidSession(cookies[SESSION_COOKIE]);
}

function parseCookies(header: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const pair of header.split(";")) {
    const [key, ...rest] = pair.trim().split("=");
    if (key) result[key] = rest.join("=");
  }
  return result;
}

/**
 * Handle POST /api/login — validates username/password, sets session cookie.
 */
export async function handleLogin(req: Request, res: Response): Promise<void> {
  if (!isAuthEnabled()) {
    res.json({ ok: true });
    return;
  }

  const { username, password } = req.body ?? {};
  if (!password || typeof password !== "string") {
    res.status(400).json({ error: "Password required" });
    return;
  }

  const user = db.prepare("SELECT id, password_hash FROM users WHERE username = ?")
    .get(username || "admin") as { id: number; password_hash: string } | undefined;

  if (!user) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }

  const sessionId = generateSessionId();
  const expiresAt = Math.floor(Date.now() / 1000) + Math.floor(SESSION_MAX_AGE_MS / 1000);
  db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)").run(sessionId, user.id, expiresAt);

  res.cookie(SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: "strict",
    maxAge: SESSION_MAX_AGE_MS,
    secure: req.secure,
  });

  res.json({ ok: true });
}

/**
 * Handle POST /api/logout — clears session.
 */
export function handleLogout(req: Request, res: Response): void {
  const sessionId = req.cookies?.[SESSION_COOKIE];
  if (sessionId && db) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
  }
  res.clearCookie(SESSION_COOKIE);
  res.json({ ok: true });
}
