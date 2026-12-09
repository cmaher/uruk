-- Web UI settings shared by every browser (e.g. the daisyUI theme), one row
-- per key. Values are validated by the API before they are stored.

CREATE TABLE ui_setting (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
