import { Request, Response } from 'express';
import { Op } from 'sequelize';
import db from '../models';
import { AuthRequest } from '../middleware/auth.middleware';
import { canRedeemMerchStore } from '../utils/xpHelper';

const { Reward, RewardRedemption, User, Notification, sequelize } = db;

export const SPREADSHEET_MERCH_ITEMS = [
  {
    title: '30 min 1-on-1 Mentoring Call',
    description: 'Private 1-on-1 strategy & portfolio review session with Vrajangna Patel (Prior booking required).',
    pointCost: 1500,
    imageUrl: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=600&q=80',
  },
  {
    title: 'Custom Artistry Journal with Pen',
    description: 'Premium hardcover resin artist planner & goal tracking journal with signature metallic gel pen.',
    pointCost: 2000,
    imageUrl: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&w=600&q=80',
  },
  {
    title: 'Ravishing Art Physical Merch Kit',
    description: 'Complete 9-Piece Merch Bundle: Badge/Fridge Magnet, Credit Card Goal Card, Lanyard Keychain, A5 Customized Notebook (80 pgs), Corrugated Box, Logo Pen, 8x4 Voucher, A5 Appreciation Card & 20mm Silicone Wrist Band.',
    pointCost: 3000,
    imageUrl: 'https://images.unsplash.com/photo-1513519245088-0e12902e5a38?auto=format&fit=crop&w=600&q=80',
  },
  {
    title: '15% Off Discount Voucher',
    description: 'Redeem 15% discount on any advanced masterclass course or live offline workshop ticket.',
    pointCost: 5000,
    imageUrl: 'https://images.unsplash.com/photo-1607082348824-0a96f2a4b9da?auto=format&fit=crop&w=600&q=80',
  },
  {
    title: '50% OFF Live Ticket + Physical Renaissance Certificate',
    description: '50% discount on live event ticket + physical printed Renaissance Master Certification awarded live on stage during event.',
    pointCost: 10000,
    imageUrl: 'https://images.unsplash.com/photo-1579783902614-a3fb3927b675?auto=format&fit=crop&w=600&q=80',
  },
];

// Get all rewards (store)
export const getRewards = async (req: Request, res: Response): Promise<any> => {
  try {
    let rewards = await Reward.findAll({ order: [['pointCost', 'ASC']] });
    if (!rewards || rewards.length === 0) {
      await Reward.bulkCreate(SPREADSHEET_MERCH_ITEMS);
      rewards = await Reward.findAll({ order: [['pointCost', 'ASC']] });
    }
    return res.status(200).json(rewards);
  } catch (error) {
    console.error('Error fetching rewards:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Admin creates a reward
export const createReward = async (req: Request, res: Response): Promise<any> => {
  try {
    const { title, description, pointCost, imageUrl } = req.body;
    const reward = await Reward.create({ title, description, pointCost: Number(pointCost) || 0, imageUrl });
    return res.status(201).json({ message: 'Reward created', reward });
  } catch (error: any) {
    console.error('Error creating reward:', error);
    return res.status(500).json({ message: error?.message || 'Internal server error' });
  }
};

// Student redeems a reward (L3 Diamond Club Exclusive)
export const redeemReward = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { rewardId } = req.params;
    const studentId = req.user?.id;

    const reward = await Reward.findByPk(rewardId);
    if (!reward) return res.status(404).json({ message: 'Reward not found' });

    const student = await User.findByPk(studentId);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    if (!canRedeemMerchStore(student)) {
      return res.status(403).json({
        message: '🔒 Merch Store redemption is exclusively reserved for Level 3 (Diamond Club) members! You can continue earning XP across all modules, but upgrading to L3 is required to redeem items from the Merch Store.'
      });
    }

    const currentPoints = Math.max(
      student.xpPoints !== undefined && student.xpPoints !== null ? Number(student.xpPoints) : 0,
      student.points !== undefined && student.points !== null ? Number(student.points) : 0
    );

    if (currentPoints < reward.pointCost) {
      return res.status(400).json({ message: `Not enough XP points to redeem this reward. You need ${reward.pointCost - currentPoints} more XP!` });
    }

    // Deduct points safely and record the redemption atomically
    const remainingPoints = Math.max(0, currentPoints - reward.pointCost);
    let redemption: any;

    await sequelize.transaction(async (t: any) => {
      student.points = remainingPoints;
      student.xpPoints = remainingPoints;
      await student.save({ transaction: t });

      redemption = await RewardRedemption.create(
        {
          userId: student.id,
          rewardId: reward.id,
          rewardTitle: reward.title,
          pointCost: reward.pointCost,
          status: 'pending',
          isReadByAdmin: false,
        },
        { transaction: t }
      );
    });

    // Notify admins so they immediately notice the new reward claim
    try {
      const admins = await User.findAll({
        where: { role: 'admin' },
        attributes: ['id'],
      });
      if (Array.isArray(admins) && admins.length > 0) {
        const studentName = student.name || student.email || 'A student';
        await Notification.bulkCreate(
          admins.map((admin: any) => ({
            userId: admin.id,
            title: '🎁 New Reward Claimed!',
            message: `${studentName} redeemed "${reward.title}" (${reward.pointCost.toLocaleString()} XP).`,
            type: 'alert',
            link: '/admin/rewards?tab=claims',
            targetAudience: 'admin',
            isRead: false,
          }))
        );
      }
    } catch (notifyErr) {
      console.warn('Non-blocking admin notification error on reward redemption:', notifyErr);
    }

    return res.status(200).json({
      success: true,
      message: `🎉 Reward "${reward.title}" redeemed successfully! Team Ravishing Art Hub will contact you shortly.`,
      reward,
      redemption,
      newPoints: remainingPoints,
    });
  } catch (error) {
    console.error('Error redeeming reward:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Admin updates a reward
export const updateReward = async (req: Request, res: Response): Promise<any> => {
  try {
    const { rewardId } = req.params;
    const { title, description, pointCost, imageUrl } = req.body;
    const reward = await Reward.findByPk(rewardId);
    if (!reward) return res.status(404).json({ message: 'Reward not found' });

    await reward.update({
      title: title !== undefined ? title : reward.title,
      description: description !== undefined ? description : reward.description,
      pointCost: pointCost !== undefined ? Number(pointCost) : reward.pointCost,
      imageUrl: imageUrl !== undefined ? imageUrl : reward.imageUrl,
    });

    return res.status(200).json({ message: 'Reward updated successfully', reward });
  } catch (error) {
    console.error('Error updating reward:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Admin deletes a reward
export const deleteReward = async (req: Request, res: Response): Promise<any> => {
  try {
    const { rewardId } = req.params;
    const reward = await Reward.findByPk(rewardId);
    if (!reward) return res.status(404).json({ message: 'Reward not found' });

    await reward.destroy();
    return res.status(200).json({ message: 'Reward deleted successfully' });
  } catch (error) {
    console.error('Error deleting reward:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Student: Get own reward redemptions
export const getMyRedemptions = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const studentId = req.user?.id;
    const redemptions = await RewardRedemption.findAll({
      where: { userId: studentId },
      include: [
        {
          model: Reward,
          as: 'reward',
          attributes: ['id', 'title', 'description', 'pointCost', 'imageUrl'],
          required: false,
        },
      ],
      order: [['createdAt', 'DESC']],
    });
    return res.status(200).json(redemptions);
  } catch (error) {
    console.error('Error fetching student redemptions:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Admin: Get all redeemed rewards AND students who have unlocked rewards by XP
export const getAdminRewardRedemptions = async (req: Request, res: Response): Promise<any> => {
  try {
    const { search } = req.query;

    const [allRedemptions, allRewards, students] = await Promise.all([
      RewardRedemption.findAll({
        include: [
          {
            model: User,
            as: 'student',
            attributes: ['id', 'name', 'email', 'phone', 'membershipLevel', 'avatarUrl', 'points', 'xpPoints'],
            required: false,
          },
          {
            model: Reward,
            as: 'reward',
            attributes: ['id', 'title', 'description', 'pointCost', 'imageUrl'],
            required: false,
          },
        ],
        order: [['createdAt', 'DESC']],
      }),
      Reward.findAll({ order: [['pointCost', 'ASC']] }),
      User.findAll({
        where: { role: 'student' },
        attributes: ['id', 'name', 'email', 'phone', 'membershipLevel', 'rank', 'avatarUrl', 'points', 'xpPoints'],
      }),
    ]);

    // Build a quick lookup of already-redeemed (userId:rewardId) pairs
    const redeemedSet = new Set(
      allRedemptions.map((r: any) => `${r.userId}:${r.rewardId}`)
    );

    // Compute which students have unlocked which rewards (studentPoints >= reward.pointCost)
    const unlockedList: any[] = [];
    for (const student of students as any[]) {
      const studentPoints = Math.max(
        Number(student.xpPoints || 0),
        Number(student.points || 0)
      );
      if (studentPoints <= 0) continue;

      const eligibleL3 = canRedeemMerchStore(student);
      for (const reward of allRewards as any[]) {
        if (studentPoints >= Number(reward.pointCost || 0)) {
          unlockedList.push({
            id: `unlocked-${student.id}-${reward.id}`,
            userId: student.id,
            rewardId: reward.id,
            rewardTitle: reward.title,
            pointCost: reward.pointCost,
            studentPoints,
            canRedeem: eligibleL3,
            alreadyRedeemed: redeemedSet.has(`${student.id}:${reward.id}`),
            student: {
              id: student.id,
              name: student.name,
              email: student.email,
              phone: student.phone,
              membershipLevel: student.membershipLevel,
              avatarUrl: student.avatarUrl,
              points: student.points,
              xpPoints: student.xpPoints,
            },
            reward: {
              id: reward.id,
              title: reward.title,
              description: reward.description,
              pointCost: reward.pointCost,
              imageUrl: reward.imageUrl,
            },
          });
        }
      }
    }

    // Sort unlocked list by highest student XP first, then highest reward cost
    unlockedList.sort((a, b) => b.studentPoints - a.studentPoints || b.pointCost - a.pointCost);

    const q = typeof search === 'string' ? search.trim().toLowerCase() : '';
    const filterBySearch = (item: any) => {
      if (!q) return true;
      const s = item.student;
      return (
        (item.rewardTitle && item.rewardTitle.toLowerCase().includes(q)) ||
        (s?.name && s.name.toLowerCase().includes(q)) ||
        (s?.email && s.email.toLowerCase().includes(q)) ||
        (s?.phone && String(s.phone).toLowerCase().includes(q))
      );
    };

    const filteredRedemptions = allRedemptions.filter(filterBySearch);
    const filteredUnlocked = unlockedList.filter(filterBySearch);

    const [unreadCount, totalPointsRedeemed] = await Promise.all([
      RewardRedemption.count({ where: { isReadByAdmin: false } }),
      RewardRedemption.sum('pointCost', { where: { status: { [Op.ne]: 'cancelled' } } }),
    ]);

    return res.status(200).json({
      redemptions: filteredRedemptions,
      unlocked: filteredUnlocked,
      summary: {
        totalRedeemed: allRedemptions.length,
        totalUnlocked: unlockedList.length,
        unreadCount,
        totalPointsRedeemed: Number(totalPointsRedeemed || 0),
      },
    });
  } catch (error) {
    console.error('Error fetching admin reward redemptions:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Admin: Lightweight unread/pending count for nav badge & notice
export const getAdminUnreadRedemptionCount = async (req: Request, res: Response): Promise<any> => {
  try {
    const [unreadCount, pendingCount] = await Promise.all([
      RewardRedemption.count({ where: { isReadByAdmin: false } }),
      RewardRedemption.count({ where: { status: 'pending' } }),
    ]);
    return res.status(200).json({ unreadCount, pendingCount });
  } catch (error) {
    console.error('Error fetching unread redemption count:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Admin: Update redemption status / notes and notify student
export const updateRewardRedemptionStatus = async (req: Request, res: Response): Promise<any> => {
  try {
    const { redemptionId } = req.params;
    const { status, adminNotes } = req.body;

    const redemption = await RewardRedemption.findByPk(redemptionId);
    if (!redemption) {
      return res.status(404).json({ message: 'Reward redemption record not found' });
    }

    const allowedStatuses = ['pending', 'approved', 'fulfilled', 'cancelled'];
    const previousStatus = redemption.status;
    const nextStatus = status && allowedStatuses.includes(status) ? status : redemption.status;

    await redemption.update({
      status: nextStatus,
      adminNotes: adminNotes !== undefined ? adminNotes : redemption.adminNotes,
      isReadByAdmin: true,
      fulfilledAt: nextStatus === 'fulfilled' ? redemption.fulfilledAt || new Date() : redemption.fulfilledAt,
    });

    // Notify student when admin approves or fulfills their reward
    if (previousStatus !== nextStatus && (nextStatus === 'approved' || nextStatus === 'fulfilled')) {
      try {
        await Notification.create({
          userId: redemption.userId,
          title:
            nextStatus === 'fulfilled'
              ? '🎉 Your Reward Has Been Fulfilled!'
              : '✅ Your Reward Claim Was Approved!',
          message:
            nextStatus === 'fulfilled'
              ? `Your redeemed reward "${redemption.rewardTitle}" has been fulfilled/dispatched.${adminNotes ? ` Note: ${adminNotes}` : ''}`
              : `Your redeemed reward "${redemption.rewardTitle}" has been approved by the team.${adminNotes ? ` Note: ${adminNotes}` : ''}`,
          type: 'info',
          link: '/student/rewards',
          isRead: false,
        });
      } catch (notifyErr) {
        console.warn('Non-blocking student notification error:', notifyErr);
      }
    }

    const updated = await RewardRedemption.findByPk(redemption.id, {
      include: [
        {
          model: User,
          as: 'student',
          attributes: ['id', 'name', 'email', 'phone', 'membershipLevel', 'avatarUrl', 'points', 'xpPoints'],
          required: false,
        },
        {
          model: Reward,
          as: 'reward',
          attributes: ['id', 'title', 'description', 'pointCost', 'imageUrl'],
          required: false,
        },
      ],
    });

    return res.status(200).json({ message: 'Redemption updated successfully', redemption: updated });
  } catch (error) {
    console.error('Error updating reward redemption:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Admin: Mark all unread redemptions as noticed/read
export const markAllRedemptionsRead = async (req: Request, res: Response): Promise<any> => {
  try {
    await RewardRedemption.update({ isReadByAdmin: true }, { where: { isReadByAdmin: false } });
    return res.status(200).json({ success: true, message: 'All reward claims marked as noticed' });
  } catch (error) {
    console.error('Error marking redemptions as read:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};
