-- When a pull was removed from the library. The trash lists the removed pulls whose documents are
-- still on disk, the one removed last first, and the user can put one back until the trash is
-- emptied. Pulls removed before this column have no time and are listed after the others.
ALTER TABLE pulls ADD COLUMN removed_at TEXT;
