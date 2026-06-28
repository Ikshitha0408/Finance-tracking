const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { URL } = require("url");
const { DatabaseSync } = require("node:sqlite");
loadDotEnv({ overwrite: false });

const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, "finpilot.db");
const DIST_DIR = path.join(__dirname, "dist");
const JWT_SECRET = process.env.JWT_SECRET || "easy-finance-dev-secret";
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7;

const db = new DatabaseSync(DB_PATH);
initializeDatabase();
seedAdminAccount();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "GET" && url.pathname === "/health") {
    sendJson(res, 200, { ok: true, port: Number(PORT), service: "easy-finance-api" });
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    await handleApi(req, res, url);
    return;
  }

  serveStaticFile(url.pathname, res);
});

server.listen(PORT, () => {
  console.log(`Easy Finance server running at http://localhost:${PORT}`);
  console.log(`Gemini configured: ${getGeminiApiKey() ? "yes" : "no"} (${getGeminiModel()})`);
});

async function handleApi(req, res, url) {
  const sessionUser = getAuthenticatedUser(req);
//register
  if (req.method === "POST" && url.pathname === "/api/register") {
    const body = await readJsonBody(req);
    if (!body.name || !body.email || !body.password) {
      return sendJson(res, 400, { error: "Name, email, and password are required." });
    }

    const email = body.email.toLowerCase();
    if (findUserByEmail(email)) {
      return sendJson(res, 409, { error: "An account with this email already exists." });
    }

    const userId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO users (id, name, email, password_hash, role, budget, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, body.name.trim(), email, hashPassword(body.password), "user", 0, new Date().toISOString());
    insertAuditLog(userId, "Account created");
    return sendJson(res, 201, { success: true });
  }
//login
  if (req.method === "POST" && url.pathname === "/api/login") {
    const body = await readJsonBody(req);
    const user = findUserByEmail((body.email || "").toLowerCase());

    if (!user || user.password_hash !== hashPassword(body.password || "")) {
      return sendJson(res, 401, { error: "Invalid email or password." });
    }

    issueAuthCookie(res, user.id);
    insertAuditLog(user.id, "User logged in");
    return sendJson(res, 200, { success: true });
  }

  if (req.method === "POST" && url.pathname === "/api/logout") {
    clearAuthCookie(res);
    return sendJson(res, 200, { success: true });
  }
//session check
  if (req.method === "GET" && url.pathname === "/api/session") {
    if (!sessionUser) {
      return sendJson(res, 401, { error: "No active session." });
    }

    return sendJson(res, 200, { user: buildUserResponse(sessionUser.id) });
  }

  if (!sessionUser) {
    return sendJson(res, 401, { error: "Authentication required." });
  }
//admin dashboard
  if (req.method === "GET" && url.pathname === "/api/admin/overview") {
    if (sessionUser.role !== "admin") {
      return sendJson(res, 403, { error: "Admin access required." });
    }

    const totalUsers = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
    const totalTransactions = db.prepare("SELECT COUNT(*) AS count FROM transactions").get().count;
    const totalVolume = db.prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM transactions").get().total;
    const recentUsers = db.prepare(
      `SELECT name, email, role, created_at
       FROM users
       ORDER BY created_at DESC
       LIMIT 5`
    ).all().map((user) => ({
      name: user.name,
      email: user.email,
      role: user.role,
      createdAtLabel: new Date(user.created_at).toLocaleDateString("en-IN", {
        dateStyle: "medium"
      })
    }));
    const roleMix = db.prepare(
      `SELECT role, COUNT(*) AS count
       FROM users
       GROUP BY role
       ORDER BY count DESC`
    ).all();

    return sendJson(res, 200, {
      totalUsers,
      totalTransactions,
      totalVolume,
      roleMix,
      recentUsers
    });
  }
//profile
  if (req.method === "PUT" && url.pathname === "/api/profile") {
    const body = await readJsonBody(req);
    if (!body.name || !body.email) {
      return sendJson(res, 400, { error: "Name and email are required." });
    }

    const email = body.email.toLowerCase();
    const existingUser = findUserByEmail(email);
    if (existingUser && existingUser.id !== sessionUser.id) {
      return sendJson(res, 409, { error: "That email is already used by another account." });
    }

    if (body.password) {
      db.prepare(
        "UPDATE users SET name = ?, email = ?, password_hash = ? WHERE id = ?"
      ).run(body.name.trim(), email, hashPassword(body.password), sessionUser.id);
      insertAuditLog(sessionUser.id, "Profile updated with new password");
    } else {
      db.prepare(
        "UPDATE users SET name = ?, email = ? WHERE id = ?"
      ).run(body.name.trim(), email, sessionUser.id);
      insertAuditLog(sessionUser.id, "Profile details updated");
    }

    return sendJson(res, 200, { user: buildUserResponse(sessionUser.id) });
  }
//budget
  if (req.method === "PUT" && url.pathname === "/api/budget") {
    const body = await readJsonBody(req);
    db.prepare("UPDATE users SET budget = ? WHERE id = ?").run(Number(body.budget) || 0, sessionUser.id);
    insertAuditLog(sessionUser.id, `Monthly budget set to ${formatCurrency(Number(body.budget) || 0)}`);
    return sendJson(res, 200, { user: buildUserResponse(sessionUser.id) });
  }
//ai insights
  if (req.method === "GET" && url.pathname === "/api/ai-insights") {
    const userData = buildUserResponse(sessionUser.id);
    const result = await generateAiInsights(userData);
    return sendJson(res, 200, {
      provider: result.provider,
      reason: result.reason,
      insights: result.insights
    });
  }
//receipt scanner
  if (req.method === "POST" && url.pathname === "/api/receipt-scan") {
    const body = await readJsonBody(req);
    const result = await scanReceipt(body);
    return sendJson(res, result.statusCode, result.payload);
  }
//bank statement scan
  if (req.method === "POST" && url.pathname === "/api/bank-statement-scan") {
    const body = await readJsonBody(req);
    const result = await scanBankStatement(body);
    return sendJson(res, result.statusCode, result.payload);
  }
//bank statement import
  if (req.method === "POST" && url.pathname === "/api/bank-statement-import") {
    const body = await readJsonBody(req);
    const transactions = Array.isArray(body.transactions) ? body.transactions : [];
    if (!transactions.length) {
      return sendJson(res, 400, { error: "No bank statement transactions were provided for import." });
    }

    const validTransactions = [];
    for (const item of transactions) {
      const normalized = normalizeImportedStatementTransaction(item);
      const validationError = validateTransaction(normalized);
      if (!validationError) {
        validTransactions.push(normalized);
      }
    }

    if (!validTransactions.length) {
      return sendJson(res, 422, { error: "Easy Finance could not find valid bank statement rows to import." });
    }

    const now = new Date().toISOString();
    const insertStatementTransaction = db.prepare(
      `INSERT INTO transactions (id, user_id, type, title, amount, category, date, receipt_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const row of validTransactions) {
      insertStatementTransaction.run(
        crypto.randomUUID(),
        sessionUser.id,
        row.type,
        row.title,
        row.amount,
        row.category,
        row.date,
        body.fileName || "Bank statement import",
        now
      );
    }
    insertAuditLog(sessionUser.id, `Imported ${validTransactions.length} transactions from bank statement`);
    return sendJson(res, 201, {
      importedCount: validTransactions.length,
      user: buildUserResponse(sessionUser.id)
    });
  }
//transcations
  if (req.method === "POST" && url.pathname === "/api/transactions") {
    const body = await readJsonBody(req);
    const validationError = validateTransaction(body);
    if (validationError) {
      return sendJson(res, 400, { error: validationError });
    }

    db.prepare(
      `INSERT INTO transactions (id, user_id, type, title, amount, category, date, receipt_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      sessionUser.id,
      body.type,
      body.title.trim(),
      Number(body.amount),
      body.category.trim(),
      body.date,
      body.receiptName || "",
      new Date().toISOString()
    );

    insertAuditLog(sessionUser.id, `Transaction added: ${body.title.trim()}`);
    return sendJson(res, 201, { user: buildUserResponse(sessionUser.id) });
  }
//export
  if (req.method === "GET" && url.pathname === "/api/export") {
    const userData = buildUserResponse(sessionUser.id);
    const format = url.searchParams.get("format") || "json";

    if (format === "csv") {
      const rows = [
        ["Title", "Type", "Category", "Amount", "Date", "Receipt"],
        ...userData.transactions.map((item) => [item.title, item.type, item.category, item.amount, item.date, item.receiptName || ""])
      ];
      const csv = rows.map((row) => row.map(escapeCsvValue).join(",")).join("\n");
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${sanitizeFileName(userData.name)}-transactions.csv"`
      });
      res.end(csv);
      return;
    }

    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${sanitizeFileName(userData.name)}-finance-data.json"`
    });
    res.end(JSON.stringify(userData, null, 2));
    return;
  }
//update transcation
  if (req.method === "PUT" && url.pathname.startsWith("/api/transactions/")) {
    const transactionId = url.pathname.split("/").pop();
    const body = await readJsonBody(req);
    const validationError = validateTransaction(body);
    if (validationError) {
      return sendJson(res, 400, { error: validationError });
    }

    const existing = db.prepare("SELECT id FROM transactions WHERE id = ? AND user_id = ?").get(transactionId, sessionUser.id);
    if (!existing) {
      return sendJson(res, 404, { error: "Transaction not found." });
    }

    db.prepare(
      `UPDATE transactions
       SET type = ?, title = ?, amount = ?, category = ?, date = ?, receipt_name = ?
       WHERE id = ? AND user_id = ?`
    ).run(
      body.type,
      body.title.trim(),
      Number(body.amount),
      body.category.trim(),
      body.date,
      body.receiptName || "",
      transactionId,
      sessionUser.id
    );

    insertAuditLog(sessionUser.id, `Transaction updated: ${body.title.trim()}`);
    return sendJson(res, 200, { user: buildUserResponse(sessionUser.id) });
  }
  //delete transcation
  if (req.method === "DELETE" && url.pathname.startsWith("/api/transactions/")) {
    const transactionId = url.pathname.split("/").pop();
    const existing = db.prepare(
      "SELECT title FROM transactions WHERE id = ? AND user_id = ?"
    ).get(transactionId, sessionUser.id);

    if (!existing) {
      return sendJson(res, 404, { error: "Transaction not found." });
    }

    db.prepare("DELETE FROM transactions WHERE id = ? AND user_id = ?").run(transactionId, sessionUser.id);
    insertAuditLog(sessionUser.id, `Transaction deleted: ${existing.title}`);
    return sendJson(res, 200, { user: buildUserResponse(sessionUser.id) });
  }

  return sendJson(res, 404, { error: "Endpoint not found." });
}
//database tables
function initializeDatabase() {
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      budget REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      amount REAL NOT NULL,
      category TEXT NOT NULL,
      date TEXT NOT NULL,
      receipt_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      action TEXT NOT NULL,
      time TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  const userColumns = db.prepare("PRAGMA table_info(users)").all();
  const hasRoleColumn = userColumns.some((column) => column.name === "role");
  if (!hasRoleColumn) {
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user';");
  }

  const transactionColumns = db.prepare("PRAGMA table_info(transactions)").all();
  const hasReceiptColumn = transactionColumns.some((column) => column.name === "receipt_name");
  if (!hasReceiptColumn) {
    db.exec("ALTER TABLE transactions ADD COLUMN receipt_name TEXT NOT NULL DEFAULT '';");
  }
}

function seedAdminAccount() {
  const existingAdmin = findUserByEmail("admin@finpilot.ai");
  if (existingAdmin) {
    if (existingAdmin.role !== "admin") {
      db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(existingAdmin.id);
    }
    return;
  }

  const userId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO users (id, name, email, password_hash, role, budget, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId,
    "Admin User",
    "admin@finpilot.ai",
    hashPassword("admin123"),
    "admin",
    50000,
    new Date().toISOString()
  );
  insertAuditLog(userId, "Demo admin account initialized");
}

function findUserByEmail(email) {
  return db.prepare("SELECT * FROM users WHERE email = ?").get(email) || null;
}

function findUserById(userId) {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(userId) || null;
}

function buildUserResponse(userId) {
  const user = findUserById(userId);
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    budget: user.budget,
    transactions: db.prepare(
      `SELECT id, type, title, amount, category, date
      , receipt_name AS receiptName
       FROM transactions
       WHERE user_id = ?
       ORDER BY date DESC, created_at DESC`
    ).all(userId),
    auditLogs: db.prepare(
      `SELECT id, action, time
       FROM audit_logs
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 8`
    ).all(userId)
  };
}

function getAuthenticatedUser(req) {
  const cookies = parseCookies(req.headers.cookie || "");
  const bearerHeader = req.headers.authorization || "";
  const bearerToken = bearerHeader.startsWith("Bearer ") ? bearerHeader.slice(7) : null;
  const token = cookies.authToken || bearerToken;
  const payload = token ? verifyJwt(token) : null;

  if (!payload?.sub) {
    return null;
  }

  return findUserById(payload.sub);
}

function issueAuthCookie(res, userId) {
  const token = signJwt({
    sub: userId,
    exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS
  });

  res.setHeader("Set-Cookie", [
    `authToken=${token}; HttpOnly; Path=/; Max-Age=${TOKEN_TTL_SECONDS}; SameSite=Lax`,
    "sessionId=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax"
  ]);
}

function clearAuthCookie(res) {
  res.setHeader("Set-Cookie", [
    "authToken=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax",
    "sessionId=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax"
  ]);
}

function signJwt(payload) {
  const header = { alg: "HS256", typ: "JWT" };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = crypto
    .createHmac("sha256", JWT_SECRET)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest("base64url");

  return `${encodedHeader}.${encodedPayload}.${signature}`;
}

function verifyJwt(token) {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }

  const [encodedHeader, encodedPayload, signature] = parts;
  const expectedSignature = crypto
    .createHmac("sha256", JWT_SECRET)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest("base64url");

  if (signature.length !== expectedSignature.length) {
    return null;
  }

  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature))) {
    return null;
  }

  try {
    const payload = JSON.parse(base64UrlDecode(encodedPayload));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch (error) {
    return null;
  }
}

function base64UrlEncode(value) {
  return Buffer.from(value).toString("base64url");
}

function base64UrlDecode(value) {
  return Buffer.from(value, "base64url").toString("utf8");
}

function insertAuditLog(userId, action) {
  db.prepare(
    `INSERT INTO audit_logs (id, user_id, action, time, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    userId,
    action,
    new Date().toLocaleString("en-IN", {
      dateStyle: "medium",
      timeStyle: "short"
    }),
    new Date().toISOString()
  );
}

function buildTransaction(type, title, amount, category, daysAgo) {
  return {
    id: crypto.randomUUID(),
    type,
    title,
    amount,
    category,
    date: getRelativeDate(daysAgo)
  };
}

function getRelativeDate(daysAgo) {
  const value = new Date();
  value.setDate(value.getDate() - daysAgo);
  return value.toISOString().split("T")[0];
}

function serveStaticFile(pathname, res) {
  const cleanedPath = pathname === "/" ? "/index.html" : pathname;
  const requestedPath = path.normalize(cleanedPath).replace(/^(\.\.[/\\])+/, "");
  let filePath = path.join(DIST_DIR, requestedPath);

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, "index.html");
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Server error");
      return;
    }

    res.writeHead(200, { "Content-Type": getContentType(filePath) });
    res.end(content);
  });
}

function parseCookies(cookieHeader) {
  return cookieHeader.split(";").reduce((accumulator, entry) => {
    const [key, value] = entry.trim().split("=");
    if (key) {
      accumulator[key] = value;
    }
    return accumulator;
  }, {});
}

function validateTransaction(body) {
  if (!body.title || !body.category || !body.date) {
    return "Title, category, and date are required.";
  }

  if (!["income", "expense"].includes(body.type)) {
    return "Transaction type is invalid.";
  }

  if (!Number.isFinite(Number(body.amount)) || Number(body.amount) <= 0) {
    return "Amount must be greater than zero.";
  }

  return null;
}

function hashPassword(password) {
  return crypto.createHash("sha256").update(password).digest("hex");
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let body = "";

    req.on("data", (chunk) => {
      body += chunk;
    });

    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        resolve({});
      }
    });
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function getContentType(filePath) {
  const extension = path.extname(filePath);
  if (extension === ".css") {
    return "text/css; charset=utf-8";
  }
  if (extension === ".js") {
    return "application/javascript; charset=utf-8";
  }
  return "text/html; charset=utf-8";
}

function escapeCsvValue(value) {
  const stringValue = String(value ?? "");
  if (stringValue.includes(",") || stringValue.includes("\"") || stringValue.includes("\n")) {
    return `"${stringValue.replace(/"/g, "\"\"")}"`;
  }
  return stringValue;
}

function sanitizeFileName(value) {
  return String(value || "user").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function truncateError(value) {
  const clean = String(value || "").replace(/\s+/g, " ").trim();
  return clean.length > 180 ? `${clean.slice(0, 177)}...` : clean;
}

async function generateAiInsights(userData) {
  loadDotEnv({ overwrite: true });
  const geminiApiKey = getGeminiApiKey();
  const fallbackInsights = buildFallbackInsights(userData);
  if (!geminiApiKey) {
    return {
      provider: "local-fallback",
      reason: "GEMINI_API_KEY is missing on the backend.",
      insights: fallbackInsights
    };
  }

  try {
    const prompt = buildGeminiPrompt(userData);
    const geminiResult = await requestGeminiWithFallback(geminiApiKey, {
      contents: [
        {
          parts: [{ text: prompt }]
        }
      ],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: "application/json"
      }
    });

    if (!geminiResult.ok) {
      return {
        provider: "local-fallback",
        reason: geminiResult.error,
        insights: fallbackInsights
      };
    }

    const data = geminiResult.data;
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed?.insights) && parsed.insights.length) {
      return {
        provider: "gemini",
        reason: `Connected successfully using ${geminiResult.model}.`,
        insights: parsed.insights.slice(0, 3)
      };
    }
    return {
      provider: "local-fallback",
      reason: "Gemini returned an unexpected response format.",
      insights: fallbackInsights
    };
  } catch (error) {
    return {
      provider: "local-fallback",
      reason: `Gemini error: ${error.message}`,
      insights: fallbackInsights
    };
  }
}

async function scanReceipt(body) {
  loadDotEnv({ overwrite: true });
  const geminiApiKey = getGeminiApiKey();
  if (!body?.base64Data || !body?.mimeType || !body?.fileName) {
    return {
      statusCode: 400,
      payload: { error: "Receipt file data is required." }
    };
  }

  if (!geminiApiKey) {
    return {
      statusCode: 503,
      payload: { error: "Gemini receipt scan is unavailable because GEMINI_API_KEY is missing." }
    };
  }

  try {
    const geminiResult = await requestGeminiWithFallback(geminiApiKey, {
      contents: [
        {
          parts: [
            {
              text: [
                "You are an OCR and receipt extraction assistant for Easy Finance.",
                "Read the uploaded receipt and return exactly valid JSON only.",
                'Return format: {"title":"...","amount":123.45,"date":"YYYY-MM-DD","category":"Food","merchant":"...","type":"expense"}',
                "Use one of these categories only: Food, Transport, Shopping, Bills, Health, Entertainment, Education, Salary, Freelance, Business, Investment, Bonus, Other.",
                'Set "type" to "expense" for purchase receipts and bills. Set "type" to "income" for salary slips, invoice payments, freelance payments, bonuses, or investment credits.',
                "For UPI, PhonePe, Google Pay, Paytm, and banking screenshots, detect whether money was paid or received.",
                'If the screenshot says "paid to", "debited", "sent", or "payment successful", use type "expense".',
                'If the screenshot says "received from", "credited", "cashback received", or "payment received", use type "income".',
                "For UPI screenshots, merchant/title should be the payee or payer name if visible.",
                "If the receipt is unclear, infer the closest category and set missing fields to empty string, but amount must be numeric if visible.",
                "Prefer total paid/final amount, not subtotal or tax."
              ].join("\n")
            },
            {
              inlineData: {
                mimeType: body.mimeType,
                data: body.base64Data
              }
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json"
      }
    });

    if (!geminiResult.ok) {
      return {
        statusCode: 502,
        payload: {
          error: `Receipt scan failed: ${geminiResult.error}`
        }
      };
    }

    const data = geminiResult.data;
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    const parsed = parseGeminiJson(text);
    const amount = parseReceiptAmount(parsed.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return {
        statusCode: 422,
        payload: {
          error: "Easy Finance could not confidently read the amount from this receipt. Please try another file or enter it manually."
        }
      };
    }

    return {
      statusCode: 200,
      payload: {
        type: normalizeReceiptType(parsed.type, parsed.category),
        title: String(parsed.title || parsed.merchant || body.fileName.replace(/\.[^.]+$/, "")).slice(0, 120),
        amount,
        date: normalizeReceiptDate(parsed.date),
        category: normalizeReceiptCategory(parsed.category, parsed.type),
        receiptName: body.fileName,
        aiModel: geminiResult.model
      }
    };
  } catch (error) {
    return {
      statusCode: 500,
      payload: {
        error: `Receipt scan failed: ${error.message}`
      }
    };
  }
}

async function scanBankStatement(body) {
  loadDotEnv({ overwrite: true });
  const geminiApiKey = getGeminiApiKey();
  if (!body?.base64Data || !body?.mimeType || !body?.fileName) {
    return {
      statusCode: 400,
      payload: { error: "Bank statement file data is required." }
    };
  }

  if (!geminiApiKey) {
    return {
      statusCode: 503,
      payload: { error: "Gemini bank statement scan is unavailable because GEMINI_API_KEY is missing." }
    };
  }

  try {
    const geminiResult = await requestGeminiWithFallback(geminiApiKey, {
      contents: [
        {
          parts: [
            {
              text: [
                "You are a bank statement extraction assistant for Easy Finance.",
                "Read the uploaded bank statement or bank transaction screenshot and return exactly valid JSON only.",
                'Return format: {"transactions":[{"title":"...","amount":123.45,"date":"YYYY-MM-DD","type":"expense","category":"Bills"}]}',
                "Only include actual debit or credit transaction rows. Ignore opening balance, closing balance, available balance, account summary, totals, headers, and footer text.",
                "Use one of these categories only: Food, Transport, Shopping, Bills, Health, Entertainment, Education, Salary, Freelance, Business, Investment, Bonus, Other.",
                'Use "expense" for debits, withdrawals, payments, transfers out, UPI paid, card purchases, and charges.',
                'Use "income" for salary credits, transfers in, cashback received, refunds, interest credits, deposits, and payments received.',
                "Keep the transactions array to at most 20 rows, choosing the clearest recent rows if the file is large.",
                "If description text is long, shorten it to a useful transaction title."
              ].join("\n")
            },
            {
              inlineData: {
                mimeType: body.mimeType,
                data: body.base64Data
              }
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json"
      }
    });

    if (!geminiResult.ok) {
      return {
        statusCode: 502,
        payload: {
          error: `Bank statement scan failed: ${geminiResult.error}`
        }
      };
    }

    const data = geminiResult.data;
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    const parsed = parseGeminiJson(text);
    const rawTransactions = Array.isArray(parsed?.transactions) ? parsed.transactions : [];
    const transactions = rawTransactions
      .map(normalizeImportedStatementTransaction)
      .filter((item) => !validateTransaction(item))
      .slice(0, 20);

    if (!transactions.length) {
      return {
        statusCode: 422,
        payload: {
          error: "Easy Finance could not confidently extract transaction rows from this bank statement."
        }
      };
    }

    return {
      statusCode: 200,
      payload: {
        aiModel: geminiResult.model,
        fileName: body.fileName,
        transactions
      }
    };
  } catch (error) {
    return {
      statusCode: 500,
      payload: {
        error: `Bank statement scan failed: ${error.message}`
      }
    };
  }
}

function parseGeminiJson(text) {
  const raw = String(text || "").trim();
  if (!raw) {
    return {};
  }

  try {
    return JSON.parse(raw);
  } catch (error) {
    const fencedMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fencedMatch?.[1]) {
      try {
        return JSON.parse(fencedMatch[1].trim());
      } catch (innerError) {
        // continue to object extraction
      }
    }

    const objectMatch = raw.match(/\{[\s\S]*\}/);
    if (objectMatch?.[0]) {
      return JSON.parse(objectMatch[0]);
    }
  }

  return {};
}

function parseReceiptAmount(value) {
  if (typeof value === "number") {
    return value;
  }

  const stringValue = String(value || "").trim();
  if (!stringValue) {
    return NaN;
  }

  const cleaned = stringValue.replace(/[^\d.,-]/g, "");
  const normalized = cleaned.includes(",") && cleaned.includes(".")
    ? cleaned.replace(/,/g, "")
    : cleaned.replace(/,/g, "");
  return Number(normalized);
}

function normalizeImportedStatementTransaction(item) {
  const type = normalizeReceiptType(item?.type, item?.category);
  const amount = parseReceiptAmount(item?.amount);
  const date = normalizeReceiptDate(item?.date);
  const category = normalizeReceiptCategory(item?.category, type);
  const title = String(item?.title || item?.merchant || item?.description || "Bank statement transaction")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);

  return {
    type,
    title: title || "Bank statement transaction",
    amount,
    category,
    date,
    receiptName: ""
  };
}

async function requestGeminiWithFallback(apiKey, requestBody) {
  const modelsToTry = getGeminiModelCandidates();
  const errors = [];

  for (const model of modelsToTry) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey
          },
          body: JSON.stringify(requestBody)
        }
      );

      if (response.ok) {
        return {
          ok: true,
          model,
          data: await response.json()
        };
      }

      const errorBody = await response.text();
      errors.push(`${model}: status ${response.status} ${truncateError(errorBody)}`);

      if (![429, 500, 503].includes(response.status)) {
        break;
      }
    } catch (error) {
      errors.push(`${model}: ${error.message}`);
    }
  }

  return {
    ok: false,
    error: errors.join(" | ")
  };
}

function loadDotEnv({ overwrite = false } = {}) {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) {
    return;
  }

  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/g, "");
    if (key && (overwrite || process.env[key] === undefined)) {
      process.env[key] = value;
    }
  }
}

function getGeminiApiKey() {
  return process.env.GEMINI_API_KEY || "";
}

function getGeminiModel() {
  return process.env.GEMINI_MODEL || "gemini-2.5-flash";
}

function getGeminiModelCandidates() {
  const configured = getGeminiModel();
  const candidates = [
    configured,
    "gemini-flash-latest",
    "gemini-2.0-flash",
    "gemini-2.0-flash-001"
  ];

  return [...new Set(candidates.filter(Boolean))];
}

function buildGeminiPrompt(userData) {
  const income = userData.transactions
    .filter((item) => item.type === "income")
    .reduce((sum, item) => sum + Number(item.amount), 0);
  const expenses = userData.transactions
    .filter((item) => item.type === "expense")
    .reduce((sum, item) => sum + Number(item.amount), 0);

  return [
    "You are a personal finance assistant for Easy Finance.",
    "Analyze the user's budget and transactions and return exactly valid JSON.",
    'Return format: {"insights":[{"title":"...","body":"..."},{"title":"...","body":"..."},{"title":"...","body":"..."}]}',
    "Write for a beginner who is not comfortable with finance terms.",
    "Use very simple English.",
    "Avoid jargon, technical words, and formal tone.",
    "Keep each title short and each body under 24 words.",
    "Give practical advice the user can follow today.",
    `User budget: ${userData.budget}`,
    `User income total: ${income}`,
    `User expense total: ${expenses}`,
    `Recent transactions: ${JSON.stringify(userData.transactions.slice(0, 8))}`
  ].join("\n");
}

function buildFallbackInsights(userData) {
  const income = userData.transactions
    .filter((item) => item.type === "income")
    .reduce((sum, item) => sum + Number(item.amount), 0);
  const expenses = userData.transactions
    .filter((item) => item.type === "expense")
    .reduce((sum, item) => sum + Number(item.amount), 0);
  const balance = income - expenses;
  const topExpense = [...userData.transactions]
    .filter((item) => item.type === "expense")
    .sort((a, b) => Number(b.amount) - Number(a.amount))[0];

  return [
    {
      title: "Money used",
      body: `You earned ${formatCurrency(income)} and spent ${formatCurrency(expenses)}.`
    },
    {
      title: "Budget check",
      body:
        userData.budget > 0 && expenses > userData.budget
          ? `You went over your budget by ${formatCurrency(expenses - userData.budget)}.`
          : userData.budget > 0
            ? `You still have ${formatCurrency(userData.budget - expenses)} left in your budget.`
            : "Set a monthly budget to get easier spending tips."
    },
    {
      title: "Main expense",
      body: topExpense
        ? `You are spending the most on ${topExpense.category.toLowerCase()} right now.`
        : balance >= 0
          ? "Add a few expenses to get better tips here."
          : "Check your recent spending and cut small extra costs first."
    }
  ];
}

function formatCurrency(value) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2
  }).format(value);
}

function normalizeReceiptDate(value) {
  if (!value) {
    return new Date().toISOString().split("T")[0];
  }

  const directValue = String(value).trim();
  const ddmmyyyyMatch = directValue.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (ddmmyyyyMatch) {
    const [, day, month, year] = ddmmyyyyMatch;
    const fullYear = year.length === 2 ? `20${year}` : year;
    return `${fullYear}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return new Date().toISOString().split("T")[0];
  }

  return parsed.toISOString().split("T")[0];
}

function normalizeReceiptCategory(value, type) {
  const expenseCategories = new Set(["Food", "Transport", "Shopping", "Bills", "Health", "Entertainment", "Education", "Other"]);
  const incomeCategories = new Set(["Salary", "Freelance", "Business", "Investment", "Bonus", "Other"]);
  const category = String(value || "").trim();
  const normalizedType = normalizeReceiptType(type, category);

  if (normalizedType === "income") {
    return incomeCategories.has(category) ? category : "Other";
  }

  return expenseCategories.has(category) ? category : "Other";
}

function normalizeReceiptType(value, category) {
  const type = String(value || "").trim().toLowerCase();
  if (type === "income" || type === "expense") {
    return type;
  }

  const incomeCategoryHints = new Set(["Salary", "Freelance", "Business", "Investment", "Bonus"]);
  return incomeCategoryHints.has(String(category || "").trim()) ? "income" : "expense";
}
