
CREATE TABLE IF NOT EXISTS inventory (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    gender TEXT NOT NULL,
    size TEXT NOT NULL,
    qty INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    cadet_name TEXT NOT NULL,
    flight TEXT NOT NULL,
    cadet_id TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_items (
    order_id TEXT,
    inv_id TEXT,
    title TEXT,
    category TEXT,
    gender TEXT,
    size TEXT,
    qty INTEGER,
    FOREIGN KEY(order_id) REFERENCES orders(id)
);

CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time TEXT NOT NULL,
    admin_name TEXT NOT NULL,
    action TEXT NOT NULL,
    details TEXT NOT NULL
);
