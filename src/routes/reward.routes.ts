import { Router } from 'express';
import {
  getRewards,
  createReward,
  redeemReward,
  updateReward,
  deleteReward,
  getMyRedemptions,
  getAdminRewardRedemptions,
  getAdminUnreadRedemptionCount,
  updateRewardRedemptionStatus,
  markAllRedemptionsRead,
} from '../controllers/reward.controller';
import { authenticate, authorize } from '../middleware/auth.middleware';

const router = Router();

// Everyone can view rewards
router.get('/', authenticate, getRewards);

// Student: view own redemptions
router.get('/my-redemptions', authenticate, authorize(['student']), getMyRedemptions);

// Admin: view & manage student reward redemptions/claims
router.get('/admin/redemptions', authenticate, authorize(['admin']), getAdminRewardRedemptions);
router.get('/admin/redemptions/unread-count', authenticate, authorize(['admin']), getAdminUnreadRedemptionCount);
router.patch('/admin/redemptions/mark-read', authenticate, authorize(['admin']), markAllRedemptionsRead);
router.patch('/admin/redemptions/:redemptionId', authenticate, authorize(['admin']), updateRewardRedemptionStatus);

// Admin can create, update, delete rewards
router.post('/', authenticate, authorize(['admin']), createReward);
router.put('/:rewardId', authenticate, authorize(['admin']), updateReward);
router.delete('/:rewardId', authenticate, authorize(['admin']), deleteReward);

// Students can redeem rewards
router.post('/:rewardId/redeem', authenticate, authorize(['student']), redeemReward);

export default router;
