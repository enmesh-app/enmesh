CREATE TABLE hardware_stock (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  on_hand integer NOT NULL CHECK (on_hand >= 0),
  revision integer NOT NULL DEFAULT 1,
  UNIQUE (org_id, id)
);
CREATE UNIQUE INDEX hardware_stock_name ON hardware_stock(org_id, lower(name));

CREATE TABLE hardware_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  position bigint GENERATED ALWAYS AS IDENTITY,
  org_id uuid NOT NULL,
  stock_id uuid NOT NULL,
  model_set_id uuid NOT NULL,
  build_id uuid NOT NULL,
  requirement_id uuid NOT NULL,
  item text NOT NULL,
  requested integer NOT NULL CHECK (requested > 0),
  FOREIGN KEY (org_id, stock_id) REFERENCES hardware_stock(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, model_set_id, build_id) REFERENCES named_builds(org_id, model_set_id, id) ON DELETE CASCADE,
  CONSTRAINT hardware_request_item UNIQUE (org_id, model_set_id, build_id, requirement_id)
);
CREATE INDEX hardware_requests_order ON hardware_requests(org_id, stock_id, position);

-- Keep the event snapshot after the build or its project goes away.
CREATE TABLE hardware_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id text NOT NULL,
  actor text NOT NULL,
  event jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX hardware_events_org ON hardware_events(org_id, id);

ALTER TABLE hardware_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE hardware_stock FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hardware_stock
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
ALTER TABLE hardware_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE hardware_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hardware_requests
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
ALTER TABLE hardware_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE hardware_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hardware_events
  USING (org_id = enmesh_current_org_id()) WITH CHECK (org_id = enmesh_current_org_id());
