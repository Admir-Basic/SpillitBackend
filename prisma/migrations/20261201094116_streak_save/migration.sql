-- AlterTable
ALTER TABLE "GroupMember" ADD COLUMN     "lostStreak" INTEGER,
ADD COLUMN     "lostStreakAt" TIMESTAMP(3),
ADD COLUMN     "lostStreakDate" DATE;
