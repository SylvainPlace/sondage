CREATE TABLE auth_rate_limit (
    limiter_key TEXT NOT NULL,
    window_started_at TEXT NOT NULL,
    request_count INTEGER NOT NULL DEFAULT 1 CHECK (request_count > 0),
    PRIMARY KEY (limiter_key, window_started_at)
);

CREATE INDEX idx_auth_rate_limit_window
    ON auth_rate_limit (window_started_at);
