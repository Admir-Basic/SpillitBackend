-- CreateEnum
CREATE TYPE "QuestionDays" AS ENUM ('EVERY_DAY', 'WEEKDAYS');

-- AlterTable
ALTER TABLE "Group" ADD COLUMN     "lastDispatchedDate" DATE,
ADD COLUMN     "questionDays" "QuestionDays" NOT NULL DEFAULT 'EVERY_DAY';

-- Backfill: groups that already got today's (or an earlier) question of the day count as dispatched for that date.
UPDATE "Group" g
SET "lastDispatchedDate" = (
  SELECT max(q."forDate") FROM "GroupQuestion" q WHERE q."groupId" = g.id AND q."slotKey" = 'DAILY'
);
