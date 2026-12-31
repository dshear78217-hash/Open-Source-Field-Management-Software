-- Compressor Installation Checklist (template 5) has 12 items in FSM; WEX has 14.
-- Add the 2 missing WEX items at the end, matching WEX order. Add-only.
INSERT INTO checklist_items (checklist_id, position, label, item_type, required, active)
SELECT 5, 12, 'Equipment Information', 'checkbox', 0, 1
WHERE EXISTS (SELECT 1 FROM checklists WHERE id=5 AND name='Compressor Installation Checklist')
  AND NOT EXISTS (SELECT 1 FROM checklist_items WHERE checklist_id=5 AND label='Equipment Information');
INSERT INTO checklist_items (checklist_id, position, label, item_type, required, active, options)
SELECT 5, 13, 'Before and After Pictures', 'dropdown', 0, 1, '["Entered in Attachments"]'
WHERE EXISTS (SELECT 1 FROM checklists WHERE id=5 AND name='Compressor Installation Checklist')
  AND NOT EXISTS (SELECT 1 FROM checklist_items WHERE checklist_id=5 AND label='Before and After Pictures');
UPDATE checklists SET items=(SELECT json_group_array(label) FROM (SELECT label FROM checklist_items WHERE checklist_id=5 AND active=1 ORDER BY position, id))
WHERE id=5 AND name='Compressor Installation Checklist';
