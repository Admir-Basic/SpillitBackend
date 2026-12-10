-- CreateEnum
CREATE TYPE "QuickGameMode" AS ENUM ('CLASSIC', 'HOT_SEAT');

-- CreateEnum
CREATE TYPE "QuestionTone" AS ENUM ('MILD', 'NORMAL', 'SPICY');

-- CreateEnum
CREATE TYPE "PhotoChallengeStatus" AS ENUM ('OPEN', 'CLOSED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CoinReason" ADD VALUE 'PREDICTION';
ALTER TYPE "CoinReason" ADD VALUE 'PHOTO_WIN';

-- AlterEnum
ALTER TYPE "ReportTargetType" ADD VALUE 'PHOTO';

-- AlterTable
ALTER TABLE "Answer" ADD COLUMN     "prediction" TEXT,
ADD COLUMN     "predictionCorrect" BOOLEAN;

-- AlterTable
ALTER TABLE "Group" ADD COLUMN     "tone" "QuestionTone" NOT NULL DEFAULT 'NORMAL';

-- AlterTable
ALTER TABLE "GroupQuestion" ADD COLUMN     "predictionsSettledAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "QuestionTemplate" ADD COLUMN     "tone" "QuestionTone" NOT NULL DEFAULT 'NORMAL';

-- AlterTable
ALTER TABLE "QuickGame" ADD COLUMN     "allowGuests" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "joinCode" TEXT,
ADD COLUMN     "mode" "QuickGameMode" NOT NULL DEFAULT 'CLASSIC',
ADD COLUMN     "targetUserId" UUID;

-- AlterTable
ALTER TABLE "QuickGamePlayer" ADD COLUMN     "guestNickname" TEXT,
ADD COLUMN     "removedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "WeeklyAward" (
    "id" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "weekStart" DATE NOT NULL,
    "weekEnd" DATE NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WeeklyAward_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PhotoPrompt" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "text" JSONB NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhotoPrompt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PhotoChallenge" (
    "id" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "forDate" DATE NOT NULL,
    "promptKey" TEXT NOT NULL,
    "prompt" JSONB NOT NULL,
    "status" "PhotoChallengeStatus" NOT NULL DEFAULT 'OPEN',
    "closesAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "winnerSubmissionId" UUID,
    "submissionsCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhotoChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PhotoSubmission" (
    "id" UUID NOT NULL,
    "challengeId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "votesCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "PhotoSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PhotoVote" (
    "challengeId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "submissionId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhotoVote_pkey" PRIMARY KEY ("challengeId","userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "WeeklyAward_groupId_weekStart_key" ON "WeeklyAward"("groupId", "weekStart");

-- CreateIndex
CREATE UNIQUE INDEX "PhotoPrompt_key_key" ON "PhotoPrompt"("key");

-- CreateIndex
CREATE INDEX "PhotoChallenge_status_closesAt_idx" ON "PhotoChallenge"("status", "closesAt");

-- CreateIndex
CREATE UNIQUE INDEX "PhotoChallenge_groupId_forDate_key" ON "PhotoChallenge"("groupId", "forDate");

-- CreateIndex
CREATE INDEX "PhotoSubmission_userId_idx" ON "PhotoSubmission"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "PhotoSubmission_challengeId_userId_key" ON "PhotoSubmission"("challengeId", "userId");

-- CreateIndex
CREATE INDEX "PhotoVote_submissionId_idx" ON "PhotoVote"("submissionId");

-- CreateIndex
CREATE INDEX "GroupQuestion_status_closedAt_idx" ON "GroupQuestion"("status", "closedAt");

-- CreateIndex
CREATE UNIQUE INDEX "QuickGame_joinCode_key" ON "QuickGame"("joinCode");

-- AddForeignKey
ALTER TABLE "WeeklyAward" ADD CONSTRAINT "WeeklyAward_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoChallenge" ADD CONSTRAINT "PhotoChallenge_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoSubmission" ADD CONSTRAINT "PhotoSubmission_challengeId_fkey" FOREIGN KEY ("challengeId") REFERENCES "PhotoChallenge"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoSubmission" ADD CONSTRAINT "PhotoSubmission_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoVote" ADD CONSTRAINT "PhotoVote_challengeId_fkey" FOREIGN KEY ("challengeId") REFERENCES "PhotoChallenge"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoVote" ADD CONSTRAINT "PhotoVote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoVote" ADD CONSTRAINT "PhotoVote_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "PhotoSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

