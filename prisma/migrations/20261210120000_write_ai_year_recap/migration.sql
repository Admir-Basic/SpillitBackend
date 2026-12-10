-- CreateEnum
CREATE TYPE "RecapKind" AS ENUM ('MONTH', 'YEAR');

-- AlterEnum
ALTER TYPE "CoinReason" ADD VALUE 'AI_QUESTIONS';

-- AlterEnum
ALTER TYPE "QuestionSource" ADD VALUE 'AI';

-- AlterEnum
ALTER TYPE "QuestionType" ADD VALUE 'WRITE';

-- AlterEnum
ALTER TYPE "ReportTargetType" ADD VALUE 'ANSWER';

-- DropIndex
DROP INDEX "Recap_groupId_periodStart_key";

-- AlterTable
ALTER TABLE "Recap" ADD COLUMN     "kind" "RecapKind" NOT NULL DEFAULT 'MONTH';

-- CreateTable
CREATE TABLE "AiGeneration" (
    "id" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "questionCount" INTEGER NOT NULL DEFAULT 0,
    "model" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiGeneration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiGeneration_groupId_createdAt_idx" ON "AiGeneration"("groupId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Recap_groupId_kind_periodStart_key" ON "Recap"("groupId", "kind", "periodStart");

-- AddForeignKey
ALTER TABLE "AiGeneration" ADD CONSTRAINT "AiGeneration_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

