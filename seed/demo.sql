-- DEMO DATA ONLY. All names, phones, emails and addresses are fake. Do not load into production.
-- Dates are relative to "today" in Arizona (UTC-7).
INSERT INTO trucks (id,name,vehicle_no,plate) VALUES
 (1,'Truck 1','DEMO-01','FAKE001'),(2,'Truck 2','DEMO-02','FAKE002'),(3,'Truck 3','DEMO-03','FAKE003'),
 (4,'Truck 4','DEMO-04','FAKE004'),(5,'Truck 5','DEMO-05','FAKE005'),(6,'Truck 6','DEMO-06','FAKE006');
INSERT INTO users (id,email,name,role,phone,truck_id,skills) VALUES
 (1,'office@example.com','Demo Office','admin','555-555-0100',NULL,NULL),
 (2,'alex.tech@example.com','Alex Rivera (demo)','tech','555-555-0101',1,'repair,maintenance,swamp_cooler,emergency'),
 (3,'sam.tech@example.com','Sam Ortiz (demo)','tech','555-555-0102',2,'repair,maintenance,install,emergency,commercial'),
 (4,'jordan.tech@example.com','Jordan Lee (demo)','tech','555-555-0103',3,'repair,maintenance,commercial'),
 (5,'casey.tech@example.com','Casey Nguyen (demo)','tech','555-555-0104',4,'water_heater,repair,maintenance'),
 (6,'riley.tech@example.com','Riley Brooks (demo)','tech','555-555-0105',5,'install,maintenance,swamp_cooler');
INSERT INTO customers (id,name,phone,email,notes) VALUES
 (1,'Demo – Maria Sandoval','555-555-0141','maria@example.com','Prefers text. Dog in yard.'),
 (2,'Demo – Desert Bloom Dental (commercial)','555-555-0142','frontdesk@example.com','After-hours access via side door.'),
 (3,'Demo – Tom & Linda Hart','555-555-0143','hart@example.com',NULL),
 (4,'Demo – Rosa Delgado','555-555-0144',NULL,'Elderly; call 30 min ahead.'),
 (5,'Demo – Saguaro Ridge Apartments','555-555-0145','mgr@example.com','Manager on site 8-4.'),
 (6,'Demo – Kevin Patel','555-555-0146','kevin@example.com',NULL),
 (7,'Demo – Wendy Cho','555-555-0147',NULL,NULL),
 (8,'Demo – Old Pueblo Bakery (commercial)','555-555-0148','owner@example.com','Walk-in cooler is not ours.'),
 (9,'Demo – Priya Raman','555-555-0149','priya@example.com',NULL),
 (10,'Demo – Sunrise Property Management (billing contact)','555-555-0150','pm@example.com','Property manager; tenants call separately.');
INSERT INTO locations (id,customer_id,label,address,city,zip,lat,lng) VALUES
 (1,1,'Home','100 E Demo St','Tucson','85705',32.2730,-110.9690),
 (2,2,'Office','200 N Sample Ave','Tucson','85716',32.2410,-110.9210),
 (3,3,'Home','300 W Fake Rd','Oro Valley','85737',32.3920,-110.9660),
 (4,4,'Home','400 S Example Way','Tucson','85713',32.1870,-110.9880),
 (5,5,'Bldg A','500 E Placeholder Blvd','Tucson','85711',32.2210,-110.8820),
 (6,6,'Home','600 N Test Dr','Marana','85743',32.3370,-111.0790),
 (7,7,'Home','700 E Mock Ln','Tucson','85718',32.3080,-110.9150),
 (8,8,'Shop','800 S Dummy Ave','Tucson','85701',32.2180,-110.9700),
 (9,9,'Home','900 W Pretend Ct','Tucson','85745',32.2650,-111.0150),
 (10,10,'Unit 4B','1000 N Sample Villas #4B','Tucson','85719',32.2880,-110.9500);
INSERT INTO equipment (location_id,unit_type,brand,model,serial,install_date) VALUES
 (1,'Heat pump','Daikin','DZ14SA0361','DEMO-SN-1001','2016-05-12'),
 (1,'Air handler','Daikin','MBVC3600','DEMO-SN-1002','2016-05-12'),
 (2,'Packaged rooftop unit','Goodman','GPC1360H41','DEMO-SN-2001','2012-07-01'),
 (2,'Packaged rooftop unit','Goodman','GPC1348H41','DEMO-SN-2002','2012-07-01'),
 (3,'Split A/C','Goodman','GSX140481','DEMO-SN-3001','2019-04-20'),
 (3,'Gas furnace','Goodman','GMVC961005CN','DEMO-SN-3002','2019-04-20'),
 (4,'Swamp cooler','Phoenix Manufacturing','PMI-4800','DEMO-SN-4001','2010-03-15'),
 (5,'Mini-split','Daikin','FTX18','DEMO-SN-5001','2021-06-02'),
 (6,'Water heater','Rheem','PROG50','DEMO-SN-6001','2014-11-30'),
 (7,'Heat pump','Goodman','GSZ140361','DEMO-SN-7001','2008-08-08'),
 (8,'Split A/C','Daikin','DX16SA0601','DEMO-SN-8001','2018-02-14');
INSERT INTO agreements (id,customer_id,location_id,plan_name,visits_per_year,price,start_date,next_visit_due) VALUES
 (1,1,1,'Comfort Club (demo plan)',2,180,date('now','-7 hours','-200 days'),date('now','-7 hours','-3 days')),
 (2,2,2,'Commercial PM (demo plan)',4,1200,date('now','-7 hours','-400 days'),date('now','-7 hours','+5 days')),
 (3,3,3,'Comfort Club (demo plan)',2,180,date('now','-7 hours','-100 days'),date('now','-7 hours','+21 days')),
 (4,7,7,'Comfort Club (demo plan)',2,180,date('now','-7 hours','-300 days'),date('now','-7 hours','+45 days'));
-- Today's jobs (Arizona local). status = TECH status: idle | en_route | at_job | complete
INSERT INTO jobs (id,customer_id,location_id,type,priority,status,summary,scheduled_start,scheduled_end,tech_id,truck_id,agreement_id,label,confirmed,actual_start,actual_end,tenant_name,tenant_phone) VALUES
 (1,1,1,'maintenance','normal','complete','Fall heat pump tune-up',date('now','-7 hours')||'T08:00',date('now','-7 hours')||'T09:30',2,1,1,'MAINTENANCE',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-4 hours'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-2 hours','-20 minutes'),NULL,NULL),
 (2,3,3,'repair','high','at_job','No heat, furnace short-cycling',date('now','-7 hours')||'T09:00',date('now','-7 hours')||'T11:00',3,2,NULL,'SERVICE CALL',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-90 minutes'),NULL,NULL,NULL),
 (3,2,2,'repair','normal','en_route','RTU #2 noisy blower motor',date('now','-7 hours')||'T10:00',date('now','-7 hours')||'T12:00',4,3,NULL,'SERVICE CALL',0,strftime('%Y-%m-%dT%H:%M:%SZ','now','-15 minutes'),NULL,NULL,NULL),
 (4,4,4,'swamp_cooler','normal','idle','Winterize swamp cooler, drain and cover',date('now','-7 hours')||'T11:00',date('now','-7 hours')||'T12:00',2,1,NULL,'SWAMP COOLER',1,NULL,NULL,NULL,NULL),
 (5,6,6,'water_heater','normal','idle','Replace 50 gal water heater (quote approved)',date('now','-7 hours')||'T13:00',date('now','-7 hours')||'T16:00',5,4,NULL,'INSTALL',1,NULL,NULL,NULL,NULL),
 (6,5,5,'install','normal','idle','Install new mini-split, unit 12',date('now','-7 hours')||'T08:30',date('now','-7 hours')||'T15:00',6,5,NULL,'INSTALL',1,NULL,NULL,NULL,NULL),
 (7,8,8,'emergency','emergency','idle','A/C down, kitchen 95°F',date('now','-7 hours')||'T14:00',date('now','-7 hours')||'T16:00',NULL,NULL,NULL,'EMERGENCY SERVICE CALL',0,NULL,NULL,NULL,NULL),
 (8,7,7,'maintenance','normal','idle','Heat check (agreement visit)',date('now','-7 hours')||'T15:00',date('now','-7 hours')||'T16:30',2,1,4,'MAINTENANCE',0,NULL,NULL,NULL,NULL),
 (9,3,3,'repair','normal','idle','Follow-up: replace inducer motor',date('now','-7 hours','+1 day')||'T09:00',date('now','-7 hours','+1 day')||'T11:00',3,2,NULL,'SERVICE CALL',0,NULL,NULL,NULL,NULL),
 -- Work queue: service requests that have no date/tech yet
 (10,9,9,'repair','normal','idle','A/C running but not cooling',NULL,NULL,NULL,NULL,NULL,'SERVICE CALL',0,NULL,NULL,NULL,NULL),
 (11,10,10,'install','normal','idle','Quote: replace 3-ton split system (tenant unit 4B)',NULL,NULL,NULL,NULL,NULL,'PROPOSAL',0,NULL,NULL,'Demo – Dana Whitfield (tenant)','555-555-0188');
INSERT INTO job_events (job_id,status,note,source,user_id,at,lat,lng,accuracy_m) VALUES
 (1,'idle','Appointment created','office',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-2 days'),NULL,NULL,NULL),
 (1,'en_route',NULL,'tech',2,strftime('%Y-%m-%dT%H:%M:%SZ','now','-4 hours'),32.25,-110.95,12),
 (1,'at_job',NULL,'tech',2,strftime('%Y-%m-%dT%H:%M:%SZ','now','-3 hours','-35 minutes'),32.2731,-110.9689,8),
 (1,'complete','Replaced filter, cleaned coil, all good.','tech',2,strftime('%Y-%m-%dT%H:%M:%SZ','now','-2 hours','-20 minutes'),32.2731,-110.9689,9),
 (2,'idle','Appointment created','office',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 days'),NULL,NULL,NULL),
 (2,'en_route',NULL,'tech',3,strftime('%Y-%m-%dT%H:%M:%SZ','now','-90 minutes'),32.33,-110.97,15),
 (2,'at_job',NULL,'tech',3,strftime('%Y-%m-%dT%H:%M:%SZ','now','-60 minutes'),32.3921,-110.9661,7),
 (3,'idle','Appointment created','office',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 days'),NULL,NULL,NULL),
 (3,'en_route',NULL,'tech',4,strftime('%Y-%m-%dT%H:%M:%SZ','now','-15 minutes'),32.22,-110.96,20),
 (10,'idle','Service request created by user:office@example.com','office',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 minutes'),NULL,NULL,NULL),
 (11,'idle','Service request created by user:office@example.com','office',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-50 minutes'),NULL,NULL,NULL);
INSERT INTO notes (customer_id,location_id,job_id,type,body,flagged,created_by,created_at) VALUES
 (1,1,NULL,'customer','Dog in yard. Gate code 1234 (DEMO). Prefers text.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-200 days')),
 (3,3,NULL,'customer','Lockbox on side gate, code 0000 (DEMO).',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-100 days')),
 (2,2,NULL,'customer','After-hours access via side door. Rooftop ladder is in the back lot.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-400 days')),
 (3,3,2,'initial_call','Customer says furnace starts then shuts off after 2 minutes. Window 9-11.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 days')),
 (3,3,2,'job','Flame sensor looked dirty; cleaned. Inducer motor is noisy, may need replacing.',1,'user:alex.tech@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-40 minutes')),
 (2,2,3,'initial_call','Loud blower in RTU 2. Front desk will let tech in.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 days')),
 (9,9,10,'initial_call','Unit runs but blows warm air since last night. Call before arriving.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 minutes')),
 (10,10,11,'initial_call','Landlord wants a replacement quote. Tenant Dana is home after 4 PM.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-50 minutes')),
 (3,3,9,'initial_call','Return visit to install the new inducer motor after parts arrive.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-20 minutes'));
INSERT INTO flags (job_id,type,assignee_id,due_date,complete,note,created_by) VALUES
 (2,'Part Order',3,date('now','-7 hours'),0,'Inducer motor for Goodman GMVC961005CN, serial DEMO-SN-3002. Entered by AI.','user:office@example.com');
INSERT INTO documents (id,kind,number,job_id,customer_id,status,tax_rate,notes) VALUES
 (1,'invoice','I-31401-1',1,1,'draft',0,'Demo invoice. Tax rate left at 0%, office to set. Tested unit function, no other issues at this time. Entered by AI.'),
 (2,'estimate','P-31405-1',5,6,'accepted',0,'Demo proposal.');
INSERT INTO price_book (id,name,kind,regular_price,lower_price,note) VALUES
 (1,'Service Call/Diagnostic','service',105,99.75,'Lower price is about 5% less: maintenance-plan customers and cash payers only. Checks pay regular; cards +5%.'),
 (2,'Condensation Cleanout T1','service',105,99.75,'Use when the tech says "clean out".'),
 (3,'Standard Service/Repair T1','service',105,99.75,'T2 or T3 only if the tech says.'),
 (4,'Standard Service/Repair T2','service',NULL,NULL,'PLACEHOLDER: price unknown, office must set.'),
 (5,'Standard Service/Repair T3','service',NULL,NULL,'PLACEHOLDER: price unknown, office must set.'),
 (6,'Wiring Repair T1','service',105,99.75,NULL),
 (7,'Fall Gas Split System Inspection','checklist',NULL,NULL,'Checklist for winter gas split heat inspections. PLACEHOLDER: price unknown.'),
 (8,'Capacitor (part, price from receipt)','part',0,0,'$0 book item: type the price. Markup: receipt +25% ($1-$500) or +20%.'),
 (9,'Contactor (part, price from receipt)','part',0,0,'$0 book item.'),
 (10,'Condensate float switch (part, price from receipt)','part',0,0,'$0 book item.'),
 (11,'Part - generic (price from receipt)','part',0,0,'$0 book item for any other part.');
INSERT INTO line_items (document_id,description,qty,unit_price,taxable,price_book_id,price_tier) VALUES
 (1,'Service Call/Diagnostic',1,105,1,1,'regular'),
 (1,'Condensation Cleanout T1',1,105,1,2,'regular'),
 (2,'50 gal gas water heater, installed (demo price)',1,1850,1,NULL,'custom'),
 (2,'Haul away old tank (demo price)',1,75,0,NULL,'custom');

-- ===== Workflow brief additions (all names/phones fake) =====
UPDATE price_book SET sku='SVC-CALL', aliases='ser,service call,diag,diagnostic,service' WHERE id=1;
UPDATE price_book SET sku='SVC-COND-T1', aliases='cond,clean out,cleanout,condensation,drain', labor_tier='T1' WHERE id=2;
UPDATE price_book SET sku='SVC-STD-T1', aliases='std,repair,t1', labor_tier='T1' WHERE id=3;
UPDATE price_book SET sku='SVC-STD-T2', aliases='t2,tier 2', labor_tier='T2', rule='only_if_tech_says' WHERE id=4;
UPDATE price_book SET sku='SVC-STD-T3', aliases='t3,tier 3', labor_tier='T3', rule='only_if_tech_says' WHERE id=5;
UPDATE price_book SET sku='SVC-WIRE-T1', aliases='wire,wiring', labor_tier='T1' WHERE id=6;
UPDATE price_book SET sku='CHK-FALL-GAS', aliases='fall gas,gas split,heat inspection,winter inspection' WHERE id=7;
UPDATE price_book SET sku='PART-CAP', aliases='cap,capacitor' WHERE id=8;
UPDATE price_book SET sku='PART-CONT', aliases='contactor' WHERE id=9;
UPDATE price_book SET sku='PART-FLOAT', aliases='float,float switch' WHERE id=10;
UPDATE price_book SET sku='PART-GEN', aliases='part,parts,misc part' WHERE id=11;
INSERT INTO price_book (id,name,kind,regular_price,lower_price,note,sku,aliases,labor_tier) VALUES
 (12,'Seasonal System Checkup','service',105,99.75,'Quantity 2 for two systems ($210). Lower price: maintenance-plan and cash only.','SVC-CHECKUP','checkup,system checkup,seasonal,tune up,tune-up,maintenance visit',NULL);
INSERT INTO checklists (id,name,applies_to_types,items) VALUES
 (1,'Fall Gas Split System Inspection','maintenance','["Replace or check air filter","Inspect heat exchanger","Check gas pressure and burner flame","Test ignition and flame sensor","Inspect flue and venting","Test for carbon monoxide at the supply and flue","Check blower motor, wheel and capacitor","Test thermostat and safety limits","Check condensate drain and trap","Check electrical connections and wiring","Note equipment model/serial and findings"]');
INSERT INTO job_checklists (job_id,checklist_id) VALUES (1,1),(8,1);

INSERT INTO customers (id,name,phone,email,notes) VALUES
 (11,'Demo – K9 Design Studio (commercial)','555-555-0151','office@k9-demo.example','Two older rooftop and split systems.'),
 (12,'Demo – Sample Property Group (property manager)','555-555-0152','dispatch@sample-demo.example','Bill the property manager; tenants schedule access.'),
 (13,'Demo – Biggs Residence','555-555-0153',NULL,'Home line only on file.'),
 (14,'Demo – Northco Realty (property manager)','555-555-0154','ops@northco-demo.example','Bill Northco; call the on-site contact for access.');
INSERT INTO locations (id,customer_id,label,address,city,zip,lat,lng,gate_code) VALUES
 (11,11,'Studio','700 E Fakeway Blvd','Tucson','85719',32.2451,-110.9420,NULL),
 (12,12,'Unit 214','800 N Placeholder Ct #214','Tucson','85712',32.2540,-110.9020,'Gate 2290# (DEMO)'),
 (13,13,'Home','900 W Sample Ln','Tucson','85745',32.2610,-111.0320,NULL),
 (14,14,'Oak Court Apts #7','1000 S Demo Oak Ct #7','Tucson','85710',32.1990,-110.8630,NULL);
INSERT INTO jobs (id,customer_id,location_id,type,priority,status,summary,scheduled_start,scheduled_end,tech_id,truck_id,label,confirmed,access_code,access_notes) VALUES
 (12,11,11,'maintenance','normal','idle','Seasonal system checkup x2 (older Rheem has no data tag)',date('now','-7 hours')||'T10:00',date('now','-7 hours')||'T12:30',6,5,'SYSTEM CHECKUP',1,NULL,'Front desk buzzes you in.'),
 (13,12,12,'repair','normal','idle','Service call: AC not cooling in unit 214',date('now','-7 hours')||'T12:30',date('now','-7 hours')||'T14:00',4,3,'SERVICE CALL',1,'Lockbox 4417 (DEMO), gate 2290#','Lockbox is on the stair rail. Tenant works nights, knock.'),
 (14,13,13,'install','normal','idle','System switchover (heat pump to gas split)',date('now','-7 hours')||'T14:00',date('now','-7 hours')||'T15:30',4,3,'SYSTEM SWITCHOVER',1,NULL,NULL),
 (15,14,14,'repair','normal','idle','No cooling, apartment 7 (property manager request)',NULL,NULL,NULL,NULL,'SERVICE CALL',0,'Combo 0719 (DEMO)','Office has the key if the lockbox is empty.');
INSERT INTO job_events (job_id,status,note,source,user_id,at) VALUES
 (12,'idle','Appointment created','office',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-2 days')),
 (13,'idle','Appointment created','office',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 days')),
 (14,'idle','Appointment created','office',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-3 hours')),
 (15,'idle','Service request created by user:office@example.com','office',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-20 minutes'));
INSERT INTO job_checklists (job_id,checklist_id) VALUES (12,1);
INSERT INTO contacts (customer_id,location_id,job_id,role,name,phone,email,notes) VALUES
 (11,11,12,'on_site','Demo – Front Desk (J2)','555-555-0161',NULL,'Opens the door'),
 (12,12,13,'tenant','Demo – Dana Whitfield (tenant)','555-555-0188',NULL,'Works nights; text first'),
 (12,12,13,'property_manager','Demo – Pat Ellison (Sample PM)','555-555-0162','pat@sample-demo.example','Approves charges over $300'),
 (13,13,14,'spouse','Demo – Christina Biggs',NULL,NULL,'NO NUMBER ON FILE: ask William'),
 (13,13,14,'customer','Demo – William (Bill) Biggs','555-555-0163',NULL,'Cell'),
 (14,14,15,'property_manager','Demo – Morgan Reyes (Northco PM)','555-555-0164','morgan@northco-demo.example',NULL),
 (14,14,15,'tenant','Demo – Lee Tran (tenant, apt 7)','555-555-0165',NULL,'Home after 5 PM'),
 (10,10,11,'tenant','Demo – Dana Whitfield (tenant)','555-555-0188',NULL,'Unit 4B'),
 (5,5,6,'on_site','Demo – Site Manager (Saguaro Ridge)','555-555-0166',NULL,'On site 8-4');
INSERT INTO notes (customer_id,location_id,job_id,type,body,flagged,created_by) VALUES
 (11,11,12,'initial_call','Seasonal checkups on both systems. Older Rheem may have a bad inducer motor. Window 10 to 12:30.',0,'user:office@example.com'),
 (12,12,13,'initial_call','Tenant Dana (555-555-0188) says AC runs but is warm. PM Pat approves up to $300. Lockbox 4417.',0,'user:office@example.com'),
 (13,13,14,'initial_call','Switchover from heat pump to gas split. Call William; Christina has no number on file.',0,'user:office@example.com'),
 (14,14,15,'initial_call','Northco PM Morgan asks for same-day if possible. Tenant Lee home after 5.',0,'user:office@example.com');
INSERT INTO chat_threads (id,title) VALUES (1,'Dispatch (office + techs)'),(2,'Sam and Alex'),(3,'Shop announcements');
INSERT INTO chat_members (thread_id,user_id) VALUES (1,1),(1,2),(1,3),(1,4),(1,5),(1,6),(2,1),(2,2),(3,1),(3,2),(3,3),(3,4),(3,5),(3,6);
INSERT INTO chat_messages (thread_id,sender_type,sender_user_id,sender_name,body,status,approved_by,sent_at) VALUES
 (2,'user',1,'Demo Office','Alex, the Northco call may be same-day. Can you take it after the Hart job?','sent','office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-40 minutes')),
 (2,'user',2,'Alex Rivera (demo)','Yes, I can be there by 2.','sent','alex.tech@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-35 minutes')),
 (3,'user',1,'Demo Office','Reminder: fall gas split inspections start Monday.','sent','office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 days'));
INSERT INTO time_punches (user_id,type,at,lat,lng,at_shop,source) VALUES
 (2,'in',strftime('%Y-%m-%dT%H:%M:%SZ','now','-5 hours'),32.2541,-110.9441,1,'app'),
 (3,'in',strftime('%Y-%m-%dT%H:%M:%SZ','now','-5 hours','-10 minutes'),32.2539,-110.9439,1,'app');
-- Finalized + paid invoices so the QuickBooks export has something real to show (drafts are never exported)
INSERT INTO documents (id,kind,number,job_id,customer_id,status,tax_rate,notes,pay_method,finalized_at) VALUES
 (3,'invoice','I-31404-1',4,4,'final',8.7,'Drained and covered swamp cooler. Entered By Work Flow.','check',strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 days')),
 (4,'invoice','I-31408-1',8,7,'paid',0,'Heat check done, no issues. Entered By Work Flow.','cash',strftime('%Y-%m-%dT%H:%M:%SZ','now','-3 days'));
INSERT INTO line_items (document_id,description,qty,unit_price,taxable,price_book_id,price_tier) VALUES
 (3,'Seasonal System Checkup',1,105,1,12,'regular'),
 (3,'Standard Service/Repair T1',1,105,1,3,'regular'),
 (4,'Seasonal System Checkup',1,99.75,1,12,'lower');
INSERT INTO payments (document_id,customer_id,amount,method,reference,paid_at,recorded_by) VALUES (4,7,99.75,'cash',NULL,date('now','-7 hours','-2 days'),'user:office@example.com');

-- ===== Service queue demo: windows, durations, an unassigned appointment, and a customer with two open requests =====
UPDATE jobs SET requested_window='Today 9-11 AM', duration_min=90 WHERE id=10;
UPDATE jobs SET requested_window='After 4 PM (tenant home)', duration_min=60 WHERE id=11;
UPDATE jobs SET requested_window='Same day if possible', duration_min=90 WHERE id=15;
UPDATE jobs SET requested_window='ASAP', duration_min=120 WHERE id=7;
INSERT INTO jobs (id,customer_id,location_id,type,priority,status,summary,scheduled_start,scheduled_end,tech_id,truck_id,label,confirmed,requested_window,duration_min) VALUES
 (16,2,2,'maintenance','normal','idle','Seasonal system checkup, 2 rooftop units (no tech picked yet)',date('now','-7 hours','+1 day')||'T09:00',date('now','-7 hours','+1 day')||'T10:30',NULL,NULL,'SYSTEM CHECKUP',0,'Tomorrow morning',90),
 (17,12,12,'install','normal','idle','Quote: replace condenser, unit 214',NULL,NULL,NULL,NULL,'PROPOSAL',0,'This week',60);
INSERT INTO job_events (job_id,status,note,source,user_id,at) VALUES
 (16,'idle','Appointment created (no tech yet)','office',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 minutes')),
 (17,'idle','Service request created by user:office@example.com','office',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-10 minutes'));
INSERT INTO job_checklists (job_id,checklist_id) VALUES (16,1);

-- ===== Deep customer profiles demo data (all fake) =====
UPDATE customers SET customer_type='residential', tags='Plan member,Dog in yard,Prefers text', preferred_payment='check', preferred_contact='text', customer_since='2016-05-12', custom_fields='{"Referred by":"Neighbor (Hart)","Thermostat":"Ecobee, wifi"}' WHERE id=1;
UPDATE customers SET customer_type='commercial', tags='Contract,After-hours,PO required', preferred_payment='card', preferred_contact='call', customer_since='2012-07-01', alert_note='After-hours access via side door only. Call the office manager before 8 AM.', custom_fields='{"Business hours":"Mon-Fri 8-5","PO required":"Yes","Insurance cert":"On file"}' WHERE id=2;
UPDATE customers SET customer_type='residential', tags='Plan member,Oro Valley', preferred_payment='cash', preferred_contact='call', customer_since='2019-04-20' WHERE id=3;
UPDATE customers SET customer_type='residential', tags='Senior,Call ahead', preferred_payment='check', preferred_contact='call', customer_since='2010-03-15', alert_note='Call 30 minutes before arriving. Hard of hearing: let it ring.' WHERE id=4;
UPDATE customers SET customer_type='commercial', tags='Apartments,Multi-building', preferred_payment='check', preferred_contact='call', customer_since='2021-06-02' WHERE id=5;
UPDATE customers SET customer_type='residential', tags='New 2026', preferred_payment='card', preferred_contact='text', customer_since='2026-02-10' WHERE id=6;
UPDATE customers SET customer_type='residential', tags='Plan member', preferred_payment='cash', preferred_contact='call', customer_since='2008-08-08' WHERE id=7;
UPDATE customers SET customer_type='commercial', tags='Food service,Priority', preferred_payment='card', preferred_contact='call', customer_since='2023-05-01' WHERE id=8;
UPDATE customers SET customer_type='residential', preferred_payment='card', preferred_contact='email', customer_since='2025-09-01' WHERE id=9;
UPDATE customers SET customer_type='property_manager', tags='PM,Net 30', preferred_payment='check', preferred_contact='email', customer_since='2022-01-15' WHERE id=10;
UPDATE customers SET customer_type='commercial', tags='Older systems', preferred_payment='check', preferred_contact='call', customer_since='2024-03-01' WHERE id=11;
UPDATE customers SET customer_type='property_manager', tags='PM,Priority,Net 15,Approves over $300', preferred_payment='check', preferred_contact='email', customer_since='2020-09-01', custom_fields='{"Approval limit":"$300 without a call","Billing email":"ap@sample-demo.example","Vendor #":"V-2290"}' WHERE id=12;
UPDATE customers SET customer_type='residential', tags='Switchover 2026', preferred_payment='check', preferred_contact='call', customer_since='2026-10-01' WHERE id=13;
UPDATE customers SET customer_type='property_manager', tags='PM,Same-day requests', preferred_payment='check', preferred_contact='text', customer_since='2023-02-01' WHERE id=14;
INSERT INTO customers (id,name,phone,email,notes,customer_type,tags,preferred_payment,preferred_contact,managed_by,bill_to_managed,customer_since,custom_fields) VALUES
 (15,'Demo – Ortega Duplex LLC (owner, managed by Sample)','555-555-0171',NULL,'Owner never calls. Everything goes through Sample.','residential','Rental,Owner',NULL,'email',12,1,'2021-01-01','{"Units":"2"}'),
 (16,'Demo – Hendricks Family Trust (owner, managed by Sample)','555-555-0172',NULL,NULL,'residential','Rental,Owner',NULL,'email',12,1,'2022-06-01',NULL),
 (17,'Demo – Palo Verde Townhomes HOA (managed by Sample)','555-555-0173',NULL,'Shared mechanical room behind unit 5.','commercial','HOA,Common areas',NULL,'email',12,1,'2023-08-01',NULL),
 (18,'Demo – Lopez Rental (owner, managed by Sunrise)','555-555-0174',NULL,NULL,'residential','Rental,Owner','check','email',10,1,'2024-01-01',NULL),
 (19,'Demo – Caldwell Condo (owner, managed by Northco)','555-555-0175',NULL,NULL,'residential','Rental,Owner','check','text',14,1,'2024-05-01',NULL),
 (20,'Demo – Hal Brennan','555-555-0176',NULL,'Refused to pay twice.','residential','Do not service','card','call',NULL,0,'2025-03-01',NULL);
UPDATE customers SET do_not_service=1, alert_note='DO NOT SERVICE. Abusive to techs, refused payment twice (March 2026). Office decision only: send to the office.' WHERE id=20;
INSERT INTO locations (id,customer_id,label,address,city,zip,lat,lng,access_code,access_notes,property_type) VALUES
 (30,12,'Unit 3B','800 N Placeholder Ct #3B','Tucson','85712',32.2541,-110.9021,'Lockbox 5521 (DEMO)','Tenant home after 5.','apartment'),
 (31,12,'Clubhouse / boiler room','800 N Placeholder Ct (clubhouse)','Tucson','85712',32.2539,-110.9018,'Key at leasing office','Ask Lena for the mechanical room key.','other'),
 (32,15,'Unit A','1200 E Fictional St Unit A','Tucson','85716',32.2301,-110.9311,'Gate 7788# (DEMO)',NULL,'house'),
 (33,15,'Unit B','1200 E Fictional St Unit B','Tucson','85716',32.2301,-110.9312,'Gate 7788# (DEMO)',NULL,'house'),
 (34,16,'Home','1300 N Imaginary Dr','Tucson','85719',32.2701,-110.9511,'Lockbox 3030 (DEMO)',NULL,'house'),
 (35,17,'Mechanical room','1400 W Notreal Way #5','Tucson','85745',32.2501,-111.0111,'Combo 1-9-0-2 (DEMO)',NULL,'other'),
 (36,18,'Home','1500 S Madeup Rd','Tucson','85706',32.1801,-110.9111,'Lockbox 9911 (DEMO)',NULL,'house'),
 (37,19,'Condo 12','1600 E Faux Blvd #12','Tucson','85712',32.2401,-110.8911,'Front desk',NULL,'apartment'),
 (38,20,'Home','1700 N Nowhere Pl','Tucson','85712',32.2601,-110.9411,NULL,NULL,'house');
UPDATE locations SET access_code=gate_code WHERE gate_code IS NOT NULL AND access_code IS NULL;
UPDATE locations SET access_code='Gate code 1234 (DEMO)', access_notes='Dog in yard: knock first.', property_type='house' WHERE id=1;
UPDATE locations SET access_notes='Side door after hours; rooftop ladder in the back lot.', property_type='office' WHERE id=2;
UPDATE locations SET access_code='Lockbox 0000 (DEMO)', property_type='house' WHERE id=3;
UPDATE locations SET property_type='apartment' WHERE id IN (5,10,12,14);
-- equipment: richer fields on existing units
UPDATE equipment SET warranty_end='2026-05-12', filter_size='20x25x1', refrigerant='R-410A', tonnage=3 WHERE serial='DEMO-SN-1001';
UPDATE equipment SET warranty_end='2026-05-12', filter_size='20x25x4', refrigerant=NULL, tonnage=3 WHERE serial='DEMO-SN-1002';
UPDATE equipment SET warranty_end='2022-07-01', filter_size='16x25x2', refrigerant='R-410A', tonnage=5 WHERE serial='DEMO-SN-2001';
UPDATE equipment SET warranty_end='2022-07-01', filter_size='16x25x2', refrigerant='R-410A', tonnage=4 WHERE serial='DEMO-SN-2002';
UPDATE equipment SET warranty_end='2029-04-20', filter_size='16x25x1', refrigerant='R-410A', tonnage=4 WHERE serial='DEMO-SN-3001';
UPDATE equipment SET warranty_end='2039-04-20', filter_size='16x25x1', refrigerant=NULL, tonnage=NULL, notes='Lifetime heat exchanger warranty (demo)' WHERE serial='DEMO-SN-3002';
UPDATE equipment SET filter_size='n/a (media pads 12x32)', warranty_end='2012-03-15' WHERE serial='DEMO-SN-4001';
UPDATE equipment SET warranty_end='2031-06-02', refrigerant='R-410A', tonnage=1.5 WHERE serial='DEMO-SN-5001';
UPDATE equipment SET warranty_end='2020-11-30', notes='Anode rod due' WHERE serial='DEMO-SN-6001';
UPDATE equipment SET warranty_end='2018-08-08', filter_size='20x20x1', refrigerant='R-22', tonnage=3, notes='R-22 system: repairs get expensive. Talk replacement.' WHERE serial='DEMO-SN-7001';
INSERT INTO equipment (location_id,unit_type,brand,model,serial,install_date,warranty_end,filter_size,refrigerant,tonnage) VALUES
 (12,'Split A/C','Carrier','24ACC636A003','DEMO-SN-12A','2018-05-10','2028-05-10','16x20x1','R-410A',3),
 (12,'Gas furnace','Carrier','59SC5A060E17','DEMO-SN-12B','2018-05-10','2038-05-10','16x20x1',NULL,NULL),
 (30,'Heat pump','Trane','4TWR4036G1000A','DEMO-SN-30A','2020-09-15','2030-09-15','16x25x1','R-410A',3),
 (31,'Boiler','Lochinvar','KBN-400','DEMO-SN-31A','2011-10-01','2016-10-01',NULL,NULL,NULL),
 (32,'Split A/C','Lennox','ML14XC1-036','DEMO-SN-32A','2009-06-20','2019-06-20','16x25x1','R-410A',3),
 (33,'Mini-split','Mitsubishi','MSZ-GL12NA','DEMO-SN-33A','2024-04-02','2034-04-02','washable','R-410A',1),
 (34,'Heat pump','Rheem','RP1436AJ1NA','DEMO-SN-34A','2015-07-07','2025-07-07','20x25x1','R-410A',3),
 (35,'Packaged rooftop unit','Lennox','LGH036H2B','DEMO-SN-35A','2017-03-03','2022-03-03','20x20x2','R-410A',3),
 (36,'Swamp cooler','Champion','4800','DEMO-SN-36A','2016-04-04','2018-04-04','n/a',NULL,NULL),
 (37,'Split A/C','Goodman','GSX130361','DEMO-SN-37A','2022-08-08','2032-08-08','16x20x1','R-410A',3);
INSERT INTO contacts (customer_id,location_id,job_id,role,name,phone,email,notes,preferred_contact) VALUES
 (1,1,NULL,'customer','Maria Sandoval','555-555-0141','maria@example.com','Text only, she is at work until 5','text'),
 (1,1,NULL,'spouse','Daniel Sandoval','555-555-0177',NULL,'Can let us in','call'),
 (2,2,NULL,'on_site','Dr. Imani (office manager)','555-555-0142','frontdesk@example.com','Open at 7:30','call'),
 (4,4,NULL,'other','Elena Delgado (daughter)','555-555-0178','elena@example.com','Calls ahead for her mom','text'),
 (5,5,NULL,'on_site','Marcus (leasing manager)','555-555-0145','mgr@example.com','On site 8-4','call'),
 (12,NULL,NULL,'billing','Sample AP','555-555-0163','ap@sample-demo.example','Send invoices here. Net 15.','email'),
 (12,30,NULL,'tenant','Marcus Bell (tenant)','555-555-0189','mbell@example.com','Home after 5','text'),
 (12,31,NULL,'on_site','Lena (maintenance super)','555-555-0190',NULL,'Has the clubhouse key','call'),
 (15,32,NULL,'tenant','Priscilla Gomez (tenant, Unit A)','555-555-0191',NULL,NULL,'text'),
 (15,33,NULL,'tenant','Raj Mehta (tenant, Unit B)','555-555-0192','raj@example.com',NULL,'email'),
 (16,34,NULL,'tenant','Claire Dunn (tenant)','555-555-0193',NULL,NULL,'call'),
 (17,35,NULL,'on_site','HOA board: Walt','555-555-0194',NULL,'Mechanical room access','call'),
 (10,NULL,NULL,'property_manager','Sunrise dispatch','555-555-0150','pm@example.com',NULL,'email'),
 (18,36,NULL,'tenant','Kim Lopez-Reyes (tenant)','555-555-0195',NULL,NULL,'text');
-- history: completed jobs (service history per unit), documents, payments, notes, messages, photos
INSERT INTO jobs (id,customer_id,location_id,type,priority,status,job_status,summary,scheduled_start,scheduled_end,tech_id,truck_id,label,actual_start,actual_end,created_at) VALUES
 (18,1,1,'maintenance','normal','complete','closed','Spring tune-up, heat pump + air handler',date('now','-7 hours','-210 days')||'T09:00',date('now','-7 hours','-210 days')||'T10:30',2,1,'SYSTEM CHECKUP',strftime('%Y-%m-%dT%H:%M:%SZ','now','-210 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-210 days','+90 minutes'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-215 days')),
 (19,1,1,'repair','high','complete','closed','Replaced failed run capacitor',date('now','-7 hours','-420 days')||'T13:00',date('now','-7 hours','-420 days')||'T14:00',3,2,'SERVICE CALL',strftime('%Y-%m-%dT%H:%M:%SZ','now','-420 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-420 days','+60 minutes'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-421 days')),
 (20,2,2,'repair','normal','complete','closed','Rooftop #1 belt and contactor',date('now','-7 hours','-130 days')||'T08:00',date('now','-7 hours','-130 days')||'T10:00',4,3,'SERVICE CALL',strftime('%Y-%m-%dT%H:%M:%SZ','now','-130 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-130 days','+120 minutes'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-131 days')),
 (21,7,7,'repair','high','complete','closed','No cooling: R-22 leak found, recharged (quoted replacement)',date('now','-7 hours','-60 days')||'T09:00',date('now','-7 hours','-60 days')||'T11:30',3,2,'SERVICE CALL',strftime('%Y-%m-%dT%H:%M:%SZ','now','-60 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-60 days','+150 minutes'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-61 days')),
 (22,12,12,'repair','normal','complete','closed','Unit 214 no heat: igniter replaced',date('now','-7 hours','-90 days')||'T10:00',date('now','-7 hours','-90 days')||'T11:00',4,3,'SERVICE CALL',strftime('%Y-%m-%dT%H:%M:%SZ','now','-90 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-90 days','+60 minutes'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-91 days')),
 (23,12,31,'repair','high','complete','closed','Clubhouse boiler circulator pump swap',date('now','-7 hours','-45 days')||'T08:00',date('now','-7 hours','-45 days')||'T12:00',3,2,'SERVICE CALL',strftime('%Y-%m-%dT%H:%M:%SZ','now','-45 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-45 days','+240 minutes'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-46 days')),
 (24,15,32,'repair','normal','complete','closed','Unit A weak cooling, low charge. Recommend replacement',date('now','-7 hours','-20 days')||'T14:00',date('now','-7 hours','-20 days')||'T15:30',2,1,'SERVICE CALL',strftime('%Y-%m-%dT%H:%M:%SZ','now','-20 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-20 days','+90 minutes'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-21 days')),
 (25,3,3,'maintenance','normal','complete','closed','Fall furnace inspection',date('now','-7 hours','-35 days')||'T09:00',date('now','-7 hours','-35 days')||'T10:30',4,3,'SYSTEM CHECKUP',strftime('%Y-%m-%dT%H:%M:%SZ','now','-35 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-35 days','+90 minutes'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-40 days'));
INSERT INTO job_equipment (job_id,equipment_id) SELECT 18,id FROM equipment WHERE serial IN ('DEMO-SN-1001','DEMO-SN-1002');
INSERT INTO job_equipment (job_id,equipment_id) SELECT 19,id FROM equipment WHERE serial='DEMO-SN-1001';
INSERT INTO job_equipment (job_id,equipment_id) SELECT 20,id FROM equipment WHERE serial='DEMO-SN-2001';
INSERT INTO job_equipment (job_id,equipment_id) SELECT 21,id FROM equipment WHERE serial='DEMO-SN-7001';
INSERT INTO job_equipment (job_id,equipment_id) SELECT 22,id FROM equipment WHERE serial='DEMO-SN-12B';
INSERT INTO job_equipment (job_id,equipment_id) SELECT 23,id FROM equipment WHERE serial='DEMO-SN-31A';
INSERT INTO job_equipment (job_id,equipment_id) SELECT 24,id FROM equipment WHERE serial='DEMO-SN-32A';
INSERT INTO job_equipment (job_id,equipment_id) SELECT 25,id FROM equipment WHERE serial IN ('DEMO-SN-3001','DEMO-SN-3002');
INSERT INTO job_equipment (job_id,equipment_id) SELECT 1,id FROM equipment WHERE serial='DEMO-SN-1001';
INSERT INTO job_photos (job_id,filename,kind,note,equipment_id) SELECT 18,'daikin-heatpump-nameplate.jpg','nameplate','Model and serial legible',id FROM equipment WHERE serial='DEMO-SN-1001';
INSERT INTO job_photos (job_id,filename,kind,note,equipment_id) SELECT 21,'goodman-r22-nameplate.jpg','nameplate','R-22 charge listed',id FROM equipment WHERE serial='DEMO-SN-7001';
INSERT INTO job_photos (job_id,filename,kind,note,equipment_id) SELECT 23,'lochinvar-boiler-nameplate.jpg','nameplate','Boiler data plate',id FROM equipment WHERE serial='DEMO-SN-31A';
INSERT INTO job_photos (job_id,filename,kind,note,equipment_id) SELECT 24,'lennox-condenser-unit.jpg','photo','Corroded coil',id FROM equipment WHERE serial='DEMO-SN-32A';
INSERT INTO documents (id,kind,number,job_id,customer_id,status,tax_rate,notes,pay_method,finalized_at,created_at) VALUES
 (5,'invoice','I-31418-1',18,1,'paid',8.7,'Spring tune-up. Entered By Work Flow.','check',strftime('%Y-%m-%dT%H:%M:%SZ','now','-209 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-209 days')),
 (6,'invoice','I-31420-1',20,2,'paid',8.7,'Belt and contactor.','card',strftime('%Y-%m-%dT%H:%M:%SZ','now','-129 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-129 days')),
 (7,'invoice','I-31423-1',23,12,'final',8.7,'Boiler circulator pump swap. Bill to Sample AP.','check',strftime('%Y-%m-%dT%H:%M:%SZ','now','-44 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-44 days')),
 (8,'invoice','I-31424-1',24,15,'sent',8.7,'Unit A diagnostic. Billed to Sample.','check',strftime('%Y-%m-%dT%H:%M:%SZ','now','-19 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-19 days')),
 (9,'invoice','I-31421-1',21,7,'paid',0,'R-22 recharge. Entered By Work Flow.','cash',strftime('%Y-%m-%dT%H:%M:%SZ','now','-59 days'),strftime('%Y-%m-%dT%H:%M:%SZ','now','-59 days')),
 (10,'estimate','P-31421-1',21,7,'sent',0,'Replacement proposal after R-22 leak.',NULL,NULL,strftime('%Y-%m-%dT%H:%M:%SZ','now','-58 days'));
INSERT INTO line_items (document_id,description,qty,unit_price,taxable,price_book_id,price_tier) VALUES
 (5,'Seasonal System Checkup',2,105,1,12,'regular'),
 (6,'Standard Service/Repair T1',2,105,1,3,'regular'),(6,'Belt and contactor (parts)',1,148,1,NULL,'custom'),
 (7,'Standard Service/Repair T2',4,125,1,NULL,'custom'),(7,'Circulator pump (parts)',1,460,1,NULL,'custom'),
 (8,'Service Call/Diagnostic',1,105,1,1,'regular'),(8,'Refrigerant top-off',1,210,1,NULL,'custom'),
 (9,'Standard Service/Repair T1',2,99.75,1,3,'lower'),(9,'R-22 recharge (demo price)',1,380,1,NULL,'custom'),
 (10,'3-ton split system replacement (demo price)',1,6950,1,NULL,'custom');
INSERT INTO payments (document_id,customer_id,amount,method,reference,paid_at,recorded_by) VALUES
 (5,1,228.27,'check','#2041',date('now','-7 hours','-205 days'),'user:office@example.com'),
 (6,2,420.24,'card','Visa 4242 (demo)',date('now','-7 hours','-128 days'),'user:office@example.com'),
 (9,7,579.75,'cash',NULL,date('now','-7 hours','-58 days'),'user:office@example.com');
INSERT INTO notes (customer_id,location_id,job_id,type,body,flagged,created_by,created_at) VALUES
 (1,1,19,'job','Capacitor was bulging. Told Maria to expect a call if it fails again.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-420 days')),
 (7,7,21,'job','R-22 leak at the evaporator coil. Customer needs a replacement quote. Left proposal.',1,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-60 days')),
 (7,7,NULL,'call','Wendy called about the proposal. Wants to wait until spring.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 days')),
 (12,NULL,NULL,'customer','Pat approves up to $300 by text. Over $300 needs an email approval first.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-80 days')),
 (12,31,23,'job','Clubhouse boiler is 15 years old and past its life. Suggested replacement budget for next year.',1,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-45 days')),
 (15,32,24,'job','Lennox is 17 years old with a corroded coil. Recommend replacing instead of recharging again.',1,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-20 days')),
 (2,2,20,'job','Rooftops are 14 years old. Talk replacement in the next budget cycle.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-130 days')),
 (20,38,NULL,'customer','Do not schedule. See alert.',0,'user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-250 days'));
INSERT INTO customer_messages (customer_id,job_id,channel,direction,body,created_by,at) VALUES
 (1,18,'text','out','Hi Maria, Alex will arrive between 9 and 10:30 tomorrow for your tune-up.','user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-211 days')),
 (1,NULL,'text','in','Thanks! Gate code is the same.',NULL,strftime('%Y-%m-%dT%H:%M:%SZ','now','-211 days','+1 hour')),
 (12,23,'email','out','Pat, boiler circulator quote is $1,010 plus tax. Please approve by reply.','user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-46 days')),
 (12,23,'email','in','Approved, go ahead.',NULL,strftime('%Y-%m-%dT%H:%M:%SZ','now','-46 days','+3 hours')),
 (7,21,'call','in','Called to ask about the replacement price.',NULL,strftime('%Y-%m-%dT%H:%M:%SZ','now','-58 days')),
 (4,NULL,'call','out','Reminder call: tech arrives Thursday morning.','user:office@example.com',strftime('%Y-%m-%dT%H:%M:%SZ','now','-2 days'));
INSERT INTO flags (job_id,type,assignee_id,due_date,complete,note,created_by) VALUES
 (21,'Awaiting for a Response',1,date('now','-7 hours','+10 days'),0,'Wendy is deciding on the replacement proposal. Follow up in spring.','user:office@example.com');
-- two more open requests for the PMs
INSERT INTO jobs (id,customer_id,location_id,type,priority,status,summary,label,requested_window,duration_min) VALUES
 (26,12,30,'repair','normal','idle','Unit 3B: thermostat blank, tenant Marcus Bell','SERVICE CALL','After 5 PM',60),
 (27,15,33,'maintenance','normal','idle','Unit B seasonal checkup (mini-split)','SYSTEM CHECKUP','Any weekday',60);
INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (26,'idle','Service request created by user:office@example.com','office',1),(27,'idle','Service request created by user:office@example.com','office',1);

-- Assign J-/INV-/EST- numbers after seed rows are inserted (migration 0010 runs first, when the tables are empty).
UPDATE jobs
   SET job_number = 'J-' || (10000 + (SELECT COUNT(*) FROM jobs j2 WHERE j2.id <= jobs.id))
 WHERE job_number IS NULL;
UPDATE number_sequences
   SET next_value = (
     SELECT MAX(v) FROM (
       SELECT next_value AS v FROM number_sequences WHERE name='job'
       UNION ALL
       SELECT COALESCE(MAX(CAST(substr(job_number, 3) AS INTEGER)), 10000) + 1 FROM jobs
     )
   )
 WHERE name='job';
UPDATE documents
   SET number = (
     SELECT CASE
       WHEN x.n <= 1 THEN x.prefix || '-' || x.seq
       ELSE x.prefix || '-' || x.seq || '-' || x.n
     END
     FROM (
       SELECT d2.id,
         CASE d2.kind WHEN 'invoice' THEN 'INV' ELSE 'EST' END AS prefix,
         substr(j.job_number, 3) AS seq,
         (SELECT COUNT(*) FROM documents d3
           WHERE d3.job_id = d2.job_id AND d3.kind = d2.kind AND d3.id <= d2.id) AS n
       FROM documents d2
       JOIN jobs j ON j.id = d2.job_id
       WHERE d2.id = documents.id
     ) x
   )
 WHERE job_id IS NOT NULL;
UPDATE documents
   SET number = (
     SELECT CASE
       WHEN x.n <= 1 THEN x.prefix || '-C' || x.cid
       ELSE x.prefix || '-C' || x.cid || '-' || x.n
     END
     FROM (
       SELECT d2.id,
         CASE d2.kind WHEN 'invoice' THEN 'INV' ELSE 'EST' END AS prefix,
         d2.customer_id AS cid,
         (SELECT COUNT(*) FROM documents d3
           WHERE d3.customer_id = d2.customer_id AND d3.kind = d2.kind AND d3.job_id IS NULL AND d3.id <= d2.id) AS n
       FROM documents d2
       WHERE d2.id = documents.id
     ) x
   )
 WHERE job_id IS NULL;
-- Demo due dates so unpaid invoices land in aging buckets.
UPDATE documents SET issue_date=coalesce(issue_date, date(coalesce(finalized_at, created_at), '-7 hours')),
  due_date=CASE id WHEN 3 THEN date('now','-7 hours','-2 days') WHEN 7 THEN date('now','-7 hours','-45 days') WHEN 8 THEN date('now','-7 hours','-15 days') ELSE due_date END
WHERE kind='invoice' AND status IN ('final','sent','partial');
