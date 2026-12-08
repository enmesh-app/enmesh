CREATE UNIQUE INDEX creators_org_id_uidx ON creators (org_id, id);

CREATE TABLE creator_links (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  first_creator_id uuid NOT NULL,
  second_creator_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('manual', 'jev')),
  PRIMARY KEY (org_id, first_creator_id, second_creator_id),
  CONSTRAINT creator_links_ordered_pair CHECK (first_creator_id < second_creator_id),
  FOREIGN KEY (org_id, first_creator_id) REFERENCES creators(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, second_creator_id) REFERENCES creators(org_id, id) ON DELETE CASCADE
);

CREATE INDEX creator_links_second_idx ON creator_links(org_id, second_creator_id);

ALTER TABLE creator_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON creator_links
  USING (org_id = enmesh_current_org_id())
  WITH CHECK (org_id = enmesh_current_org_id());
