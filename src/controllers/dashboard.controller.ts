import { Request, Response } from 'express';
import db from '../models';
import { sequelize } from '../config/database';
import { AuthRequest } from '../middleware/auth.middleware';
import { processStudentStreakAndWeekStatus } from '../utils/streakHelper';
import { canEarnXp } from '../utils/xpHelper';

const { User, Course, Submission, Skill, Badge, Portfolio, Milestone, SalesRecord, Notification, RewardRedemption } = db;


// Turns a CommunityWin row into the JSON sent to the browser:
// hides the list of user ids and adds `likedByMe` for the logged-in user.
const serializeWin = (win: any, userId?: string) => {
  const json = typeof win?.toJSON === 'function' ? win.toJSON() : { ...win };
  const likedBy: string[] = Array.isArray(json.likedBy) ? json.likedBy : [];
  json.likedByMe = Boolean(userId) && likedBy.includes(userId as string);
  delete json.likedBy;
  return json;
};

// In-memory cache for level tiers
let cachedLevelTiers: any[] | null = null;
let levelTierCacheAt = 0;
const LEVEL_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes cache to save DB network transfer (cleared on admin changes)

export function clearLevelTierCache() {
  cachedLevelTiers = null;
  levelTierCacheAt = 0;
}

async function getLevelTiers() {
  const now = Date.now();
  if (cachedLevelTiers && (now - levelTierCacheAt) < LEVEL_CACHE_TTL_MS) {
    return cachedLevelTiers;
  }
  let tiers = await db.LevelTier.findAll({ order: [['order', 'ASC'], ['minPoints', 'ASC']] });
  if (!tiers || tiers.length === 0) {
    const DEFAULT_LEVELS = [
      { code: 'L0', name: 'Fast Track: Resin FastStart Bundle', minPoints: 0, maxPoints: 499, icon: '⚡', badgeColor: 'emerald', order: 0, description: 'Foundations, chemistry, and first creations', price: '₹499' },
      { code: 'L1', name: 'Silver Membership: Explore Membership', minPoints: 500, maxPoints: 4999, icon: '🥈', badgeColor: 'slate', order: 1, description: 'Core techniques, first client sale, and portfolio building', price: '₹4,999' },
      { code: 'L2', name: 'Gold Membership: Master Membership', minPoints: 5000, maxPoints: 9999, icon: '🏆', badgeColor: 'amber', order: 2, description: 'High-ticket geode clocks, bridal preservation, and consistent revenue', price: '₹19,999' },
      { code: 'L3', name: 'Diamond Membership: Renaissance Certification', minPoints: 10000, maxPoints: 49999, icon: '💎', badgeColor: 'cyan', order: 3, description: 'Scale beyond ₹50K/month, furniture river tables, and corporate orders', price: '₹59,999' },
      { code: 'L3+', name: 'Masters Club: Artistry Pinnacle', minPoints: 50000, maxPoints: null, icon: '👑', badgeColor: 'purple', order: 4, description: 'Offline city workshops, mentorship, and signature brand empire', price: 'Exclusive' },
    ];
    await db.LevelTier.bulkCreate(DEFAULT_LEVELS);
    tiers = await db.LevelTier.findAll({ order: [['order', 'ASC'], ['minPoints', 'ASC']] });
  }
  cachedLevelTiers = tiers;
  levelTierCacheAt = now;
  return tiers;
}

export const getAdminStats = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const [totalStudents, activeCourses, pendingAssignments, rewardsDistributed] = await Promise.all([
      User.count({ where: { role: 'student' } }),
      Course.count(),
      Submission.count({ where: { status: 'pending' } }),
      RewardRedemption.count().catch(() => 0),
    ]);
    res.status(200).json({ totalStudents, activeCourses, pendingAssignments, rewardsDistributed });
  } catch (error) {
    console.error('Error fetching admin stats:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
};

export const getStudentStats = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const studentId = req.user?.id;
    if (!studentId) return res.status(401).json({ message: 'Unauthorized' });

    // Fire all independent queries in PARALLEL
    const [student, allCourses, communityWins, levelTiers, notifications] = await Promise.all([
      User.findByPk(studentId, {
        attributes: { exclude: ['password'] },
        include: [
          { model: Skill, as: 'skills' },
          { model: Badge, as: 'badges' },
          { model: Portfolio, as: 'portfolios', attributes: ['id', 'title', 'technique', 'imageUrl', 'feedback', 'createdAt'] },
          { model: Milestone, as: 'milestones', attributes: ['id', 'name', 'completed', 'completedAt', 'order'] },
          { model: SalesRecord, as: 'salesRecords', attributes: ['id', 'amount', 'productName', 'date', 'imageUrl', 'status'] },
          {
            model: Course,
            as: 'courses',
            attributes: ['id', 'title', 'description', 'levelCode', 'image', 'price', 'validityMonths', 'validityStartDate', 'validityEndDate'],
            through: {
              attributes: ['id', 'status', 'progress', 'enrolledAt', 'expiresAt', 'validityMonths'],
            },
          },
        ]
      }),
      Course.findAll({ attributes: ['id', 'title', 'description', 'image', 'flyerImage'] }),
      db.CommunityWin.findAll({ order: [['createdAt', 'DESC']], limit: 5 }),
      getLevelTiers(),
      // Only the latest 30 notifications (was: EVERY notification ever sent, on every page load)
      Notification.findAll({
        where: { userId: studentId },
        attributes: ['id', 'title', 'message', 'type', 'link', 'isRead', 'createdAt'],
        order: [['createdAt', 'DESC']],
        limit: 30,
      }),
    ]);

    if (!student) return res.status(404).json({ message: 'Student not found' });

    const studentLevelRaw = (student.membershipLevel || 'GENERAL').toUpperCase();
    let currentTier: any = null;
    if (studentLevelRaw === 'GENERAL' || studentLevelRaw.includes('GENERAL')) {
      currentTier = {
        code: 'GENERAL',
        name: 'General Member',
        icon: '🌱',
        badgeColor: 'slate',
        order: -1,
        description: 'Direct registered student with preview access',
      };
    } else {
      const matchedTier = levelTiers.find((t: any) => t.code.toUpperCase() === studentLevelRaw);
      currentTier = matchedTier || levelTiers[0];
    }

    const nextMilestone = student.milestones?.find((m: any) => !m.completed);
    const nextGoal = nextMilestone ? `Next Milestone: ${nextMilestone.name}` : 'Complete pending missions';

    // Validity & Expiration check for student
    const now = new Date();
    const membershipExpiresAt = student.membershipExpiresAt ? new Date(student.membershipExpiresAt) : null;
    const isExpired = Boolean(membershipExpiresAt && now > membershipExpiresAt);
    let daysRemaining: number | null = null;
    if (membershipExpiresAt) {
      const diffTime = membershipExpiresAt.getTime() - now.getTime();
      daysRemaining = Math.max(0, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
    }

    // Process streak reset and calculate current week status
    const { streak: calculatedStreak, weekStatus } = await processStudentStreakAndWeekStatus(student);

    // Calculate unified effective points to prevent points / xpPoints desync
    const effectivePoints = Math.max(
      student.points !== undefined && student.points !== null ? Number(student.points) : 0,
      student.xpPoints !== undefined && student.xpPoints !== null ? Number(student.xpPoints) : 0
    );

    // Auto-sync database record if they were out of sync
    if (student.points !== effectivePoints || student.xpPoints !== effectivePoints) {
      student.points = effectivePoints;
      student.xpPoints = effectivePoints;
      student.save().catch((err: any) => console.error('Failed to auto-sync student points in dashboard:', err));
    }

    res.status(200).json({
      points: effectivePoints,
      xpPoints: effectivePoints,
      streak: calculatedStreak,
      weekStatus,
      membershipLevel: student.membershipLevel || currentTier?.name || 'GENERAL',
      currentTier,
      levelTiers,
      rank: student.rank,
      membershipExpiresAt,
      isExpired,
      daysRemaining,
      skills: student.skills,
      badges: student.badges,
      portfolios: student.portfolios,
      milestones: student.milestones,
      salesRecords: student.salesRecords,
      courses: (student as any).courses,
      notifications,
      allCourses,
      communityWins: communityWins.map((w: any) => serializeWin(w, studentId)),
      nextGoal
    });
  } catch (error) {
    console.error('Error fetching student stats:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
};

export const getPublicLevelTiers = async (req: Request, res: Response): Promise<any> => {
  try {
    const levels = await getLevelTiers();
    return res.status(200).json(levels);
  } catch (error) {
    console.error('Error fetching public level tiers:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

export const likeCommunityWin = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });

    // Toggle: first click = like, second click by the SAME user = unlike. One like per user.
    // The row is locked inside a transaction so rapid double-clicks cannot count twice.
    const result = await sequelize.transaction(async (t) => {
      const win = await db.CommunityWin.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
      if (!win) return null;
      const likedBy: string[] = Array.isArray(win.likedBy) ? [...win.likedBy] : [];
      const index = likedBy.indexOf(userId);
      if (index === -1) {
        likedBy.push(userId);
        win.likes = (win.likes || 0) + 1;
      } else {
        likedBy.splice(index, 1);
        win.likes = Math.max(0, (win.likes || 0) - 1);
      }
      win.likedBy = likedBy;
      win.changed('likedBy', true);
      await win.save({ transaction: t });
      return win;
    });

    if (!result) return res.status(404).json({ message: 'Win not found' });
    return res.status(200).json(serializeWin(result, userId));
  } catch (error) {
    console.error('Error liking win:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
};

export const commentCommunityWin = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const { text } = req.body;
    if (!text) return res.status(400).json({ message: 'Comment text is required' });

    const student = await User.findByPk(req.user?.id);
    const authorName = student?.name || 'Student';
    const studentLevel = (student?.membershipLevel || 'GENERAL').toUpperCase();
    if (studentLevel === 'GENERAL' || studentLevel === 'L0') {
      return res.status(403).json({
        message: 'General and Level 0 members have view-only access to the feed. Please upgrade to participate.'
      });
    }

    const win = await db.CommunityWin.findByPk(id);
    if (!win) return res.status(404).json({ message: 'Win not found' });
    win.comments = [...(win.comments || []), { author: authorName, text }];
    win.changed('comments', true);
    await win.save();
    return res.status(200).json(serializeWin(win, req.user?.id));
  } catch (error) {
    console.error('Error commenting win:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
};

export const postCommunityWin = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { achievement, title, salesAmount, technique, imageUrl, image } = req.body;
    const studentId = req.user?.id;
    if (!achievement && !title) return res.status(400).json({ message: 'Achievement text is required' });

    const student = await User.findByPk(studentId);
    // The login token only holds id + role, so the real name must come from the database
    const studentName = student?.name || 'Student';
    const studentLevel = (student?.membershipLevel || 'GENERAL').toUpperCase();
    if (studentLevel === 'GENERAL' || studentLevel === 'L0') {
      return res.status(403).json({
        message: 'General and Level 0 members have view-only access to the community feed. Please upgrade your membership to post.'
      });
    }

    let fullAchievement = achievement || title;
    if (salesAmount) fullAchievement += ` (₹${Number(salesAmount).toLocaleString()} sale!)`;
    if (technique) fullAchievement += ` • Technique: ${technique}`;

    const win = await db.CommunityWin.create({
      userId: studentId,
      studentName,
      achievement: fullAchievement,
      likes: 0,
      image: imageUrl || image || null,
      timeAgo: 'Just now'
    });

    let awardedXp = 0;
    let updatedPoints = 0;
    if (studentId) {
      const student = await User.findByPk(studentId);
      if (student) {
        // L1 (Silver), L2 (Gold), and L3 (Diamond Club) students earn +100 XP from Community Win posts
        const earnsXp = canEarnXp(student);

        if (earnsXp) {
          student.points = (student.points || 0) + 100;
          student.xpPoints = (student.xpPoints || 0) + 100;
          await student.save();
          awardedXp = 100;
          updatedPoints = student.points;
        } else {
          updatedPoints = student.points;
        }
      }
    }

    return res.status(201).json({
      success: true,
      win: serializeWin(win, studentId),
      awardedXp,
      updatedPoints,
      message: awardedXp > 0 ? `🎉 +${awardedXp} XP Awarded for sharing your win!` : 'Post published to Community Feed successfully!'
    });
  } catch (error) {
    console.error('Error creating community win:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
};

// Student / Author: Edit Own Community Win
export const updateCommunityWin = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const studentId = req.user?.id;
    const userRole = req.user?.role;
    const { achievement, title, salesAmount, technique, imageUrl, image } = req.body;

    const win = await db.CommunityWin.findByPk(id);
    if (!win) return res.status(404).json({ message: 'Post not found' });

    const student = await User.findByPk(studentId);
    const isOwner = (win.userId && win.userId === studentId) ||
                    (student && win.studentName && win.studentName.trim().toLowerCase() === student.name.trim().toLowerCase());
    const isAdmin = userRole === 'admin';

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ message: 'You can only edit your own posts' });
    }

    let baseText = (achievement || title || win.achievement || '')
      .replace(/\s*\([₹rRsS\.]*[\d,]+\s+sale!\)/gi, '')
      .replace(/\s*•\s*Technique:\s*[^•\n]+/gi, '')
      .trim();

    let fullAchievement = baseText;
    if (salesAmount) {
      fullAchievement += ` (₹${Number(salesAmount).toLocaleString()} sale!)`;
    }
    if (technique) {
      fullAchievement += ` • Technique: ${technique}`;
    }

    await win.update({
      achievement: fullAchievement,
      image: imageUrl !== undefined ? imageUrl : (image !== undefined ? image : win.image),
    });

    return res.status(200).json({
      success: true,
      message: 'Post updated successfully!',
      win: serializeWin(win, studentId),
    });
  } catch (error) {
    console.error('Error updating community win:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Student / Author: Delete Own Community Win
export const deleteStudentCommunityWin = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const studentId = req.user?.id;
    const userRole = req.user?.role;

    const win = await db.CommunityWin.findByPk(id);
    if (!win) return res.status(404).json({ message: 'Post not found' });

    const student = await User.findByPk(studentId);
    const isOwner = (win.userId && win.userId === studentId) ||
                    (student && win.studentName && win.studentName.trim().toLowerCase() === student.name.trim().toLowerCase());
    const isAdmin = userRole === 'admin';

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ message: 'You can only delete your own posts' });
    }

    await win.destroy();
    return res.status(200).json({ success: true, message: 'Post deleted successfully!' });
  } catch (error) {
    console.error('Error deleting community win:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Student: Add Sale Record for Northstar Tracking System (+100 XP)
export const addStudentSalesRecord = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const studentId = req.user?.id;
    const { amount, productName, date, imageUrl } = req.body;

    if (!studentId) return res.status(401).json({ message: 'Unauthorized' });
    if (!amount || !productName) return res.status(400).json({ message: 'Amount and Product Name are required' });
    if (!imageUrl || !String(imageUrl).trim()) {
      return res.status(400).json({ message: 'Product image is required' });
    }

    const record = await SalesRecord.create({
      userId: studentId,
      amount: parseFloat(amount),
      productName,
      date: date || new Date(),
      imageUrl: String(imageUrl).trim(),
      status: 'pending',
    });

    return res.status(201).json({
      success: true,
      record,
      message: 'Sales record submitted for admin approval! +100 XP will be awarded once approved.'
    });
  } catch (error) {
    console.error('Error adding sales record:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Student: Delete Sale Record
export const deleteStudentSalesRecord = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const studentId = req.user?.id;
    const { id } = req.params;

    if (!studentId) return res.status(401).json({ message: 'Unauthorized' });

    const record = await SalesRecord.findOne({ where: { id, userId: studentId } });
    if (!record) return res.status(404).json({ message: 'Sales record not found' });

    await record.destroy();
    return res.status(200).json({ success: true, message: 'Sales record deleted' });
  } catch (error) {
    console.error('Error deleting sales record:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Public/Student: Get All Active & Upcoming Events from DB
export const getPublicEventsList = async (_req: Request, res: Response): Promise<any> => {
  try {
    const events = await db.WebinarEvent.findAll({
      order: [['scheduledAt', 'ASC']],
    });
    return res.status(200).json({ success: true, data: events });
  } catch (error) {
    console.error('Error fetching events list:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// 6-Step Daily Routine Completion API (+10 XP & keeps Streak active)
export const completeDailyRoutine = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const studentId = req.user?.id;
    if (!studentId) return res.status(401).json({ message: 'Unauthorized' });

    const student = await User.findByPk(studentId);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const todayStr = new Date().toISOString().split('T')[0];

    if ((student as any).lastRoutineDate === todayStr) {
      return res.status(200).json({
        success: true,
        alreadyCompletedToday: true,
        streak: student.streak,
        points: student.points,
        message: 'Daily routine already completed for today!'
      });
    }

    // First time completing today: record active history, increment streak & award +10 XP
    const newStreak = (student.streak || 0) + 1;
    const newPoints = (student.points || 0) + 10;
    const newXp = (student.xpPoints || 0) + 10;

    let activeHistory: string[] = Array.isArray(student.activeDaysHistory) ? student.activeDaysHistory : [];
    if (!activeHistory.includes(todayStr)) {
      activeHistory = [...activeHistory, todayStr];
    }

    await student.update({
      streak: newStreak,
      points: newPoints,
      xpPoints: newXp,
      lastRoutineDate: todayStr,
      activeDaysHistory: activeHistory
    } as any);

    const { weekStatus } = await processStudentStreakAndWeekStatus(student);

    return res.status(200).json({
      success: true,
      alreadyCompletedToday: false,
      streak: newStreak,
      points: newPoints,
      weekStatus,
      xpAwarded: 10,
      message: 'Awesome job! +10 XP awarded and streak kept active!'
    });
  } catch (error) {
    console.error('Error completing daily routine:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// GET community wins (Student/Authenticated) — paginated
// Query params: ?page=1&limit=20
export const getCommunityWins = async (req: Request, res: Response): Promise<any> => {
  try {
    const page = Math.max(1, parseInt(String(req.query.page || 1), 10));
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || 20), 10)));
    const offset = (page - 1) * limit;

    const { count, rows: wins } = await db.CommunityWin.findAndCountAll({
      order: [['createdAt', 'DESC']],
      limit,
      offset,
    });

    const meId = (req as AuthRequest).user?.id;
    return res.status(200).json({
      data: wins.map((w: any) => serializeWin(w, meId)),
      total: count,
      page,
      totalPages: Math.ceil(count / limit),
    });
  } catch (error) {
    console.error('Error fetching community wins:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// GET all public badges (Student / Authenticated users)
export const getPublicBadges = async (req: Request, res: Response): Promise<any> => {
  try {
    const badges = await db.Badge.findAll({
      order: [['pointsRequired', 'ASC']]
    });
    return res.status(200).json(badges);
  } catch (error) {
    console.error('Error fetching public badges:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// In-memory cache for public courses to save Neon DB bandwidth
let cachedPublicCourses: any[] | null = null;
let publicCoursesCacheAt = 0;
const PUBLIC_COURSES_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes cache

export function clearPublicCoursesCache() {
  cachedPublicCourses = null;
  publicCoursesCacheAt = 0;
}

// GET all public courses (For landing page dynamic level mapping)
export const getPublicCourses = async (req: Request, res: Response): Promise<any> => {
  try {
    const now = Date.now();
    if (cachedPublicCourses && (now - publicCoursesCacheAt) < PUBLIC_COURSES_CACHE_TTL_MS) {
      return res.status(200).json(cachedPublicCourses);
    }
    const courses = await db.Course.findAll({
      order: [['order', 'ASC'], ['createdAt', 'ASC']]
    });
    cachedPublicCourses = courses;
    publicCoursesCacheAt = now;
    return res.status(200).json(courses);
  } catch (error) {
    console.error('Error fetching public courses:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// POST / PATCH: Mark notifications as seen/read (Student)
export const markNotificationsAsSeen = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const studentId = req.user?.id;
    if (!studentId) return res.status(401).json({ message: 'Unauthorized' });
    const { notificationId } = req.body || {};
    if (notificationId) {
      await Notification.update({ isRead: true }, { where: { id: notificationId, userId: studentId } });
    } else {
      await Notification.update({ isRead: true }, { where: { userId: studentId, isRead: false } });
    }
    return res.status(200).json({ success: true, message: 'Notifications marked as seen' });
  } catch (error) {
    console.error('Error marking notifications seen:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};