-- Fill the counts once from the questions there are now (run once, after schema_d1_repair.sql): one row per book.
INSERT INTO kazi_bank_counts (school_id, bank_id, counts, at)
  SELECT school_id, bank_id, json_group_array(json_array(topic, removed, pending, jrem, n)), 0 FROM (
    SELECT school_id, bank_id, topic, removed, pending, CASE WHEN json_extract(q, '$.removed') THEN 1 ELSE 0 END AS jrem, COUNT(*) AS n
    FROM kazi_bank_questions WHERE gone = 0 GROUP BY school_id, bank_id, topic, removed, pending, jrem)
  GROUP BY school_id, bank_id
  ON CONFLICT(school_id, bank_id) DO UPDATE SET counts = excluded.counts, at = excluded.at;
