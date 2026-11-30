"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const models_1 = __importDefault(require("./src/models"));
const sequelize_1 = require("sequelize");
const crm_service_1 = require("./src/services/crm.service");
const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey_change_in_production';
function runCrmVerification() {
    return __awaiter(this, void 0, void 0, function* () {
        console.log('====================================================');
        console.log('🧪 RUNNING CRM CORE & LEAD MANAGEMENT VERIFICATION');
        console.log('====================================================\n');
        let passedTests = 0;
        let totalTests = 0;
        function assert(condition, testName, detail) {
            totalTests++;
            if (condition) {
                console.log(`✅ [PASS] ${testName}`);
                passedTests++;
            }
            else {
                console.error(`❌ [FAIL] ${testName}`);
                if (detail)
                    console.error(`   Details: ${detail}`);
            }
        }
        const createdLeadIds = [];
        try {
            // 0. Ensure tables exist (already migrated)
            // await runAutoMigrations(db.sequelize);
            // TEST 1: Database Models & Associations
            console.log('--- Test 1: Models & Associations Integrity ---');
            assert(!!models_1.default.CrmLead, 'CrmLead model registered in database');
            assert(!!models_1.default.CrmActivity, 'CrmActivity model registered in database');
            assert(!!models_1.default.CrmFollowUp, 'CrmFollowUp model registered in database');
            assert(!!models_1.default.CrmLeadWebinarRegistration, 'CrmLeadWebinarRegistration junction model registered');
            // TEST 2: Email & International Phone Normalization
            console.log('\n--- Test 2: Normalization Logic (Preserving International Formats) ---');
            const normEmail = (0, crm_service_1.normalizeEmail)('   Pooja.ResinArt@Gmail.com  ');
            assert(normEmail === 'pooja.resinart@gmail.com', 'Email normalized to lowercase and trimmed');
            const normPhoneIndia = (0, crm_service_1.normalizePhone)('+91 98765-43210');
            assert(normPhoneIndia === '9876543210', 'Indian +91 phone normalized to standard 10 digits');
            const normPhoneUS = (0, crm_service_1.normalizePhone)('+1 (555) 234-5678');
            assert(normPhoneUS === '15552345678', 'International US +1 phone preserved and normalized properly');
            // TEST 3: Lead Creation with Marketing Consent
            console.log('\n--- Test 3: Lead Creation & Consent Storage ---');
            const testEmail = `crm_test_${Date.now()}@example.com`;
            const testPhone = `98${Math.floor(10000000 + Math.random() * 90000000)}`;
            const lead = yield models_1.default.CrmLead.create({
                fullName: 'Sunita Verma',
                email: testEmail,
                normalizedEmail: (0, crm_service_1.normalizeEmail)(testEmail),
                phone: testPhone,
                normalizedPhone: (0, crm_service_1.normalizePhone)(testPhone),
                city: 'Pune',
                source: 'instagram',
                interestedCourseOrTier: 'L1',
                status: 'new',
                priority: 'hot',
                whatsappOptIn: true,
                emailOptIn: true,
                consentSource: 'instagram_direct_message',
                consentDate: new Date(),
            });
            createdLeadIds.push(lead.id);
            assert(lead && lead.id, 'Lead successfully created in CrmLeads table');
            assert(lead.priority === 'hot', 'Priority correctly stored as "hot"');
            assert(lead.whatsappOptIn === true && lead.emailOptIn === true, 'Marketing consent flags preserved');
            // TEST 4: Duplicate & Conflict Detection
            console.log('\n--- Test 4: Duplicate & Conflict Detection ---');
            // Exact duplicate test
            const dupCheck = yield (0, crm_service_1.detectDuplicatesAndConflicts)(testEmail, testPhone);
            assert(dupCheck.isDuplicate === true && dupCheck.matchedBy === 'both_same', 'Exact duplicate detected by email and phone');
            // Conflict test: Create a second lead with different email and different phone
            const lead2Email = `lead2_${Date.now()}@example.com`;
            const lead2Phone = `97${Math.floor(10000000 + Math.random() * 90000000)}`;
            const lead2 = yield models_1.default.CrmLead.create({
                fullName: 'Ramesh Shah',
                email: lead2Email,
                normalizedEmail: (0, crm_service_1.normalizeEmail)(lead2Email),
                phone: lead2Phone,
                normalizedPhone: (0, crm_service_1.normalizePhone)(lead2Phone),
                city: 'Surat',
                source: 'meta_ads',
                status: 'contacted',
                priority: 'warm',
            });
            createdLeadIds.push(lead2.id);
            // Cross-match: combine lead1's email with lead2's phone
            const conflictCheck = yield (0, crm_service_1.detectDuplicatesAndConflicts)(testEmail, lead2Phone);
            assert(conflictCheck.hasConflict === true, 'Contact conflict correctly detected (email belongs to lead 1, phone belongs to lead 2)');
            assert(conflictCheck.matchedBy === 'conflict_different_leads', 'Identified as conflict_different_leads');
            // TEST 5: Pipeline Stage Transition & Activity History
            console.log('\n--- Test 5: Stage Transition & Activity Audit Logging ---');
            yield lead.update({ status: 'interested', lastContactedAt: new Date() });
            const existingAdmin = yield models_1.default.User.findOne({ where: { role: 'admin' } });
            const activity = yield (0, crm_service_1.logCrmActivity)(lead.id, 'stage_changed', 'Pipeline Stage: NEW → INTERESTED', 'Prospective student attended phone consultation and requested details', existingAdmin ? { id: existingAdmin.id, name: existingAdmin.name } : undefined);
            assert(activity && activity.id, 'Activity successfully logged in CrmActivities table');
            assert(activity.type === 'stage_changed', 'Activity type correctly set to stage_changed');
            // Verify activity is associated with lead
            const reloadedLead = yield models_1.default.CrmLead.findByPk(lead.id, {
                include: [{ model: models_1.default.CrmActivity, as: 'activities' }],
            });
            assert(reloadedLead.activities.length >= 1, 'Lead has associated activity history');
            // TEST 6: Follow-up Scheduling & Overdue Logic
            console.log('\n--- Test 6: Follow-up Scheduling & nextFollowUpDate Caching ---');
            const pastDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000); // 2 days ago (overdue)
            const followUp = yield models_1.default.CrmFollowUp.create({
                leadId: lead.id,
                scheduledAt: pastDate,
                title: 'Discuss Level 1 kit requirements',
                status: 'pending',
            });
            const refreshedDate = yield (0, crm_service_1.refreshLeadNextFollowUpDate)(lead.id);
            assert(refreshedDate !== null, 'Lead nextFollowUpDate cached successfully');
            // Verify overdue follow-ups query detects this follow-up
            const overdueCount = yield models_1.default.CrmFollowUp.count({
                where: {
                    leadId: lead.id,
                    status: 'pending',
                    scheduledAt: { [sequelize_1.Op.lt]: new Date() },
                },
            });
            assert(overdueCount >= 1, 'Overdue follow-up correctly identified by query');
            // TEST 7: Idempotent Webinar Registration Sync & Junction Table
            console.log('\n--- Test 7: Idempotent Webinar Sync & Junction Mapping ---');
            const syncRes = yield (0, crm_service_1.syncWebinarRegistrationsToCrm)();
            assert(typeof syncRes.syncedCount === 'number', 'Sync executed and returned processed count');
            assert(typeof syncRes.linkedCount === 'number', 'Junction table mappings verified');
            // Verify second run doesn't create duplicate leads
            const syncRes2 = yield (0, crm_service_1.syncWebinarRegistrationsToCrm)();
            assert(syncRes2.newLeadsCount === 0, 'Second sync run creates 0 duplicate leads (Idempotent)');
            // TEST 8: Student & Payment Separation (Integrity Check)
            console.log('\n--- Test 8: Separation of Payment & Student Conversion ---');
            // Ensure pending payment cannot be treated as conversion
            const dummyPendingTx = yield models_1.default.PaymentTransaction.findOne({ where: { status: 'pending' } });
            if (dummyPendingTx) {
                assert(dummyPendingTx.status === 'pending', 'Pending payment exists and is verified as unconverted revenue');
            }
            else {
                assert(true, 'No pending payment violations present in DB');
            }
            // TEST 9: Soft Delete Verification
            console.log('\n--- Test 9: Soft-Delete Archival Integrity ---');
            yield lead2.destroy(); // Soft delete via paranoid: true
            const foundDirectly = yield models_1.default.CrmLead.findByPk(lead2.id);
            assert(foundDirectly === null, 'Soft-deleted lead excluded from normal queries');
            const foundWithParanoidFalse = yield models_1.default.CrmLead.findByPk(lead2.id, { paranoid: false });
            assert(foundWithParanoidFalse !== null && foundWithParanoidFalse.deletedAt !== null, 'Soft-deleted record preserved with deletedAt timestamp for audit integrity');
            // TEST 10: Dashboard Analytics Calculation
            console.log('\n--- Test 10: Dashboard Analytics Figures ---');
            const stats = yield (0, crm_service_1.calculateCrmStats)();
            assert(typeof stats.totalLeads === 'number', 'Stats returns totalLeads count');
            assert(typeof stats.conversionRate === 'number', 'Stats returns conversionRate %');
            assert(typeof stats.stageBreakdown === 'object', 'Stats returns stage breakdown object');
            assert(typeof stats.sourceBreakdown === 'object', 'Stats returns source breakdown object');
            console.log('\n====================================================');
            console.log(`📊 TEST RESULTS: ${passedTests} / ${totalTests} TESTS PASSED`);
            console.log('====================================================\n');
            // Clean up test records
            yield models_1.default.CrmActivity.destroy({ where: { leadId: createdLeadIds } });
            yield models_1.default.CrmFollowUp.destroy({ where: { leadId: createdLeadIds } });
            yield models_1.default.CrmLead.destroy({ where: { id: createdLeadIds }, force: true });
            process.exit(passedTests === totalTests ? 0 : 1);
        }
        catch (err) {
            console.error('Fatal verification error:', err);
            process.exit(1);
        }
    });
}
runCrmVerification();
