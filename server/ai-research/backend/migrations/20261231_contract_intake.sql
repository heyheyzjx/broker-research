-- Existing installations only. Fresh installations use Base.metadata.
CREATE TABLE IF NOT EXISTS contract_intake (
    digest VARCHAR(64) PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    media VARCHAR(8) NOT NULL,
    original BYTEA NOT NULL,
    uploader INTEGER NOT NULL,
    created TIMESTAMP NOT NULL,
    legal VARCHAR(80) NOT NULL,
    kind VARCHAR(20) NOT NULL,
    version VARCHAR(80) NOT NULL,
    effective DATE,
    note VARCHAR(300) NOT NULL,
    analysis JSON NOT NULL,
    count INTEGER NOT NULL,
    reviewer INTEGER,
    revision INTEGER NOT NULL
);
