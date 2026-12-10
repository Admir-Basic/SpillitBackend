-- CreateEnum
CREATE TYPE "PackMode" AS ENUM ('DAILY', 'QUICK');

-- CreateEnum
CREATE TYPE "QuickGameStatus" AS ENUM ('LOBBY', 'PLAYING', 'FINISHED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "QuestionSource" ADD VALUE 'QUICK';

-- AlterTable
ALTER TABLE "GroupQuestion" ADD COLUMN     "quickGameId" UUID;

-- AlterTable
ALTER TABLE "Pack" ADD COLUMN     "mode" "PackMode" NOT NULL DEFAULT 'DAILY';

-- CreateTable
CREATE TABLE "QuickGame" (
    "id" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "packId" UUID NOT NULL,
    "hostId" UUID NOT NULL,
    "status" "QuickGameStatus" NOT NULL DEFAULT 'LOBBY',
    "questionCount" INTEGER NOT NULL,
    "currentIndex" INTEGER NOT NULL DEFAULT -1,
    "currentQuestionId" UUID,
    "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuickGame_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuickGamePlayer" (
    "gameId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuickGamePlayer_pkey" PRIMARY KEY ("gameId","userId")
);

-- CreateIndex
CREATE INDEX "QuickGame_groupId_status_idx" ON "QuickGame"("groupId", "status");

-- CreateIndex
CREATE INDEX "QuickGame_status_lastActivityAt_idx" ON "QuickGame"("status", "lastActivityAt");

-- CreateIndex
CREATE INDEX "QuickGamePlayer_userId_idx" ON "QuickGamePlayer"("userId");

-- CreateIndex
CREATE INDEX "GroupQuestion_quickGameId_idx" ON "GroupQuestion"("quickGameId");

-- AddForeignKey
ALTER TABLE "GroupQuestion" ADD CONSTRAINT "GroupQuestion_quickGameId_fkey" FOREIGN KEY ("quickGameId") REFERENCES "QuickGame"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuickGame" ADD CONSTRAINT "QuickGame_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuickGame" ADD CONSTRAINT "QuickGame_packId_fkey" FOREIGN KEY ("packId") REFERENCES "Pack"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuickGame" ADD CONSTRAINT "QuickGame_hostId_fkey" FOREIGN KEY ("hostId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuickGamePlayer" ADD CONSTRAINT "QuickGamePlayer_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "QuickGame"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuickGamePlayer" ADD CONSTRAINT "QuickGamePlayer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
