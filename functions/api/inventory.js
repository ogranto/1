export async function onRequest(context) {
    const { request, env } = context;
    const url = new URL(request.url);

    if (request.method === "GET") {
        const { results } = await env.DB.prepare("SELECT * FROM inventory").all();
        return Response.json(results);
    }

    if (request.method === "POST") {
        const body = await request.json();
        const { action, id, delta, pin, newItem } = body;

        // Check Admin PIN for modifications
        const auth = await authenticate(request, env, pin);
        if (auth.response) return auth.response;
        const admin = auth.admin;

                if (action === "login") {
            return Response.json({ success: true, name: admin.name, full: admin.full });
        }
        if (action === "adjust") {
            const item = await env.DB.prepare("SELECT * FROM inventory WHERE id = ?").bind(id).first();
            if (!item) return new Response("Item not found", { status: 404 });
            
            const newQty = Math.max(0, item.qty + delta);
            await env.DB.prepare("UPDATE inventory SET qty = ? WHERE id = ?").bind(newQty, id).run();
            
            if (item.qty !== newQty) {
                await logActivity(env, admin.name, "Stock adjusted", `${item.title} (${item.size}): ${item.qty} → ${newQty}`);
            }
            return Response.json({ success: true, newQty });
        }

        if (action === "add") {
            if (!admin.full) return new Response("Forbidden", { status: 403 });
            await env.DB.prepare("INSERT INTO inventory (id, title, category, gender, size, qty) VALUES (?, ?, ?, ?, ?, ?)")
                .bind(newItem.id, newItem.title, newItem.category, newItem.gender, newItem.size, newItem.qty).run();
            await logActivity(env, admin.name, "Inventory item added", `${newItem.title} (${newItem.size})`);
            return Response.json({ success: true });
        }

        if (action === "delete") {
            if (!admin.full) return new Response("Forbidden", { status: 403 });
            const item = await env.DB.prepare("SELECT * FROM inventory WHERE id = ?").bind(id).first();
            await env.DB.prepare("DELETE FROM inventory WHERE id = ?").bind(id).run();
            if (item) await logActivity(env, admin.name, "Inventory item deleted", `${item.title} (${item.size})`);
            return Response.json({ success: true });
        }

        if (action === "reset") {
            if (!admin.full) return new Response("Forbidden", { status: 403 });
            await env.DB.prepare("DELETE FROM inventory").run();
            await env.DB.prepare("DELETE FROM orders").run();
            await env.DB.prepare("DELETE FROM order_items").run();
            await logActivity(env, admin.name, "Reset Database", "All records cleared");
            return Response.json({ success: true });
        }
    }
    return new Response("Method not allowed", { status: 405 });
}

async function getAdmins(env) {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_pins (admin_key TEXT PRIMARY KEY, pin TEXT NOT NULL)").run();
    const { results } = await env.DB.prepare("SELECT admin_key, pin FROM admin_pins").all();
    const saved = {};
    results.forEach(r => { saved[r.admin_key] = r.pin; });
    const admins = [
        { key: 'oscar', name: 'Oscar Grant', full: true, envPin: env.PIN_OSCAR_GRANT },
        { key: 'tilly', name: 'Tilly Britton', full: false, envPin: env.PIN_TILLY_BRITTON },
        { key: 'sam', name: 'Sam Birthwright', full: false, envPin: env.PIN_SAM_BIRTHWRIGHT }
    ];
    return admins.map(a => ({ key: a.key, name: a.name, full: a.full, pin: String(saved[a.key] || a.envPin || '') }));
}

// ---------- Admin authentication with brute-force protection ----------
const FREE_ATTEMPTS = 5;        // wrong PINs allowed before the delay timer starts
const BASE_DELAY = 30;          // first delay, in seconds (then doubles: 30s, 1m, 2m, 4m, 8m...)
const MAX_DELAY = 900;          // longest delay, in seconds (15 minutes)
const FORGET_AFTER = 3600;      // failed attempts are forgotten after 1 hour of quiet
const GLOBAL_LIMIT = 100;       // total wrong PINs from everyone in the window below...
const GLOBAL_WINDOW = 900;      // ...within 15 minutes locks all admin logins for 15 minutes

function safeEqual(a, b) {
    a = String(a); b = String(b);
    let diff = a.length ^ b.length;
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    return diff === 0;
}

async function verifyAdmin(pin, env) {
    if (!pin) return null;
    const admins = await getAdmins(env);
    let match = null;
    for (const a of admins) {
        if (a.pin && safeEqual(a.pin, pin) && !match) match = a;
    }
    return match ? { key: match.key, name: match.name, full: match.full } : null;
}

function lockedResponse(seconds) {
    return Response.json(
        { success: false, error: `Too many incorrect attempts. Try again in ${seconds} seconds.`, retryAfter: seconds },
        { status: 429, headers: { 'Retry-After': String(seconds) } }
    );
}

// Checks the PIN. Returns { admin } on success, or { response } to send straight back.
async function authenticate(request, env, pin) {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0)").run();
    const now = Math.floor(Date.now() / 1000);
    const ipKey = 'ip:' + (request.headers.get('CF-Connecting-IP') || 'unknown');

    // 1. Is this visitor, or everyone, currently locked out?
    const rows = await env.DB.prepare("SELECT key, locked_until FROM login_attempts WHERE key IN (?, 'global')").bind(ipKey).all();
    for (const r of rows.results) {
        if (r.locked_until > now) return { response: lockedResponse(r.locked_until - now) };
    }

    // 2. Count this attempt BEFORE checking the PIN, so a burst of simultaneous guesses is still counted.
    const row = await env.DB.prepare(
        "INSERT INTO login_attempts (key, fails, last_fail, locked_until) VALUES (?, 1, ?, 0) " +
        "ON CONFLICT(key) DO UPDATE SET fails = CASE WHEN ? - last_fail > ? AND locked_until <= ? THEN 1 ELSE fails + 1 END, last_fail = ? " +
        "RETURNING fails"
    ).bind(ipKey, now, now, FORGET_AFTER, now, now).first();
    const n = row ? row.fails : 1;

    // 3. Past the free attempts: the delay starts now, whether or not this guess is right.
    let delay = 0;
    if (n >= FREE_ATTEMPTS) {
        delay = Math.min(BASE_DELAY * Math.pow(2, n - FREE_ATTEMPTS), MAX_DELAY);
        const claim = await env.DB.prepare("UPDATE login_attempts SET locked_until = ? WHERE key = ? AND locked_until <= ?")
            .bind(now + delay, ipKey, now).run();
        if (!claim.meta || claim.meta.changes === 0) return { response: lockedResponse(delay) };
    }

    // 4. Check the PIN.
    const admin = await verifyAdmin(pin, env);
    if (admin) {
        await env.DB.prepare("DELETE FROM login_attempts WHERE key = ?").bind(ipKey).run();
        return { admin };
    }

    // 5. Wrong PIN: also count it towards the all-visitors limit.
    await env.DB.prepare(
        "INSERT INTO login_attempts (key, fails, last_fail, locked_until) VALUES ('global', 1, ?, 0) " +
        "ON CONFLICT(key) DO UPDATE SET fails = CASE WHEN ? - last_fail > ? THEN 1 ELSE fails + 1 END, " +
        "last_fail = CASE WHEN ? - last_fail > ? THEN ? ELSE last_fail END, " +
        "locked_until = CASE WHEN (CASE WHEN ? - last_fail > ? THEN 1 ELSE fails + 1 END) >= ? THEN ? ELSE locked_until END"
    ).bind(now, now, GLOBAL_WINDOW, now, GLOBAL_WINDOW, now, now, GLOBAL_WINDOW, GLOBAL_LIMIT, now + GLOBAL_WINDOW).run();

    if (delay > 0) return { response: lockedResponse(delay) };
    return { response: Response.json(
        { success: false, error: 'Incorrect PIN.', attemptsLeft: Math.max(0, FREE_ATTEMPTS - n) },
        { status: 401 }) };
}

async function logActivity(env, adminName, action, details) {
    const time = new Date().toLocaleString();
    await env.DB.prepare("INSERT INTO activity_log (time, admin_name, action, details) VALUES (?, ?, ?, ?)")
        .bind(time, adminName, action, details).run();
}
