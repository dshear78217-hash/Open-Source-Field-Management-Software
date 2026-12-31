-- v40.31.0: Evaporative Cooler Installation Checklist (template 12) has 13 items in FSM; WEX has 15.
-- Add the 2 missing WEX items at the end, matching WEX order. Add-only: no existing item, answer or status changes.
INSERT INTO checklist_items (checklist_id, position, label, item_type, required, active)
SELECT 12, 13, 'Equipment Information', 'checkbox', 0, 1
WHERE EXISTS (SELECT 1 FROM checklists WHERE id=12 AND name='Evaporative Cooler Installation Checklist')
  AND NOT EXISTS (SELECT 1 FROM checklist_items WHERE checklist_id=12 AND label='Equipment Information');
INSERT INTO checklist_items (checklist_id, position, label, item_type, required, active, options)
SELECT 12, 14, 'Before and After Pictures', 'dropdown', 0, 1, '["Entered in Attachments"]'
WHERE EXISTS (SELECT 1 FROM checklists WHERE id=12 AND name='Evaporative Cooler Installation Checklist')
  AND NOT EXISTS (SELECT 1 FROM checklist_items WHERE checklist_id=12 AND label='Before and After Pictures');
-- Keep the legacy label list on the template in step with its active items.
UPDATE checklists SET items=(SELECT json_group_array(label) FROM (SELECT label FROM checklist_items WHERE checklist_id=12 AND active=1 ORDER BY position, id))
WHERE id=12 AND name='Evaporative Cooler Installation Checklist';
