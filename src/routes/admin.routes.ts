import { Router } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';
import {
  getAllStudents,
  getStudentsSummary,
  getStudentById,
  updateStudent,
  deleteStudent,
  addMilestone,
  updateMilestone,
  deleteMilestone,
  getAllMilestones,
  getAllSalesRecords,
  addSalesRecord,
  approveSalesRecord,
  rejectSalesRecord,
  deleteSalesRecord,
  getAllBadges,
  createBadge,
  updateBadge,
  deleteBadge,
  awardBadge,
  removeBadgeFromStudent,
  updateStudentSkills,
  enrollStudentInCourse,
  sendNotification,
  getAllNotifications,
  broadcastNotification,
  getNotificationBroadcasts,
  createCommunityWin,
  getAllCommunityWins,
  deleteCommunityWin,
  getAllLevelTiers,
  createLevelTier,
  updateLevelTier,
  deleteLevelTier,
  getRevenueByTier,
} from '../controllers/admin.controller';
import {
  getAdminTrackingSettings,
  saveAdminTrackingSettings,
  updateAdminTrackingSettings,
  toggleTrackingStatus,
} from '../controllers/marketingTracking.controller';
import {
  getAllOffers,
  createOffer,
  updateOffer,
  toggleOffer,
  deleteOffer,
  getActiveOffers,
} from '../controllers/offer.controller';

const router = Router();

// Public active offers endpoint
router.get('/offers/active', getActiveOffers);

// All admin routes require auth + admin role
router.use(authenticate, requireAdmin);

// Offers Module (Separate Module)
router.get('/offers', getAllOffers);
router.post('/offers', createOffer);
router.put('/offers/:id', updateOffer);
router.patch('/offers/:id/toggle', toggleOffer);
router.delete('/offers/:id', deleteOffer);

// Students
router.get('/students/summary', getStudentsSummary);  // lean array — must be before /:studentId
router.get('/students', getAllStudents);
router.get('/students/:studentId', getStudentById);
router.put('/students/:studentId', updateStudent);
router.delete('/students/:studentId', deleteStudent);

// Milestones
router.get('/milestones', getAllMilestones);
router.post('/students/:studentId/milestones', addMilestone);
router.put('/milestones/:milestoneId', updateMilestone);
router.delete('/milestones/:milestoneId', deleteMilestone);

// Sales Records
router.get('/sales', getAllSalesRecords);
router.post('/students/:studentId/sales', addSalesRecord);
router.put('/sales/:recordId/approve', approveSalesRecord);
router.put('/sales/:recordId/reject', rejectSalesRecord);
router.delete('/sales/:recordId', deleteSalesRecord);

// Badges
router.get('/badges', getAllBadges);
router.post('/badges', createBadge);
router.put('/badges/:badgeId', updateBadge);
router.delete('/badges/:badgeId', deleteBadge);
router.post('/students/:studentId/badges', awardBadge);
router.delete('/students/:studentId/badges/:badgeId', removeBadgeFromStudent);

// Skills
router.put('/students/:studentId/skills', updateStudentSkills);

// Course Enrollment
router.post('/students/:studentId/courses', enrollStudentInCourse);

// Notifications
router.post('/notifications/broadcast', broadcastNotification);
router.post('/students/:studentId/notifications', sendNotification);
router.get('/notifications', getAllNotifications);

// Community Wins
router.post('/community-wins', createCommunityWin);
router.get('/community-wins', getAllCommunityWins);
router.delete('/community-wins/:winId', deleteCommunityWin);

// Level & Tier Settings
router.get('/levels', getAllLevelTiers);
router.post('/levels', createLevelTier);
router.put('/levels/:levelId', updateLevelTier);
router.delete('/levels/:levelId', deleteLevelTier);
router.get('/revenue-by-tier', getRevenueByTier);

// Marketing & Conversion Tracking Settings
router.get('/marketing-tracking', getAdminTrackingSettings);
router.post('/marketing-tracking', saveAdminTrackingSettings);
router.put('/marketing-tracking/:id', updateAdminTrackingSettings);
router.patch('/marketing-tracking/:id/status', toggleTrackingStatus);

export default router;

