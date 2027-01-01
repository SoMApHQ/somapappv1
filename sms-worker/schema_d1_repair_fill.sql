-- Fill the counts once from the questions there are now (run once, after schema_d1_repair.sql).
INSERT OR REPLACE INTO kazi_bank_counts (school_id, bank_id, topic, removed, pending, jrem, n)
  SELECT school_id, bank_id, topic, removed, pending, CASE WHEN json_extract(q, '$.removed') THEN 1 ELSE 0 END, COUNT(*)
  FROM kazi_bank_questions WHERE gone = 0 GROUP BY school_id, bank_id, topic, removed, pending, 6;
