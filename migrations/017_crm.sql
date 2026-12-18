-- 015/016 belong to the separate Lead Radar transport. Never drop permissions on rollback.
CREATE TABLE crm_contacts (
  owner_id bigint NOT NULL, id uuid NOT NULL, profile text NOT NULL,
  keys text[] NOT NULL, batches uuid[] NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,id)
);
CREATE INDEX crm_contact_keys ON crm_contacts USING gin(keys);
CREATE TABLE crm_batches (
  owner_id bigint NOT NULL, batch uuid NOT NULL, part integer NOT NULL,
  digest text NOT NULL, report jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,batch,part)
);
CREATE TABLE crm_runs (
  owner_id bigint NOT NULL, broadcast_id bigint NOT NULL, request_id uuid NOT NULL,
  digest text NOT NULL, approved text NOT NULL, is_test boolean NOT NULL,
  stopped boolean NOT NULL DEFAULT false, paused boolean NOT NULL DEFAULT false,
  PRIMARY KEY(owner_id,broadcast_id), UNIQUE(owner_id,request_id)
);
CREATE TABLE crm_templates (
  owner_id bigint NOT NULL, id uuid NOT NULL, body text NOT NULL,
  PRIMARY KEY(owner_id,id)
);
ALTER TABLE crm_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_templates ENABLE ROW LEVEL SECURITY;
CREATE TABLE crm_stops(owner_id bigint PRIMARY KEY, stopped_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE crm_stops ENABLE ROW LEVEL SECURITY;
CREATE TABLE crm_messages (
  owner_id bigint NOT NULL, broadcast_id bigint NOT NULL, contact_id uuid NOT NULL,
  recipient text NOT NULL, snapshot text NOT NULL,
  PRIMARY KEY(owner_id,broadcast_id,recipient), UNIQUE(owner_id,broadcast_id,contact_id),
  FOREIGN KEY(owner_id,broadcast_id) REFERENCES crm_runs(owner_id,broadcast_id)
);
ALTER TABLE crm_messages ENABLE ROW LEVEL SECURITY;