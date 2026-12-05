ALTER TABLE labtrack.person
    DROP CONSTRAINT person_degree_check;

UPDATE labtrack.person p
SET degree = CASE
    WHEN ds.name LIKE '%专业%' OR ds.name LIKE '%专硕%' THEN 'professional_master'
    ELSE 'academic_master'
END
FROM labtrack.degree_subtype ds
WHERE p.degree = 'master' AND p.degree_subtype_id = ds.id;

UPDATE labtrack.person
SET degree = 'academic_master'
WHERE degree = 'master';

ALTER TABLE labtrack.person
    ADD CONSTRAINT person_degree_check
    CHECK (degree IN ('bachelor', 'academic_master', 'professional_master', 'phd'));

ALTER TABLE labtrack.degree_subtype
    DROP CONSTRAINT degree_subtype_degree_check;

UPDATE labtrack.degree_subtype
SET degree = CASE
    WHEN name LIKE '%专业%' OR name LIKE '%专硕%' THEN 'professional_master'
    ELSE 'academic_master'
END
WHERE degree = 'master';

ALTER TABLE labtrack.degree_subtype
    ADD CONSTRAINT degree_subtype_degree_check
    CHECK (degree IN ('bachelor', 'academic_master', 'professional_master', 'phd'));
