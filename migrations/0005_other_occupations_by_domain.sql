PRAGMA foreign_keys = ON;

INSERT INTO taxonomy_category (id, kind, parent_id, code, label, sort_order) VALUES
  ('occupation_product_other', 'occupation', 'domain_product', 'other_product', 'Autre', 999),
  ('occupation_project_other', 'occupation', 'domain_project', 'other_project', 'Autre', 999),
  ('occupation_software_other', 'occupation', 'domain_software', 'other_software', 'Autre', 999),
  ('occupation_data_ai_other', 'occupation', 'domain_data_ai', 'other_data_ai', 'Autre', 999),
  ('occupation_infra_ops_other', 'occupation', 'domain_infra_ops', 'other_infra_ops', 'Autre', 999),
  ('occupation_cyber_other', 'occupation', 'domain_cyber', 'other_cyber', 'Autre', 999),
  ('occupation_consulting_other', 'occupation', 'domain_consulting', 'other_consulting', 'Autre', 999),
  ('occupation_research_other', 'occupation', 'domain_research', 'other_research', 'Autre', 999),
  ('occupation_sales_other', 'occupation', 'domain_sales', 'other_sales', 'Autre', 999);
