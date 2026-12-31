-- Air Handler Installation Checklist (template 3) has 14 items in FSM; WEX has 16.
-- Add the 2 missing WEX items at the end, matching WEX order. Add-only.
INSERT INTO checklist_items (checklist_id, position, label, item_type, required, active)
SELECT 3, 14, 'Equipment Information', 'checkbox', 0, 1
WHERE EXISTS (SELECT 1 FROM checklists WHERE id=3 AND name='Air Handler Installation Checklist')
  AND NOT EXISTS (SELECT 1 FROM checklist_items WHERE checklist_id=3 AND label='Equipment Information');
INSERT INTO checklist_items (checklist_id, position, label, item_type, required, active, options)
SELECT 3, 15, 'Before and After Pictures', 'dropdown', 0, 1, '["Entered in Attachments"]'
WHERE EXISTS (SELECT 1 FROM checklists WHERE id=3 AND name='Air Handler Installation Checklist')
  AND NOT EXISTS (SELECT 1 FROM checklist_items WHERE checklist_id=3 AND label='Before and After Pictures');
UPDATE checklists SET items=(SELECT json_group_array(label) FROM (SELECT label FROM checklist_items WHERE checklist_id=3 AND active=1 ORDER BY position, id))
WHERE id=3 AND name='Air Handler Installation Checklist';
