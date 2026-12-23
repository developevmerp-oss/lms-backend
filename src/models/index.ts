import { Sequelize } from 'sequelize';
import { sequelize } from '../config/database';
import User from './user';
import Course from './course';
import Chapter from './chapter';
import Assignment from './assignment';
import Submission from './submission';
import Reward from './reward';
import RewardRedemption from './rewardRedemption';
import Certificate from './certificate';

// New Gamification & Tracking Models
import Skill from './skill';
import Badge from './badge';
import UserBadge from './userBadge';
import UserCourse from './userCourse';
import Portfolio from './portfolio';
import Milestone from './milestone';
import SalesRecord from './salesRecord';
import Notification from './notification';
import CommunityWin from './communityWin';
import LevelTier from './levelTier';
import WebinarRegistration from './webinarRegistration';
import WebinarEvent from './webinarEvent';
import LiveClass from './liveClass';
import ClassAttendance from './classAttendance';
import LevelOffer from './levelOffer';
import PaymentTransaction from './paymentTransaction';
import StudentInstallmentPlan from './studentInstallmentPlan';
import MarketingTrackingSetting from './marketingTrackingSetting';
import IntegrationSetting from './integrationSetting';
import OneToOneSession from './oneToOneSession';
import OneToOneSlot from './oneToOneSlot';
import OneToOneRefund from './oneToOneRefund';
import OneToOneInvoice from './oneToOneInvoice';
import { OneToOneSetting } from './oneToOneAvailability';
import CrmLead from './crmLead';
import CrmActivity from './crmActivity';
import CrmFollowUp from './crmFollowUp';
import CrmLeadWebinarRegistration from './crmLeadWebinarRegistration';

// Marketing, Automation & Social Models
import SocialAccountConnection from './socialAccountConnection';
import AutomationWorkflow from './automationWorkflow';
import WorkflowExecutionLog from './workflowExecutionLog';
import IntegrationUsageLog from './integrationUsageLog';

// WhatsApp Subsystem Models (Phase 1)
import WhatsAppMessageQueue from './whatsAppMessageQueue';
import WhatsAppWebhookReceipt from './whatsAppWebhookReceipt';
import WhatsAppConsentMaster from './whatsAppConsentMaster';
import WhatsAppConsentLedger from './whatsAppConsentLedger';
import WhatsAppConsentEvidence from './whatsAppConsentEvidence';
import WhatsAppLegalHold from './whatsAppLegalHold';
import WhatsAppAdminAuditLog from './whatsAppAdminAuditLog';

const db: any = {};

db.Sequelize = Sequelize;
db.sequelize = sequelize;

// Add models to db object
db.User = User;
db.Course = Course;
db.Chapter = Chapter;
db.Assignment = Assignment;
db.Submission = Submission;
db.Reward = Reward;
db.RewardRedemption = RewardRedemption;
db.Certificate = Certificate;

db.Skill = Skill;
db.Badge = Badge;
db.UserBadge = UserBadge;
db.UserCourse = UserCourse;
db.Portfolio = Portfolio;
db.Milestone = Milestone;
db.SalesRecord = SalesRecord;
db.Notification = Notification;
db.CommunityWin = CommunityWin;
db.LevelTier = LevelTier;
db.WebinarRegistration = WebinarRegistration;
db.WebinarEvent = WebinarEvent;
db.LiveClass = LiveClass;
db.ClassAttendance = ClassAttendance;
db.LevelOffer = LevelOffer;
db.PaymentTransaction = PaymentTransaction;
db.StudentInstallmentPlan = StudentInstallmentPlan;
db.MarketingTrackingSetting = MarketingTrackingSetting;
db.IntegrationSetting = IntegrationSetting;
db.OneToOneSession = OneToOneSession;
db.OneToOneSlot = OneToOneSlot;
db.OneToOneRefund = OneToOneRefund;
db.OneToOneInvoice = OneToOneInvoice;
db.OneToOneSetting = OneToOneSetting;
db.CrmLead = CrmLead;
db.CrmActivity = CrmActivity;
db.CrmFollowUp = CrmFollowUp;
db.CrmLeadWebinarRegistration = CrmLeadWebinarRegistration;

db.SocialAccountConnection = SocialAccountConnection;
db.AutomationWorkflow = AutomationWorkflow;
db.WorkflowExecutionLog = WorkflowExecutionLog;
db.IntegrationUsageLog = IntegrationUsageLog;

// WhatsApp Subsystem Models
db.WhatsAppMessageQueue = WhatsAppMessageQueue;
db.WhatsAppWebhookReceipt = WhatsAppWebhookReceipt;
db.WhatsAppConsentMaster = WhatsAppConsentMaster;
db.WhatsAppConsentLedger = WhatsAppConsentLedger;
db.WhatsAppConsentEvidence = WhatsAppConsentEvidence;
db.WhatsAppLegalHold = WhatsAppLegalHold;
db.WhatsAppAdminAuditLog = WhatsAppAdminAuditLog;

// Setup manual associations
User.hasOne(Skill, { foreignKey: 'userId', as: 'skills' });
Skill.belongsTo(User, { foreignKey: 'userId' });

User.belongsToMany(Badge, { through: UserBadge, foreignKey: 'userId', as: 'badges' });
Badge.belongsToMany(User, { through: UserBadge, foreignKey: 'badgeId', as: 'users' });

User.belongsToMany(Course, { through: UserCourse, foreignKey: 'userId', as: 'courses' });
Course.belongsToMany(User, { through: UserCourse, foreignKey: 'courseId', as: 'users' });

User.hasMany(Portfolio, { foreignKey: 'userId', as: 'portfolios' });
Portfolio.belongsTo(User, { foreignKey: 'userId' });

User.hasMany(Milestone, { foreignKey: 'userId', as: 'milestones' });
Milestone.belongsTo(User, { foreignKey: 'userId' });

User.hasMany(SalesRecord, { foreignKey: 'userId', as: 'salesRecords' });
SalesRecord.belongsTo(User, { foreignKey: 'userId' });

User.hasMany(PaymentTransaction, { foreignKey: 'userId', as: 'paymentTransactions' });
PaymentTransaction.belongsTo(User, { foreignKey: 'userId', as: 'user' });

User.hasMany(Notification, { foreignKey: 'userId', as: 'notifications' });
Notification.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// Reward Redemptions
User.hasMany(RewardRedemption, { foreignKey: 'userId', as: 'rewardRedemptions' });
RewardRedemption.belongsTo(User, { foreignKey: 'userId', as: 'student' });

Reward.hasMany(RewardRedemption, { foreignKey: 'rewardId', as: 'redemptions' });
RewardRedemption.belongsTo(Reward, { foreignKey: 'rewardId', as: 'reward' });

// Student Installment Plans
User.hasMany(StudentInstallmentPlan, { foreignKey: 'userId', as: 'installmentPlans' });
StudentInstallmentPlan.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// Webinar associations
WebinarEvent.hasMany(WebinarRegistration, { foreignKey: 'webinarEventId', as: 'registrations' });
WebinarRegistration.belongsTo(WebinarEvent, { foreignKey: 'webinarEventId', as: 'webinarEvent' });

// Live Class & Attendance associations
LiveClass.hasMany(ClassAttendance, { foreignKey: 'classId', as: 'attendances' });
ClassAttendance.belongsTo(LiveClass, { foreignKey: 'classId', as: 'class' });

User.hasMany(ClassAttendance, { foreignKey: 'userId', as: 'classAttendances' });
ClassAttendance.belongsTo(User, { foreignKey: 'userId', as: 'user' });

OneToOneSession.belongsTo(User, { foreignKey: 'studentId', as: 'student', constraints: false });

// CRM Associations
CrmLead.hasMany(CrmActivity, { foreignKey: 'leadId', as: 'activities' });
CrmActivity.belongsTo(CrmLead, { foreignKey: 'leadId', as: 'lead' });

CrmLead.hasMany(CrmFollowUp, { foreignKey: 'leadId', as: 'followUps' });
CrmFollowUp.belongsTo(CrmLead, { foreignKey: 'leadId', as: 'lead' });

CrmLead.belongsToMany(WebinarRegistration, {
  through: CrmLeadWebinarRegistration,
  foreignKey: 'leadId',
  otherKey: 'webinarRegistrationId',
  as: 'webinarRegistrations',
});
WebinarRegistration.belongsToMany(CrmLead, {
  through: CrmLeadWebinarRegistration,
  foreignKey: 'webinarRegistrationId',
  otherKey: 'leadId',
  as: 'crmLeads',
});

CrmLead.hasMany(CrmLeadWebinarRegistration, { foreignKey: 'leadId', as: 'webinarMappings' });
CrmLeadWebinarRegistration.belongsTo(CrmLead, { foreignKey: 'leadId', as: 'lead' });
CrmLeadWebinarRegistration.belongsTo(WebinarRegistration, { foreignKey: 'webinarRegistrationId', as: 'registration' });
CrmLeadWebinarRegistration.belongsTo(WebinarEvent, { foreignKey: 'webinarEventId', as: 'webinarEvent' });

CrmLead.belongsTo(User, { foreignKey: 'assignedAdminId', as: 'assignedAdmin' });
CrmLead.belongsTo(User, { foreignKey: 'convertedStudentId', as: 'convertedStudent' });
CrmLead.belongsTo(PaymentTransaction, { foreignKey: 'convertedTransactionId', as: 'convertedTransaction' });

AutomationWorkflow.hasMany(WorkflowExecutionLog, { foreignKey: 'workflowId', as: 'executionLogs' });
WorkflowExecutionLog.belongsTo(AutomationWorkflow, { foreignKey: 'workflowId', as: 'workflow' });

// Setup associations
Object.keys(db).forEach((modelName) => {
  if (db[modelName].associate) {
    db[modelName].associate(db);
  }
});

export default db;
