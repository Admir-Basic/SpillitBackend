-- German is not offered for now (only en + bs): move any stored "de" locale to English.
UPDATE "User" SET "locale" = 'en' WHERE "locale" LIKE 'de%';
UPDATE "Group" SET "locale" = 'en' WHERE "locale" LIKE 'de%';
UPDATE "Device" SET "locale" = 'en' WHERE "locale" LIKE 'de%';
