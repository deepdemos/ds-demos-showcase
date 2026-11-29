INSERT INTO permissions (key, description) VALUES
    ('model.govern', '确认候选与治理模型状态')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_key, permission_key) VALUES
    ('admin', 'model.govern')
ON CONFLICT DO NOTHING;
