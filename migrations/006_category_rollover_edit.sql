DROP TRIGGER IF EXISTS preserve_category_rule;

CREATE TRIGGER preserve_category_household BEFORE UPDATE ON categories BEGIN
  SELECT CASE
    WHEN NEW.household_id IS NOT OLD.household_id
    THEN RAISE(ABORT, 'Category household cannot change')
  END;
END;
