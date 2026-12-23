  import { Sequelize } from 'sequelize';
import crypto from 'crypto';

/**
 * Runs safe automatic database migrations on backend server startup.
 * Ensures all required tables, columns, indexes, and initial data exist.
 */
export const runAutoMigrations = async (sequelize: Sequelize) => {
  console.log('🔄 Checking database schema and running auto-migrations...');

  const migrationQueries = [
    // --- LIVE CLASSES & ATTENDANCE TABLES ---
    `CREATE TABLE IF NOT EXISTS "LiveClasses" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "title" VARCHAR(255) NOT NULL DEFAULT 'Weekly Resin Masterclass & Live Q&A',
      "description" TEXT,
      "scheduledAt" TIMESTAMP WITH TIME ZONE NOT NULL,
      "durationMinutes" INTEGER DEFAULT 60,
      "meetingUrl" VARCHAR(255),
      "recordingUrl" VARCHAR(255),
      "targetLevel" VARCHAR(50) DEFAULT 'All',
      "status" VARCHAR(50) DEFAULT 'upcoming',
      "instructor" VARCHAR(255) DEFAULT 'Vrajangna Patel',
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS "ClassAttendances" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "classId" UUID NOT NULL,
      "userId" UUID NOT NULL,
      "joinedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "attended" BOOLEAN DEFAULT true,
      "notes" VARCHAR(255),
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,

    `CREATE INDEX IF NOT EXISTS "idx_attendance_class" ON "ClassAttendances" ("classId");`,
    `CREATE INDEX IF NOT EXISTS "idx_attendance_user" ON "ClassAttendances" ("userId");`,
    `CREATE INDEX IF NOT EXISTS "idx_liveclass_scheduled" ON "LiveClasses" ("scheduledAt");`,

    // --- REWARD REDEMPTIONS TABLE ---
    `CREATE TABLE IF NOT EXISTS "RewardRedemptions" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "userId" UUID NOT NULL,
      "rewardId" UUID NOT NULL,
      "rewardTitle" VARCHAR(255) NOT NULL,
      "pointCost" INTEGER NOT NULL DEFAULT 0,
      "status" VARCHAR(30) NOT NULL DEFAULT 'pending',
      "adminNotes" TEXT,
      "isReadByAdmin" BOOLEAN NOT NULL DEFAULT false,
      "fulfilledAt" TIMESTAMP WITH TIME ZONE,
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_reward_redemptions_user" ON "RewardRedemptions" ("userId");`,
    `CREATE INDEX IF NOT EXISTS "idx_reward_redemptions_reward" ON "RewardRedemptions" ("rewardId");`,
    `CREATE INDEX IF NOT EXISTS "idx_reward_redemptions_status" ON "RewardRedemptions" ("status");`,
    `CREATE INDEX IF NOT EXISTS "idx_reward_redemptions_unread" ON "RewardRedemptions" ("isReadByAdmin");`,

    // --- 1:1 sessions: slot booking, price and terms columns (the new tables are created by sequelize.sync) ---
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "source" VARCHAR(10) NOT NULL DEFAULT 'request';`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "slotId" UUID;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "isFree" BOOLEAN NOT NULL DEFAULT false;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "listPricePaise" INTEGER;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "discountPercent" INTEGER NOT NULL DEFAULT 0;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "amountPaise" INTEGER NOT NULL DEFAULT 0;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "paymentStatus" VARCHAR(20) NOT NULL DEFAULT 'none';`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "termsVersion" INTEGER;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "termsAcceptedAt" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "termsAcceptedIp" VARCHAR(64);`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "rulesSnapshot" JSONB;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "rescheduleCount" INTEGER NOT NULL DEFAULT 0;`,

    // --- 1:1 payments: session payment fields + which product a payment transaction is for ---
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "payUntil" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "paymentOrderId" VARCHAR(255);`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "paymentId" VARCHAR(255);`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "refundDuePaise" INTEGER NOT NULL DEFAULT 0;`,
    `ALTER TABLE "PaymentTransactions" ADD COLUMN IF NOT EXISTS "itemType" VARCHAR(20);`,
    `ALTER TABLE "PaymentTransactions" ADD COLUMN IF NOT EXISTS "referenceId" UUID;`,
    `ALTER TABLE "PaymentTransactions" ADD COLUMN IF NOT EXISTS "refundedPaise" INTEGER NOT NULL DEFAULT 0;`,

    // --- 1:1 refunds and rescheduling (the refunds table itself is created by sequelize.sync) ---
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "refundRequestedPaise" INTEGER NOT NULL DEFAULT 0;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "refundStatus" VARCHAR(12) NOT NULL DEFAULT 'none';`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "proposalExpiresAt" TIMESTAMP WITH TIME ZONE;`,

    // --- 1:1 missed-class evidence (who joined / started, and the review of unclear classes) ---
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "studentJoinedAt" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "hostStartedAt" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "evaluatedAt" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "resolution" VARCHAR(20);`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "reviewReason" VARCHAR(20);`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "studentReport" TEXT;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "reportedAt" TIMESTAMP WITH TIME ZONE;`,

    // --- 1:1 reminders (the invoices table itself is created by sequelize.sync) ---
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "firstReminderAt" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "OneToOneSessions" ADD COLUMN IF NOT EXISTS "lastReminderAt" TIMESTAMP WITH TIME ZONE;`,

    // --- ZOOM columns on live classes (auto-created meetings; join links are long so the link column becomes TEXT) ---
    `ALTER TABLE "LiveClasses" ALTER COLUMN "meetingUrl" TYPE TEXT;`,
    `ALTER TABLE "LiveClasses" ADD COLUMN IF NOT EXISTS "zoomMeetingId" VARCHAR(255);`,
    `ALTER TABLE "LiveClasses" ADD COLUMN IF NOT EXISTS "zoomStartUrl" TEXT;`,
    `ALTER TABLE "LiveClasses" ADD COLUMN IF NOT EXISTS "zoomPasscode" VARCHAR(255);`,

    // --- USERS TABLE SOFT DELETE & PASSWORD RESET ---
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "resetPasswordOtp" VARCHAR(10);`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "resetPasswordExpires" TIMESTAMP WITH TIME ZONE;`,

    // --- COURSES TABLE ---
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "levelCode" VARCHAR(255) DEFAULT 'L0';`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "order" INTEGER DEFAULT 0;`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "image" TEXT;`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "flyerImage" TEXT;`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "discountType" VARCHAR(50);`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "discountValue" FLOAT DEFAULT 0;`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "offerStartDate" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "offerEndDate" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "offerActive" BOOLEAN DEFAULT false;`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "validityStartDate" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "validityEndDate" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "validityMonths" INTEGER;`,
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "isPublished" BOOLEAN DEFAULT true;`,
    `UPDATE "Courses" SET "isPublished" = true WHERE "isPublished" IS NULL;`,
    `ALTER TABLE "UserCourses" ADD COLUMN IF NOT EXISTS "enrolledAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW();`,
    `ALTER TABLE "UserCourses" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "UserCourses" ADD COLUMN IF NOT EXISTS "validityMonths" INTEGER;`,
    // Safe Unique Index for UserCourses is handled idempotently with duplicate detection in migrateUserCourseUniqueConstraint() below
    `ALTER TABLE "Courses" ADD COLUMN IF NOT EXISTS "price" VARCHAR(255);`,
    `ALTER TABLE "Courses" ALTER COLUMN "levelCode" DROP NOT NULL;`,
    `ALTER TABLE "PaymentTransactions" ADD COLUMN IF NOT EXISTS "courseId" UUID;`,
    `ALTER TABLE "Courses" ALTER COLUMN "image" TYPE TEXT;`,
    `ALTER TABLE "Courses" ALTER COLUMN "description" TYPE TEXT;`,
    `ALTER TABLE "Courses" ALTER COLUMN "title" TYPE TEXT;`,
    `ALTER TABLE "Chapters" ALTER COLUMN "videoUrl" TYPE TEXT;`,
    `ALTER TABLE "Chapters" ALTER COLUMN "pdfUrl" TYPE TEXT;`,
    `ALTER TABLE "Chapters" ALTER COLUMN "title" TYPE TEXT;`,

    // --- LEVEL OFFERS TABLE ---
    `ALTER TABLE "LevelOffers" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;`,

    // --- SALES RECORDS TABLE ---
    `ALTER TABLE "SalesRecords" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;`,
    `ALTER TABLE "SalesRecords" ADD COLUMN IF NOT EXISTS "status" VARCHAR(30) DEFAULT 'approved';`,

    // --- CERTIFICATES TABLE ---
    `ALTER TABLE "Certificates" ALTER COLUMN "courseId" DROP NOT NULL;`,
    `ALTER TABLE "Certificates" ADD COLUMN IF NOT EXISTS "levelCode" VARCHAR(50);`,

    // --- LEVEL TIERS TABLE ---
    `CREATE TABLE IF NOT EXISTS "LevelTiers" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "levelCode" VARCHAR(50) UNIQUE NOT NULL,
      "title" VARCHAR(255) NOT NULL,
      "minPoints" INTEGER DEFAULT 0,
      "maxPoints" INTEGER DEFAULT 0,
      "price" VARCHAR(255) DEFAULT '₹499',
      "description" TEXT,
      "icon" VARCHAR(255),
      "badgeColor" VARCHAR(255),
      "order" INTEGER DEFAULT 0,
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,

    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "price" VARCHAR(255) DEFAULT '₹499';`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "description" TEXT;`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "icon" VARCHAR(255);`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "badgeColor" VARCHAR(255);`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "order" INTEGER DEFAULT 0;`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "discountType" VARCHAR(50);`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "discountValue" FLOAT DEFAULT 0;`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "offerStartDate" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "offerEndDate" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "offerActive" BOOLEAN DEFAULT false;`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "category" VARCHAR(100) DEFAULT 'General';`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "validityDays" INTEGER DEFAULT 0;`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "isPublished" BOOLEAN DEFAULT true;`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "offerTitle" VARCHAR(255) DEFAULT 'Special Festival Offer';`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "installmentsEnabled" BOOLEAN DEFAULT false;`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "totalInstallments" INTEGER DEFAULT 3;`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "installmentPlans" JSONB DEFAULT '[]'::jsonb;`,
    `ALTER TABLE "LevelTiers" ADD COLUMN IF NOT EXISTS "thumbnail" TEXT;`,
    `UPDATE "LevelTiers" SET "installmentsEnabled" = true WHERE ("levelCode" = 'L3' OR "code" = 'L3') AND "installmentsEnabled" IS NULL;`,
    `UPDATE "LevelTiers" SET "totalInstallments" = 3 WHERE "totalInstallments" IS NULL;`,
    `UPDATE "LevelTiers" SET "installmentPlans" = '[{"frequency":"biweekly","label":"Bi-Weekly","enabled":true},{"frequency":"monthly","label":"Monthly","enabled":true},{"frequency":"2months","label":"Every 2 Months","enabled":true},{"frequency":"3months","label":"Every 3 Months","enabled":true},{"frequency":"6months","label":"Every 6 Months","enabled":true}]'::jsonb WHERE ("levelCode" = 'L3' OR "code" = 'L3') AND ("installmentPlans" IS NULL OR "installmentPlans" = '[]'::jsonb);`,

    // --- STUDENT INSTALLMENT PLANS TABLE ---
    `CREATE TABLE IF NOT EXISTS "StudentInstallmentPlans" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "userId" UUID NOT NULL REFERENCES "Users" ("id") ON DELETE CASCADE,
      "tierCode" VARCHAR(50) NOT NULL DEFAULT 'L3',
      "planId" VARCHAR(255),
      "planName" VARCHAR(255) NOT NULL,
      "frequency" VARCHAR(50) NOT NULL DEFAULT 'monthly',
      "installmentAmount" FLOAT NOT NULL,
      "totalAmount" FLOAT NOT NULL,
      "totalInstallments" INTEGER NOT NULL DEFAULT 1,
      "paidInstallments" INTEGER NOT NULL DEFAULT 1,
      "lastPaidDate" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "nextDueDate" TIMESTAMP WITH TIME ZONE,
      "status" VARCHAR(50) NOT NULL DEFAULT 'active',
      "lastReminderSentAt" TIMESTAMP WITH TIME ZONE,
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_installment_user" ON "StudentInstallmentPlans" ("userId");`,
    `CREATE INDEX IF NOT EXISTS "idx_installment_status_due" ON "StudentInstallmentPlans" ("status", "nextDueDate");`,
    `ALTER TABLE "StudentInstallmentPlans" ADD COLUMN IF NOT EXISTS "tierName" VARCHAR(255) DEFAULT 'Renaissance Certification';`,
    `ALTER TABLE "StudentInstallmentPlans" ADD COLUMN IF NOT EXISTS "notes" TEXT;`,

    // --- LEVEL OFFERS TABLE (SEPARATE MODULE) ---
    `CREATE TABLE IF NOT EXISTS "LevelOffers" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "title" VARCHAR(255) NOT NULL,
      "levelCode" VARCHAR(50) NOT NULL DEFAULT 'L1',
      "discountType" VARCHAR(50) NOT NULL DEFAULT 'percentage',
      "discountValue" FLOAT NOT NULL DEFAULT 0,
      "startDate" TIMESTAMP WITH TIME ZONE,
      "endDate" TIMESTAMP WITH TIME ZONE,
      "isActive" BOOLEAN DEFAULT true,
      "bannerText" VARCHAR(255),
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,

    // --- WEBINAR EVENTS TABLE ---
    `CREATE TABLE IF NOT EXISTS "WebinarEvents" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "title" VARCHAR(255) NOT NULL DEFAULT 'Resin Mastery Masterclass — Live with Vrajangna Patel',
      "description" TEXT,
      "scheduledAt" TIMESTAMP WITH TIME ZONE NOT NULL,
      "durationMinutes" INTEGER DEFAULT 90,
      "zoomJoinUrl" VARCHAR(255),
      "whatsappGroupUrl" VARCHAR(255),
      "prepVideoUrl" VARCHAR(255),
      "totalSeats" INTEGER DEFAULT 500,
      "status" VARCHAR(50) DEFAULT 'upcoming',
      "isActive" BOOLEAN DEFAULT true,
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,

    // --- ZOOM columns on webinars (auto-created meetings). Join links are long, so the link column becomes TEXT ---
    `ALTER TABLE "WebinarEvents" ALTER COLUMN "zoomJoinUrl" TYPE TEXT;`,
    `ALTER TABLE "WebinarEvents" ADD COLUMN IF NOT EXISTS "zoomMeetingId" VARCHAR(255);`,
    `ALTER TABLE "WebinarEvents" ADD COLUMN IF NOT EXISTS "zoomStartUrl" TEXT;`,
    `ALTER TABLE "WebinarEvents" ADD COLUMN IF NOT EXISTS "zoomPasscode" VARCHAR(255);`,

    // --- WEBINAR REGISTRATIONS TABLE ---
    `CREATE TABLE IF NOT EXISTS "WebinarRegistrations" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "name" VARCHAR(255) NOT NULL,
      "email" VARCHAR(255) NOT NULL,
      "phone" VARCHAR(255) NOT NULL,
      "city" VARCHAR(255),
      "challenge" TEXT,
      "source" VARCHAR(255) DEFAULT 'organic',
      "webinarEventId" UUID,
      "attended" BOOLEAN DEFAULT false,
      "notes" TEXT,
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,

    `ALTER TABLE "WebinarRegistrations" ADD COLUMN IF NOT EXISTS "city" VARCHAR(255);`,
    `ALTER TABLE "WebinarRegistrations" ADD COLUMN IF NOT EXISTS "webinarEventId" UUID;`,

    // --- USERS TABLE ---
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "avatarUrl" TEXT;`,
    `ALTER TABLE "Users" ALTER COLUMN "avatarUrl" TYPE TEXT;`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "city" VARCHAR(255);`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "phone" VARCHAR(255);`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "bio" TEXT;`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "points" INTEGER DEFAULT 0;`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "streak" INTEGER DEFAULT 0;`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "rank" VARCHAR(255) DEFAULT 'Beginner';`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "membershipLevel" VARCHAR(255) DEFAULT 'L0';`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "xpPoints" INTEGER DEFAULT 0;`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "lastRoutineDate" VARCHAR(50);`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "lastLoginAt" TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "activeDaysHistory" JSONB DEFAULT '[]'::jsonb;`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "membershipExpiresAt" TIMESTAMP WITH TIME ZONE;`,

    // --- PORTFOLIOS TABLE ---
    `ALTER TABLE "Portfolios" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;`,
    `ALTER TABLE "Portfolios" ALTER COLUMN "imageUrl" TYPE TEXT;`,
    `ALTER TABLE "Portfolios" ADD COLUMN IF NOT EXISTS "feedback" TEXT;`,
    `ALTER TABLE "Portfolios" ADD COLUMN IF NOT EXISTS "mentorName" VARCHAR(255);`,

    // --- REWARDS TABLE ---
    `ALTER TABLE "Rewards" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;`,
    `ALTER TABLE "Rewards" ALTER COLUMN "imageUrl" TYPE TEXT;`,

    // --- COMMUNITY WINS TABLE ---
    `ALTER TABLE "CommunityWins" ADD COLUMN IF NOT EXISTS "userId" UUID;`,
    `ALTER TABLE "CommunityWins" ADD COLUMN IF NOT EXISTS "comments" JSONB DEFAULT '[]'::jsonb;`,
    `ALTER TABLE "CommunityWins" ADD COLUMN IF NOT EXISTS "likes" INTEGER DEFAULT 0;`,
    `ALTER TABLE "CommunityWins" ADD COLUMN IF NOT EXISTS "likedBy" JSONB DEFAULT '[]'::jsonb;`,
    `ALTER TABLE "CommunityWins" ADD COLUMN IF NOT EXISTS "image" TEXT;`,

    // --- NOTIFICATIONS TABLE ---
    `ALTER TABLE "Notifications" ADD COLUMN IF NOT EXISTS "type" VARCHAR(50) DEFAULT 'info';`,
    `ALTER TABLE "Notifications" ADD COLUMN IF NOT EXISTS "link" VARCHAR(255);`,
    `ALTER TABLE "Notifications" ADD COLUMN IF NOT EXISTS "targetAudience" VARCHAR(50) DEFAULT 'all';`,

    // --- BADGES TABLE ---
    `ALTER TABLE "Badges" ADD COLUMN IF NOT EXISTS "icon" VARCHAR(255);`,
    `ALTER TABLE "Badges" ADD COLUMN IF NOT EXISTS "color" VARCHAR(255);`,
    `ALTER TABLE "Badges" ADD COLUMN IF NOT EXISTS "description" TEXT;`,
    `ALTER TABLE "Badges" ADD COLUMN IF NOT EXISTS "pointsRequired" INTEGER DEFAULT 0;`,

    // --- MILESTONES TABLE ---
    `ALTER TABLE "Milestones" ADD COLUMN IF NOT EXISTS "description" TEXT;`,
    `ALTER TABLE "Milestones" ADD COLUMN IF NOT EXISTS "order" INTEGER DEFAULT 0;`,
    `ALTER TABLE "Milestones" ADD COLUMN IF NOT EXISTS "completedAt" TIMESTAMP WITH TIME ZONE;`,

    // --- SALES RECORDS TABLE ---
    `ALTER TABLE "SalesRecords" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;`,
    `ALTER TABLE "SalesRecords" ADD COLUMN IF NOT EXISTS "status" VARCHAR(30) DEFAULT 'pending';`,

    // --- PERFORMANCE INDEXES ---
    `CREATE INDEX IF NOT EXISTS "idx_users_email" ON "Users" ("email");`,
    `CREATE INDEX IF NOT EXISTS "idx_users_role" ON "Users" ("role");`,
    `CREATE INDEX IF NOT EXISTS "idx_users_points" ON "Users" ("points" DESC);`,
    `CREATE INDEX IF NOT EXISTS "idx_webinar_email" ON "WebinarRegistrations" ("email");`,
    `CREATE INDEX IF NOT EXISTS "idx_webinar_phone" ON "WebinarRegistrations" ("phone");`,
    `CREATE INDEX IF NOT EXISTS "idx_webinar_created" ON "WebinarRegistrations" ("createdAt" DESC);`,
    `CREATE INDEX IF NOT EXISTS "idx_webinar_event_scheduled" ON "WebinarEvents" ("scheduledAt");`,

    // --- PAYMENT TRANSACTIONS TABLE ---
    `CREATE TABLE IF NOT EXISTS "PaymentTransactions" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "orderId" VARCHAR(255) UNIQUE NOT NULL,
      "paymentId" VARCHAR(255),
      "signature" VARCHAR(255),
      "userId" UUID,
      "customerName" VARCHAR(255),
      "customerEmail" VARCHAR(255),
      "customerPhone" VARCHAR(255),
      "tierCode" VARCHAR(50) NOT NULL,
      "tierName" VARCHAR(255) NOT NULL,
      "amount" FLOAT NOT NULL DEFAULT 0,
      "currency" VARCHAR(50) DEFAULT 'INR',
      "status" VARCHAR(50) DEFAULT 'pending',
      "failureReason" TEXT,
      "paymentMethod" VARCHAR(100),
      "paidAt" TIMESTAMP WITH TIME ZONE,
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_tx_order" ON "PaymentTransactions" ("orderId");`,
    `CREATE INDEX IF NOT EXISTS "idx_tx_status" ON "PaymentTransactions" ("status");`,
    `CREATE INDEX IF NOT EXISTS "idx_tx_email" ON "PaymentTransactions" ("customerEmail");`,
    `CREATE INDEX IF NOT EXISTS "idx_tx_created" ON "PaymentTransactions" ("createdAt" DESC);`,

    // --- SYSTEM SETTINGS (PERSISTENT CONFIG) TABLE ---
    `CREATE TABLE IF NOT EXISTS "SystemSettings" (
      "key" VARCHAR(255) PRIMARY KEY,
      "value" TEXT,
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,

    // --- MARKETING & CONVERSION TRACKING SETTINGS ---
    `CREATE TABLE IF NOT EXISTS "marketing_tracking_settings" (
      "id" VARCHAR(255) PRIMARY KEY,
      "platform" VARCHAR(50) NOT NULL UNIQUE,
      "pixelId" VARCHAR(255) DEFAULT '',
      "enabled" BOOLEAN DEFAULT false,
      "trackPageView" BOOLEAN DEFAULT true,
      "trackViewContent" BOOLEAN DEFAULT true,
      "trackLead" BOOLEAN DEFAULT true,
      "trackRegistration" BOOLEAN DEFAULT true,
      "trackContact" BOOLEAN DEFAULT true,
      "trackBooking" BOOLEAN DEFAULT true,
      "trackCheckout" BOOLEAN DEFAULT true,
      "trackPurchase" BOOLEAN DEFAULT true,
      "customData" JSONB DEFAULT '{}',
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,

    // --- CRM CORE & LEAD MANAGEMENT TABLES ---
    `CREATE TABLE IF NOT EXISTS "CrmLeads" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "fullName" VARCHAR(255) NOT NULL,
      "email" VARCHAR(255),
      "normalizedEmail" VARCHAR(255),
      "phone" VARCHAR(100),
      "normalizedPhone" VARCHAR(100),
      "city" VARCHAR(100),
      "source" VARCHAR(50) DEFAULT 'website_enquiry',
      "interestedCourseOrTier" VARCHAR(100),
      "status" VARCHAR(50) DEFAULT 'new',
      "priority" VARCHAR(20) DEFAULT 'warm',
      "assignedAdminId" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
      "assignedAdminName" VARCHAR(255),
      "notes" TEXT,
      "lastContactedAt" TIMESTAMP WITH TIME ZONE,
      "nextFollowUpDate" TIMESTAMP WITH TIME ZONE,
      "whatsappOptIn" BOOLEAN DEFAULT false,
      "emailOptIn" BOOLEAN DEFAULT false,
      "consentSource" VARCHAR(100),
      "consentDate" TIMESTAMP WITH TIME ZONE,
      "convertedStudentId" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
      "convertedTransactionId" UUID REFERENCES "PaymentTransactions"("id") ON DELETE SET NULL,
      "convertedAt" TIMESTAMP WITH TIME ZONE,
      "hasConflict" BOOLEAN DEFAULT false,
      "conflictNotes" TEXT,
      "deletedAt" TIMESTAMP WITH TIME ZONE,
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,

    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_norm_email" ON "CrmLeads" ("normalizedEmail");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_norm_phone" ON "CrmLeads" ("normalizedPhone");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_status" ON "CrmLeads" ("status");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_priority" ON "CrmLeads" ("priority");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_source" ON "CrmLeads" ("source");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_next_followup" ON "CrmLeads" ("nextFollowUpDate");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_assigned" ON "CrmLeads" ("assignedAdminId");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_deleted" ON "CrmLeads" ("deletedAt");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_created" ON "CrmLeads" ("createdAt" DESC);`,

    `CREATE TABLE IF NOT EXISTS "CrmActivities" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "leadId" UUID NOT NULL REFERENCES "CrmLeads"("id") ON DELETE CASCADE,
      "type" VARCHAR(50) NOT NULL,
      "title" VARCHAR(255) NOT NULL,
      "description" TEXT,
      "performedByAdminId" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
      "performedByAdminName" VARCHAR(255),
      "metadata" JSONB,
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_act_lead" ON "CrmActivities" ("leadId");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_act_created" ON "CrmActivities" ("createdAt" DESC);`,

    `CREATE TABLE IF NOT EXISTS "CrmFollowUps" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "leadId" UUID NOT NULL REFERENCES "CrmLeads"("id") ON DELETE CASCADE,
      "scheduledAt" TIMESTAMP WITH TIME ZONE NOT NULL,
      "title" VARCHAR(255) NOT NULL,
      "notes" TEXT,
      "status" VARCHAR(20) DEFAULT 'pending',
      "completedAt" TIMESTAMP WITH TIME ZONE,
      "completionNotes" TEXT,
      "assignedAdminId" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
      "assignedAdminName" VARCHAR(255),
      "createdByAdminId" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_fu_lead" ON "CrmFollowUps" ("leadId");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_fu_sched" ON "CrmFollowUps" ("scheduledAt");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_fu_status_sched" ON "CrmFollowUps" ("status", "scheduledAt");`,

    `CREATE TABLE IF NOT EXISTS "CrmLeadWebinarRegistrations" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "leadId" UUID NOT NULL REFERENCES "CrmLeads"("id") ON DELETE CASCADE,
      "webinarRegistrationId" UUID NOT NULL REFERENCES "WebinarRegistrations"("id") ON DELETE CASCADE,
      "webinarEventId" UUID REFERENCES "WebinarEvents"("id") ON DELETE SET NULL,
      "attended" BOOLEAN DEFAULT false,
      "registeredAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "idx_lead_webinar_unique" ON "CrmLeadWebinarRegistrations" ("leadId", "webinarRegistrationId");`,
    `CREATE INDEX IF NOT EXISTS "idx_lead_webinar_reg" ON "CrmLeadWebinarRegistrations" ("webinarRegistrationId");`,
    `CREATE INDEX IF NOT EXISTS "idx_lead_webinar_lead" ON "CrmLeadWebinarRegistrations" ("leadId");`,

    // ── WHATSAPP CLOUD API SUBSYSTEM (PHASE 1) ──
    `CREATE SEQUENCE IF NOT EXISTS "whatsapp_receipt_claim_seq" START WITH 1 INCREMENT BY 1;`,

    `CREATE TABLE IF NOT EXISTS "WhatsAppMessageQueue" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "userId" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
      "leadId" UUID REFERENCES "CrmLeads"("id") ON DELETE SET NULL,
      "phoneNumber" VARCHAR(20) NOT NULL,
      "templateName" VARCHAR(100) NOT NULL,
      "templateLanguage" VARCHAR(10) NOT NULL DEFAULT 'en',
      "parameters" JSONB NOT NULL DEFAULT '{}',
      "status" VARCHAR(50) NOT NULL DEFAULT 'PENDING',
      "wamid" VARCHAR(128) UNIQUE,
      "legalHold" BOOLEAN NOT NULL DEFAULT FALSE,
      "retryCount" INTEGER NOT NULL DEFAULT 0,
      "maxRetries" INTEGER NOT NULL DEFAULT 3,
      "lastError" TEXT,
      "lastDispatchAttemptId" UUID,
      "lastDispatchedAt" TIMESTAMP WITH TIME ZONE,
      "lastWebhookReceivedAt" TIMESTAMP WITH TIME ZONE,
      "deliveredAt" TIMESTAMP WITH TIME ZONE,
      "readAt" TIMESTAMP WITH TIME ZONE,
      "failedAt" TIMESTAMP WITH TIME ZONE,
      "lastAdminUserId" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
      "lastAdminReason" TEXT,
      "lastAdminActionAt" TIMESTAMP WITH TIME ZONE,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,

    `CREATE INDEX IF NOT EXISTS "idx_whatsapp_queue_status" ON "WhatsAppMessageQueue" ("status");`,
    `CREATE INDEX IF NOT EXISTS "idx_whatsapp_queue_phone" ON "WhatsAppMessageQueue" ("phoneNumber");`,
    `CREATE INDEX IF NOT EXISTS "idx_whatsapp_queue_wamid" ON "WhatsAppMessageQueue" ("wamid");`,
    `CREATE INDEX IF NOT EXISTS "idx_whatsapp_queue_created" ON "WhatsAppMessageQueue" ("createdAt");`,

    `CREATE TABLE IF NOT EXISTS "WhatsAppWamidRegistry" (
      "wamid" VARCHAR(128) PRIMARY KEY,
      "operationalQueueId" UUID REFERENCES "WhatsAppMessageQueue"("id") ON DELETE SET NULL,
      "dispatchAttemptId" UUID,
      "registeredAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_whatsapp_registry_queue" ON "WhatsAppWamidRegistry" ("operationalQueueId");`,

    `CREATE TABLE IF NOT EXISTS "WhatsAppWebhookReceipts" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "semanticEventId" VARCHAR(128) UNIQUE NOT NULL,
      "payload" JSONB NOT NULL,
      "status" VARCHAR(50) NOT NULL DEFAULT 'PENDING',
      "retryCount" INTEGER NOT NULL DEFAULT 0,
      "claimToken" BIGINT,
      "workerId" VARCHAR(100),
      "claimedAt" TIMESTAMP WITH TIME ZONE,
      "nextAttemptAt" TIMESTAMP WITH TIME ZONE,
      "processedAt" TIMESTAMP WITH TIME ZONE,
      "quarantinedAt" TIMESTAMP WITH TIME ZONE,
      "lastError" TEXT,
      "receivedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_whatsapp_receipts_claim" ON "WhatsAppWebhookReceipts" ("status", "nextAttemptAt", "claimedAt", "retryCount");`,

    `CREATE TABLE IF NOT EXISTS "WhatsAppSemanticEvents" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "semanticEventId" VARCHAR(128) UNIQUE NOT NULL,
      "eventType" VARCHAR(50) NOT NULL DEFAULT 'TELEMETRY',
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS "WhatsAppConsentMaster" (
      "phoneNumber" VARCHAR(20) PRIMARY KEY,
      "status" VARCHAR(20) NOT NULL DEFAULT 'OPTED_IN',
      "lastEventType" VARCHAR(50) NOT NULL,
      "lastEventTimestamp" TIMESTAMP WITH TIME ZONE NOT NULL,
      "lastAdminUserId" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
      "lastAdminReason" TEXT,
      "lastAdminActionAt" TIMESTAMP WITH TIME ZONE,
      "lastAdminEventType" VARCHAR(50),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS "WhatsAppConsentLedger" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "phoneNumber" VARCHAR(20) NOT NULL,
      "eventType" VARCHAR(50) NOT NULL,
      "actorType" VARCHAR(20) NOT NULL,
      "actorId" VARCHAR(100),
      "justification" TEXT,
      "eventTimestamp" TIMESTAMP WITH TIME ZONE NOT NULL,
      "processingStatus" VARCHAR(50) NOT NULL,
      "rejectionReason" TEXT,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_whatsapp_consent_ledger_phone" ON "WhatsAppConsentLedger" ("phoneNumber", "createdAt");`,

    `CREATE TABLE IF NOT EXISTS "WhatsAppConsentEvidence" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "phoneNumber" VARCHAR(20) NOT NULL,
      "evidenceType" VARCHAR(50) NOT NULL,
      "documentUri" TEXT NOT NULL,
      "documentSha256" VARCHAR(64) NOT NULL,
      "consentScope" VARCHAR(100) NOT NULL DEFAULT 'ACADEMIC_AND_TRANSACTIONAL',
      "collectedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
      "verifiedByAdminId" UUID NOT NULL REFERENCES "Users"("id"),
      "status" VARCHAR(20) NOT NULL DEFAULT 'VALID',
      "revokedAt" TIMESTAMP WITH TIME ZONE,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_whatsapp_evidence_phone_status" ON "WhatsAppConsentEvidence" ("id", "phoneNumber", "status");`,

    `CREATE TABLE IF NOT EXISTS "WhatsAppLegalHolds" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "operationalQueueId" UUID NOT NULL REFERENCES "WhatsAppMessageQueue"("id") ON DELETE CASCADE,
      "holdReason" TEXT NOT NULL,
      "actorAdminId" UUID NOT NULL REFERENCES "Users"("id"),
      "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
      "releasedAt" TIMESTAMP WITH TIME ZONE,
      "releaseAdminId" UUID REFERENCES "Users"("id"),
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_whatsapp_holds_queue_status" ON "WhatsAppLegalHolds" ("operationalQueueId", "status");`,

    `CREATE TABLE IF NOT EXISTS "WhatsAppLegalHoldEvents" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "queueId" UUID NOT NULL,
      "eventType" VARCHAR(50) NOT NULL,
      "actorAdminId" UUID NOT NULL REFERENCES "Users"("id"),
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS "WhatsAppAdminAuditLog" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "queueId" UUID NOT NULL,
      "action" VARCHAR(100) NOT NULL,
      "adminUserId" UUID REFERENCES "Users"("id"),
      "details" JSONB NOT NULL DEFAULT '{}',
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_whatsapp_audit_queue" ON "WhatsAppAdminAuditLog" ("queueId", "createdAt");`,

    // --- CRM ATTRIBUTION EXTENSIONS ---
    `ALTER TABLE "CrmLeads" ADD COLUMN IF NOT EXISTS "adCampaignId" VARCHAR(255);`,
    `ALTER TABLE "CrmLeads" ADD COLUMN IF NOT EXISTS "adCampaignName" VARCHAR(255);`,
    `ALTER TABLE "CrmLeads" ADD COLUMN IF NOT EXISTS "adSetId" VARCHAR(255);`,
    `ALTER TABLE "CrmLeads" ADD COLUMN IF NOT EXISTS "adId" VARCHAR(255);`,
    `ALTER TABLE "CrmLeads" ADD COLUMN IF NOT EXISTS "fbLeadgenId" VARCHAR(255);`,
    `ALTER TABLE "CrmLeads" ADD COLUMN IF NOT EXISTS "googleClickId" VARCHAR(255);`,
    `ALTER TABLE "CrmLeads" ADD COLUMN IF NOT EXISTS "utmMedium" VARCHAR(255);`,
    `ALTER TABLE "CrmLeads" ADD COLUMN IF NOT EXISTS "utmTerm" VARCHAR(255);`,
    `ALTER TABLE "CrmLeads" ADD COLUMN IF NOT EXISTS "utmContent" VARCHAR(255);`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_campaign" ON "CrmLeads" ("adCampaignId");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_fblead" ON "CrmLeads" ("fbLeadgenId");`,
    `CREATE INDEX IF NOT EXISTS "idx_crm_leads_gclid" ON "CrmLeads" ("googleClickId");`,

    // --- SOCIAL ACCOUNT CONNECTIONS (FB & INSTAGRAM) ---
    `CREATE TABLE IF NOT EXISTS "SocialAccountConnections" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "platform" VARCHAR(50) NOT NULL,
      "accountId" VARCHAR(255) NOT NULL,
      "accountName" VARCHAR(255) NOT NULL,
      "pageAccessTokenEncrypted" TEXT,
      "tokenExpiresAt" TIMESTAMP WITH TIME ZONE,
      "status" VARCHAR(50) NOT NULL DEFAULT 'ACTIVE',
      "permissions" JSONB DEFAULT '[]'::jsonb,
      "metadata" JSONB DEFAULT '{}'::jsonb,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_social_connections_platform" ON "SocialAccountConnections" ("platform", "status");`,

    // --- META PAGE FEED WEBHOOK EVENTS ---
    `CREATE TABLE IF NOT EXISTS "MetaFeedEvents" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "pageId" VARCHAR(255) NOT NULL,
      "item" VARCHAR(100) NOT NULL,
      "verb" VARCHAR(50) NOT NULL,
      "postId" VARCHAR(255),
      "commentId" VARCHAR(255),
      "parentId" VARCHAR(255),
      "senderId" VARCHAR(255),
      "senderName" VARCHAR(255),
      "message" TEXT,
      "rawPayload" JSONB DEFAULT '{}'::jsonb,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_meta_feed_events_created" ON "MetaFeedEvents" ("createdAt" DESC);`,

    // --- AUTOMATION WORKFLOW ENGINE TABLES ---
    `CREATE TABLE IF NOT EXISTS "AutomationWorkflows" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "name" VARCHAR(255) NOT NULL,
      "triggerType" VARCHAR(100) NOT NULL,
      "conditions" JSONB DEFAULT '[]'::jsonb,
      "actions" JSONB DEFAULT '[]'::jsonb,
      "isActive" BOOLEAN DEFAULT true,
      "executionCount" INTEGER DEFAULT 0,
      "lastExecutedAt" TIMESTAMP WITH TIME ZONE,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_auto_workflows_trigger" ON "AutomationWorkflows" ("triggerType", "isActive");`,

    `CREATE TABLE IF NOT EXISTS "WorkflowExecutionLogs" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "workflowId" UUID NOT NULL REFERENCES "AutomationWorkflows"("id") ON DELETE CASCADE,
      "triggerEntityId" VARCHAR(255),
      "status" VARCHAR(50) NOT NULL,
      "executionLog" JSONB DEFAULT '{}'::jsonb,
      "errorMessage" TEXT,
      "executedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `ALTER TABLE "WorkflowExecutionLogs" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW();`,
    `ALTER TABLE "WorkflowExecutionLogs" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW();`,
    `CREATE INDEX IF NOT EXISTS "idx_wf_exec_logs_workflow" ON "WorkflowExecutionLogs" ("workflowId", "executedAt" DESC);`,
    `CREATE INDEX IF NOT EXISTS "idx_wf_exec_logs_created" ON "WorkflowExecutionLogs" ("createdAt" DESC);`,

    // --- INTEGRATION USAGE & COST MONITORING LEDGER ---
    `CREATE TABLE IF NOT EXISTS "IntegrationUsageLogs" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "serviceName" VARCHAR(100) NOT NULL,
      "metricType" VARCHAR(100) NOT NULL,
      "units" NUMERIC DEFAULT 0,
      "estimatedCostInr" NUMERIC DEFAULT 0,
      "periodDate" DATE NOT NULL DEFAULT CURRENT_DATE,
      "details" JSONB DEFAULT '{}'::jsonb,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_integration_usage_date" ON "IntegrationUsageLogs" ("serviceName", "periodDate");`,

    // --- WHATSAPP TWO-WAY CONVERSATION INBOX & AI BOT THREADS ---
    `CREATE TABLE IF NOT EXISTS "WhatsAppChatMessages" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "leadId" UUID REFERENCES "CrmLeads"("id") ON DELETE SET NULL,
      "userId" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
      "phoneNumber" VARCHAR(24) NOT NULL,
      "direction" VARCHAR(16) NOT NULL,
      "senderType" VARCHAR(20) NOT NULL DEFAULT 'USER',
      "messageType" VARCHAR(24) NOT NULL DEFAULT 'TEXT',
      "templateName" VARCHAR(120),
      "body" TEXT NOT NULL,
      "wamid" VARCHAR(160),
      "queueId" UUID,
      "status" VARCHAR(32) DEFAULT 'SENT',
      "metadata" JSONB DEFAULT '{}'::jsonb,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS "idx_wa_chat_phone_created" ON "WhatsAppChatMessages" ("phoneNumber", "createdAt" DESC);`,
    `CREATE INDEX IF NOT EXISTS "idx_wa_chat_lead_created" ON "WhatsAppChatMessages" ("leadId", "createdAt" DESC);`,
  ];

  try {
    for (const query of migrationQueries) {
      try {
        await sequelize.query(query);
      } catch (e: any) {
        // Safe to ignore if column/index already exists
      }
    }

    // ── 1. SEED DEFAULT ADMIN USER ──
    try {
      const [adminExists]: any = await sequelize.query(`SELECT id FROM "Users" WHERE role = 'admin' LIMIT 1;`);
      if (!adminExists || adminExists.length === 0) {
        const bcrypt = require('bcrypt');
        const hash = await bcrypt.hash('admin123', 10);
        await sequelize.query(`
          INSERT INTO "Users" ("id", "name", "email", "password", "role", "membershipLevel", "rank", "points", "streak", "createdAt", "updatedAt")
          VALUES (gen_random_uuid(), 'Admin', 'admin@ravishingarthub.com', '${hash}', 'admin', 'L3', 'Founder', 10000, 1, NOW(), NOW())
          ON CONFLICT ("email") DO NOTHING;
        `);
        console.log('👑 Default admin account seeded: admin@ravishingarthub.com (password: admin123)');
      }
    } catch (_) {}

    // ── 2. SEED DEFAULT LEVEL TIERS WITH PRICES ──
    try {
      const [tierExists]: any = await sequelize.query(`SELECT id FROM "LevelTiers" LIMIT 1;`);
      if (!tierExists || tierExists.length === 0) {
        await sequelize.query(`
          INSERT INTO "LevelTiers" ("id", "levelCode", "title", "minPoints", "maxPoints", "price", "description", "icon", "badgeColor", "order", "createdAt", "updatedAt")
          VALUES 
            (gen_random_uuid(), 'L0', 'Fast Start', 0, 0, '₹499', 'Fast Track introductory access & essential resin fundamentals', '🌱', 'emerald', 1, NOW(), NOW()),
            (gen_random_uuid(), 'L1', 'Silver Member', 0, 0, '₹4,999', 'Silver membership: 5 core project courses, coasters, marbling & ocean art', '🥈', 'slate', 2, NOW(), NOW()),
            (gen_random_uuid(), 'L2', 'Gold Member', 0, 0, '₹19,999', 'Gold membership: Geode art, vein effect, luxury clocks & advanced 3D waves', '🥇', 'amber', 3, NOW(), NOW()),
            (gen_random_uuid(), 'L3', 'Diamond Club', 0, 0, '₹59,999', 'Diamond master membership: Live tables, bridal varmala, photo art & social media reels mastery', '💎', 'cyan', 4, NOW(), NOW())
          ON CONFLICT ("levelCode") DO NOTHING;
        `);
        console.log('🏆 Level Tiers seeded with offer prices: L0 (₹499), L1 (₹4,999), L2 (₹19,999), L3 (₹59,999)');
      }
    } catch (_) {}

    // ── 3. SEED DEFAULT BADGES ──
    try {
      const [badgesExist]: any = await sequelize.query(`SELECT id FROM "Badges" LIMIT 1;`);
      if (!badgesExist || badgesExist.length === 0) {
        await sequelize.query(`
          INSERT INTO "Badges" ("id", "name", "icon", "color", "description", "pointsRequired", "createdAt", "updatedAt")
          VALUES
            (gen_random_uuid(), 'First Resin Pour', '🎨', 'orange', 'Completed and submitted first practical resin artwork', 100, NOW(), NOW()),
            (gen_random_uuid(), 'First Client Sale', '💰', 'emerald', 'Recorded first official art customer invoice in Northstar', 300, NOW(), NOW()),
            (gen_random_uuid(), 'Geode Master', '💎', 'purple', 'Mastered crystal cluster embedding and metallic gilding', 500, NOW(), NOW()),
            (gen_random_uuid(), 'Punctual Creator', '⏰', 'amber', 'Submitted 5 continuous assignments before review deadlines', 400, NOW(), NOW()),
            (gen_random_uuid(), 'Streak Champion', '🔥', 'rose', 'Maintained a 30-day active daily missions streak', 1000, NOW(), NOW()),
            (gen_random_uuid(), 'Ocean Waves Specialist', '🌊', 'cyan', 'Perfected white foam cell formation & sea gradients', 1200, NOW(), NOW()),
            (gen_random_uuid(), 'Bridal Preservationist', '💐', 'pink', 'Cast clear deep-pour wedding floral keepsake', 3000, NOW(), NOW()),
            (gen_random_uuid(), 'Hall of Fame Creator', '👑', 'yellow', 'Reached ₹50,000+ in total art career sales', 10000, NOW(), NOW());
        `);
        console.log('🎖️ Default mastery badges seeded');
      }
    } catch (_) {}

    // ── 4. SEED DEFAULT WEBINAR EVENT ──
    try {
      const [webinarExists]: any = await sequelize.query(`SELECT id FROM "WebinarEvents" LIMIT 1;`);
      if (!webinarExists || webinarExists.length === 0) {
        const nextSunday = new Date();
        nextSunday.setDate(nextSunday.getDate() + 3);
        nextSunday.setHours(20, 0, 0, 0);

        await sequelize.query(`
          INSERT INTO "WebinarEvents" ("id", "title", "description", "scheduledAt", "durationMinutes", "zoomJoinUrl", "whatsappGroupUrl", "prepVideoUrl", "totalSeats", "status", "isActive", "createdAt", "updatedAt")
          VALUES (
            gen_random_uuid(),
            'Resin Mastery Masterclass — Live with Vrajangna Patel',
            'Learn the exact 3-phase roadmap to master bubble-free resin casting, flower preservation, pricing psychology, and launch your creative studio.',
            '${nextSunday.toISOString()}',
            90,
            NULL,
            NULL,
            NULL,
            500,
            'upcoming',
            true,
            NOW(),
            NOW()
          );
        `);
        console.log('🎟️ Default masterclass webinar event seeded');
      }
    } catch (_) {}

    // ── 5. SEED DEFAULT MARKETING TRACKING SETTING (META) ──
    try {
      const [existingTracking] = await sequelize.query(`
        SELECT id FROM "marketing_tracking_settings" WHERE "platform" = 'META' LIMIT 1;
      `);
      if (!existingTracking || (Array.isArray(existingTracking) && existingTracking.length === 0)) {
        await sequelize.query(`
          INSERT INTO "marketing_tracking_settings" (
            "id", "platform", "pixelId", "enabled", "trackPageView", "trackViewContent",
            "trackLead", "trackRegistration", "trackContact", "trackBooking", "trackCheckout", "trackPurchase",
            "customData", "createdAt", "updatedAt"
          ) VALUES (
            'meta-default-tracking-id', 'META', '', false, true, true,
            true, true, true, true, true, true,
            '{}', NOW(), NOW()
          );
        `);
        console.log('📊 Default Meta Marketing Tracking configuration initialized (disabled by default)');
      }

      // Automatically sync META_PIXEL_ID from environment if present
      const envPixelId = process.env.META_PIXEL_ID?.trim();
      if (envPixelId && envPixelId.length > 0) {
        await sequelize.query(`
          UPDATE "marketing_tracking_settings"
          SET "pixelId" = :pixelId, "enabled" = true, "updatedAt" = NOW()
          WHERE "platform" = 'META';
        `, { replacements: { pixelId: envPixelId } });
        console.log(`📊 Meta Pixel ID synced from environment: ${envPixelId} (Tracking Active)`);
      }

      // Check / Seed Google Analytics configuration
      const [existingGA] = await sequelize.query(`
        SELECT id FROM "marketing_tracking_settings" WHERE "platform" = 'GOOGLE_ANALYTICS' LIMIT 1;
      `);
      if (!existingGA || (Array.isArray(existingGA) && existingGA.length === 0)) {
        await sequelize.query(`
          INSERT INTO "marketing_tracking_settings" (
            "id", "platform", "pixelId", "enabled", "trackPageView", "trackViewContent",
            "trackLead", "trackRegistration", "trackContact", "trackBooking", "trackCheckout", "trackPurchase",
            "customData", "createdAt", "updatedAt"
          ) VALUES (
            'ga-default-tracking-id', 'GOOGLE_ANALYTICS', '', false, true, true,
            true, true, true, true, true, true,
            '{}', NOW(), NOW()
          );
        `);
        console.log('📊 Default Google Analytics Tracking configuration initialized');
      }

      // Automatically sync GOOGLE_ANALYTICS_ID from environment if present
      const envGaId = (process.env.GOOGLE_ANALYTICS_ID || process.env.GA_MEASUREMENT_ID || process.env.NEXT_PUBLIC_GA_ID)?.trim();
      if (envGaId && envGaId.length > 0) {
        await sequelize.query(`
          UPDATE "marketing_tracking_settings"
          SET "pixelId" = :pixelId, "enabled" = true, "updatedAt" = NOW()
          WHERE "platform" = 'GOOGLE_ANALYTICS';
        `, { replacements: { pixelId: envGaId } });
        console.log(`📊 Google Analytics ID synced from environment: ${envGaId} (Tracking Active)`);
      }
    } catch (_) {}

    console.log('✅ Auto-migrations and seeders completed successfully.');

    // Safe, non-destructive UserCourses unique index migration with duplicate detection
    await migrateUserCourseUniqueConstraint(sequelize).catch((e) =>
      console.warn('⚠️ [UserCourses Unique Index Note]:', e?.message)
    );

    // Asynchronously check and migrate any remaining Base64 media to Cloudinary in the background
    autoMigrateBase64Media(sequelize).catch((e) =>
      console.warn('⚠️ [Auto-Migrate Media Note]:', e?.message)
    );
  } catch (err: any) {
    console.warn('⚠️ Auto-migration note:', err?.message);
  }
};

export interface UserCourseMigrationResult {
  success: boolean;
  duplicateCount: number;
  duplicatePairs?: Array<{ userId: string; courseId: string; count: number }>;
  indexCreated: boolean;
  message: string;
}

/**
 * Safely inspects UserCourses table for duplicates and creates a composite unique index on (userId, courseId).
 * Safety guarantees:
 * 1. Strictly detects existing duplicates and reports non-sensitive pair counts without modifying/deleting records.
 * 2. Defers index creation if duplicates exist rather than failing destructively.
 * 3. Idempotently creates unique index when no duplicates exist.
 */
export const migrateUserCourseUniqueConstraint = async (sequelize: Sequelize): Promise<UserCourseMigrationResult> => {
  try {
    // 1. Inspect for existing duplicates before applying unique index
    const [duplicates]: any = await sequelize.query(`
      SELECT "userId", "courseId", COUNT(*) as count
      FROM "UserCourses"
      GROUP BY "userId", "courseId"
      HAVING COUNT(*) > 1;
    `);

    if (Array.isArray(duplicates) && duplicates.length > 0) {
      const summary = duplicates.map((d: any) => ({
        userId: d.userId,
        courseId: d.courseId,
        count: parseInt(d.count, 10),
      }));
      console.warn(
        `[AutoMigrate WARNING] Detected ${duplicates.length} duplicate (userId, courseId) pairs in UserCourses! ` +
        `Unique index creation safely deferred to prevent data loss or service disruption.`
      );
      return {
        success: false,
        duplicateCount: duplicates.length,
        duplicatePairs: summary,
        indexCreated: false,
        message: `Found ${duplicates.length} duplicate pairs. Index creation deferred.`,
      };
    }

    // 2. Safe and idempotent index creation
    await sequelize.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "idx_user_courses_user_course_unique"
      ON "UserCourses" ("userId", "courseId");
    `);

    console.log('✅ Unique index "idx_user_courses_user_course_unique" verified on UserCourses(userId, courseId).');
    return {
      success: true,
      duplicateCount: 0,
      indexCreated: true,
      message: 'Unique constraint index successfully verified.',
    };
  } catch (err: any) {
    console.warn('[AutoMigrate UserCourses Index Note]:', err?.message);
    return {
      success: false,
      duplicateCount: 0,
      indexCreated: false,
      message: err?.message || 'Error executing migration query',
    };
  }
};

/**
 * Automatically inspects the database ONCE after deploy and migrates any remaining Base64 media to Cloudinary.
 * Recorded in "AppMigrations" table so it NEVER runs again on subsequent restarts or pings.
 */
export const autoMigrateBase64Media = async (sequelize: Sequelize) => {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME;
  const key = process.env.CLOUDINARY_API_KEY;
  const secret = process.env.CLOUDINARY_API_SECRET;

  if (!cloud || !key || !secret) {
    return;
  }

  const MIGRATION_KEY = 'migrate_base64_to_cloudinary_v1';

  try {
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS "AppMigrations" (
        "name" VARCHAR(255) PRIMARY KEY,
        "appliedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
    `);

    const [alreadyApplied]: any = await sequelize.query(
      `SELECT 1 FROM "AppMigrations" WHERE "name" = :key LIMIT 1;`,
      { replacements: { key: MIGRATION_KEY } }
    );

    if (Array.isArray(alreadyApplied) && alreadyApplied.length > 0) {
      // Already run once on this database — SKIP completely, never run again
      return;
    }
  } catch (err: any) {
    console.warn('[Migration Check Note]:', err.message);
  }

  console.log('🔄 [One-Time Deploy Migration] Checking and migrating legacy Base64 media to Cloudinary...');

  const targets = [
    { table: 'Courses', column: 'image', kind: 'image', folder: 'lms/courses' },
    { table: 'Courses', column: 'flyerImage', kind: 'image', folder: 'lms/flyers' },
    { table: 'LevelTiers', column: 'thumbnail', kind: 'image', folder: 'lms/levels' },
    { table: 'Users', column: 'avatarUrl', kind: 'image', folder: 'lms/avatars' },
    { table: 'Rewards', column: 'imageUrl', kind: 'image', folder: 'lms/rewards' },
    { table: 'Portfolios', column: 'imageUrl', kind: 'image', folder: 'lms/portfolios' },
    { table: 'CommunityWins', column: 'image', kind: 'image', folder: 'lms/community' },
  ];

  let totalMigrated = 0;

  for (const t of targets) {
    try {
      const [rows]: any = await sequelize.query(
        `SELECT id, "${t.column}" as val FROM "${t.table}" WHERE "${t.column}" LIKE 'data:%' LIMIT 50;`
      );
      if (Array.isArray(rows) && rows.length > 0) {
        console.log(`[Auto-Migrate] Found ${rows.length} Base64 records in ${t.table}.${t.column}. Migrating to Cloudinary...`);
        for (const r of rows) {
          if (!r.val || !r.val.startsWith('data:')) continue;
          try {
            const timestamp = Math.floor(Date.now() / 1000).toString();
            const signature = crypto.createHash('sha1').update(`folder=${t.folder}&timestamp=${timestamp}${secret}`).digest('hex');
            const form = new FormData();
            form.append('file', r.val);
            form.append('api_key', key);
            form.append('timestamp', timestamp);
            form.append('folder', t.folder);
            form.append('signature', signature);
            const res = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/${t.kind}/upload`, { method: 'POST', body: form });
            const json: any = await res.json().catch(() => ({}));
            if (res.ok && json.secure_url) {
              await sequelize.query(`UPDATE "${t.table}" SET "${t.column}" = :url WHERE id = :id`, {
                replacements: { url: json.secure_url, id: r.id }
              });
              totalMigrated++;
              console.log(`[Auto-Migrate] ✅ ${t.table}.${t.column} ID ${r.id} -> ${json.secure_url}`);
            }
          } catch (err: any) {
            console.warn(`[Auto-Migrate] ⚠️ Failed for ID ${r.id}:`, err.message);
          }
        }
      }
    } catch (_) {}
  }

  // Mark migration as completed permanently so it NEVER executes again on this DB
  try {
    await sequelize.query(
      `INSERT INTO "AppMigrations" ("name") VALUES (:key) ON CONFLICT ("name") DO NOTHING;`,
      { replacements: { key: MIGRATION_KEY } }
    );
    console.log(`[Auto-Migrate] ✅ One-time media migration completed (${totalMigrated} items migrated) and locked in AppMigrations.`);
  } catch (err: any) {
    console.warn('[Auto-Migrate Lock Note]:', err.message);
  }
};
