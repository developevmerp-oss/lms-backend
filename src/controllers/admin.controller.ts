import { Request, Response } from 'express';
import { Op } from 'sequelize';
import db from '../models';
import { AuthRequest } from '../middleware/auth.middleware';
import { clearLevelTierCache } from './dashboard.controller';
import { sendWhatsAppNotification } from '../services/whatsAppOutbound.service';

const { User, Skill, Badge, UserBadge, Portfolio, Milestone, SalesRecord, Course, UserCourse, Notification, CommunityWin, LevelTier, Submission, ClassAttendance, WebinarRegistration } = db;

// ── Pagination helper ──────────────────────────────────────────────────────
// Parses ?page=1&limit=20 from query string and returns { page, limit, offset }
const parsePagination = (query: any, defaultLimit = 20) => {
  const page = Math.max(1, parseInt(String(query.page || 1), 10));
  const limit = Math.min(100, Math.max(1, parseInt(String(query.limit || defaultLimit), 10)));
  const offset = (page - 1) * limit;
  return { page, limit, offset };
};

// ===== STUDENT MANAGEMENT =====

// GET all students — paginated, searchable, and filterable
// Query params: ?page=1&limit=20&search=name_or_email&level=L1
export const getAllStudents = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { page, limit, offset } = parsePagination(req.query, 20);
    const { search, level } = req.query;

    const where: any = { role: 'student' };

    // Search by name or email
    if (search && String(search).trim()) {
      const q = `%${String(search).trim()}%`;
      where[Op.or] = [
        { name: { [Op.iLike]: q } },
        { email: { [Op.iLike]: q } },
      ];
    }

    // Filter by membership level
    if (level && String(level) !== 'all') {
      where.membershipLevel = { [Op.iLike]: `%${String(level)}%` };
    }

    const { count, rows: students } = await User.findAndCountAll({
      where,
      attributes: [
        'id', 'name', 'email', 'phone', 'city',
        'points', 'xpPoints', 'streak',
        'membershipLevel', 'rank',
        'membershipExpiresAt', 'avatarUrl',
        'lastLoginAt', 'createdAt'
      ],
      order: [['points', 'DESC']],
      limit,
      offset,
    });

    return res.status(200).json({
      data: students,
      total: count,
      page,
      totalPages: Math.ceil(count / limit),
      limit,
    });
  } catch (error) {
    console.error('Error fetching students:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// GET lean student list — plain array, no pagination, only essential fields
// Used by dropdowns/selects in Dashboard, Badges, Certificates, Levels, Milestones
export const getStudentsSummary = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const students = await User.findAll({
      where: { role: 'student' },
      attributes: ['id', 'name', 'email', 'membershipLevel', 'points', 'streak', 'lastLoginAt'],
      order: [['name', 'ASC']],
    });
    return res.status(200).json(students);
  } catch (error) {
    console.error('Error fetching students summary:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// GET single student with full data
export const getStudentById = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const studentId = String(req.params.studentId || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(studentId)) {
      return res.status(400).json({ message: 'Invalid student ID format' });
    }

    const baseStudent = await User.findByPk(studentId, {
      attributes: { exclude: ['password', 'resetPasswordOtp', 'resetPasswordExpires'] },
    });
    if (!baseStudent) return res.status(404).json({ message: 'Student not found' });

    const safeRelation = async <T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await fn();
      } catch (err: any) {
        console.warn(`[getStudentById] ${label} fallback:`, err?.message);
        return fallback;
      }
    };

    const [skills, withBadges, portfolios, milestones, salesRecords, withCourses] = await Promise.all([
      safeRelation('skills', () => Skill.findOne({ where: { userId: studentId } }), null),
      safeRelation(
        'badges',
        () => User.findByPk(studentId, { attributes: ['id'], include: [{ model: Badge, as: 'badges' }] }),
        null
      ),
      safeRelation(
        'portfolios',
        () => Portfolio.findAll({ where: { userId: studentId }, order: [['createdAt', 'DESC']] }),
        [] as any[]
      ),
      safeRelation(
        'milestones',
        () => Milestone.findAll({ where: { userId: studentId }, order: [['order', 'ASC'], ['createdAt', 'ASC']] }),
        [] as any[]
      ),
      safeRelation(
        'salesRecords',
        () => SalesRecord.findAll({ where: { userId: studentId }, order: [['date', 'DESC'], ['createdAt', 'DESC']] }),
        [] as any[]
      ),
      safeRelation(
        'courses',
        () => User.findByPk(studentId, { attributes: ['id'], include: [{ model: Course, as: 'courses' }] }),
        null
      ),
    ]);

    const plain: any = baseStudent.toJSON();
    plain.skills = skills || null;
    plain.badges = (withBadges as any)?.badges || [];
    plain.portfolios = portfolios || [];
    plain.milestones = milestones || [];
    plain.salesRecords = salesRecords || [];
    plain.courses = (withCourses as any)?.courses || [];

    return res.status(200).json(plain);
  } catch (error: any) {
    console.error('Error fetching student:', error);
    return res.status(500).json({ message: 'Internal server error', error: error?.message });
  }
};

// UPDATE student (points, streak, level, etc)
export const updateStudent = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { studentId } = req.params;
    const { name, points, xpPoints, streak, membershipLevel, rank, city, membershipExpiresAt } = req.body;
    const student = await User.findByPk(studentId);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const allLevelTiers = await LevelTier.findAll({
      order: [['order', 'ASC'], ['minPoints', 'ASC']],
    }).catch(() => [] as any[]);

    let updatedRank = rank !== undefined ? rank : student.rank;
    if (membershipLevel !== undefined && rank === undefined) {
      const upper = (membershipLevel || '').toUpperCase().trim();
      const matchedTier = allLevelTiers.find(
        (t: any) => String(t.code || '').toUpperCase().trim() === upper
      );
      if (upper === 'GENERAL') updatedRank = 'General Member';
      else if (matchedTier?.name) updatedRank = matchedTier.name;
      else if (upper === 'L0') updatedRank = 'Fast Start';
      else if (upper === 'L1') updatedRank = 'Silver Member';
      else if (upper === 'L2') updatedRank = 'Gold Member';
      else if (upper === 'L3') updatedRank = 'Diamond Club';
      else if (upper === 'L3+') updatedRank = 'Masters Club';
      else if (upper === 'L4') updatedRank = 'Platinum Membership';
      else if (upper) updatedRank = `${upper} Member`;
    }

    // Keep points and xpPoints synchronized if either one is updated
    let targetPoints = student.points;
    let targetXpPoints = student.xpPoints;
    if (points !== undefined && xpPoints !== undefined) {
      targetPoints = points;
      targetXpPoints = xpPoints;
    } else if (points !== undefined) {
      targetPoints = points;
      targetXpPoints = points;
    } else if (xpPoints !== undefined) {
      targetPoints = xpPoints;
      targetXpPoints = xpPoints;
    }

    await student.update({
      name: name !== undefined ? name : student.name,
      points: targetPoints,
      xpPoints: targetXpPoints,
      streak: streak !== undefined ? streak : student.streak,
      membershipLevel: membershipLevel !== undefined ? membershipLevel : student.membershipLevel,
      rank: updatedRank,
      city: city !== undefined ? city : student.city,
      membershipExpiresAt: membershipExpiresAt !== undefined ? (membershipExpiresAt ? new Date(membershipExpiresAt) : null) : student.membershipExpiresAt,
    });

    // Auto-enroll student into tier courses if membership level was upgraded
    if (membershipLevel) {
      const upper = (membershipLevel || '').toUpperCase().trim();
      if (upper !== 'GENERAL') {
        const matchedTierIdx = allLevelTiers.findIndex(
          (t: any) => String(t.code || '').toUpperCase().trim() === upper
        );

        let unlockedCodes: string[] = [];
        if (matchedTierIdx >= 0) {
          unlockedCodes = allLevelTiers
            .slice(0, matchedTierIdx + 1)
            .map((t: any) => String(t.code || '').toUpperCase().trim())
            .filter(Boolean);
        } else {
          const fallbackOrder = ['L0', 'L1', 'L2', 'L3', 'L3+', 'L4', 'L5', 'L6', 'L7'];
          const codeMatch = upper.match(/\bL(\d+\+?)\b/);
          const code = codeMatch ? `L${codeMatch[1]}` : upper;
          const idx = fallbackOrder.indexOf(code);
          unlockedCodes = idx >= 0 ? fallbackOrder.slice(0, idx + 1) : [code];
        }

        if (unlockedCodes.length > 0) {
          try {
            const tierCourses = await Course.findAll({
              where: { levelCode: { [Op.in]: unlockedCodes } },
              attributes: ['id'],
            });
            for (const tc of tierCourses) {
              const [uc, created] = await UserCourse.findOrCreate({
                where: { userId: student.id, courseId: tc.id },
                defaults: { userId: student.id, courseId: tc.id, status: 'enrolled', progress: 0 },
              });
              if (!created && uc.status !== 'enrolled') {
                await uc.update({ status: 'enrolled' });
              }
            }
          } catch (_) {}
        }
      }
    }

    return res.status(200).json(student);
  } catch (error) {
    console.error('Error updating student:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// DELETE / soft-delete student from system
export const deleteStudent = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { studentId } = req.params;
    const student = await User.findByPk(studentId);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    if (student.role === 'admin') {
      return res.status(400).json({ message: 'Cannot delete an administrator account' });
    }

    const studentName = student.name;
    const studentEmail = student.email;

    // Clean up / soft-delete related artifacts
    await Promise.allSettled([
      Milestone.destroy({ where: { userId: studentId } }),
      SalesRecord.destroy({ where: { userId: studentId } }),
      Submission.destroy({ where: { studentId } }),
      Notification.destroy({ where: { userId: studentId } }),
      ClassAttendance.destroy({ where: { userId: studentId } }),
      UserBadge.destroy({ where: { userId: studentId } }),
      UserCourse.destroy({ where: { userId: studentId } }),
      Portfolio.destroy({ where: { userId: studentId } }),
      db.CommunityWin.destroy({ where: { studentName } }),
      db.WebinarRegistration.destroy({ where: { email: studentEmail } }),
    ]);

    // Soft delete the user (paranoid mode sets deletedAt)
    await student.destroy();

    return res.status(200).json({
      success: true,
      message: `Student ${studentName} (${studentEmail}) has been successfully soft-deleted from the system.`,
    });
  } catch (error) {
    console.error('Error soft-deleting student:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// ===== MILESTONE MANAGEMENT =====

// ADD milestone for student
export const addMilestone = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { studentId } = req.params;
    const { name, completed, completedAt, order } = req.body;
    const milestone = await Milestone.create({ userId: studentId, name, completed: completed || false, completedAt, order: order || 0 });
    return res.status(201).json(milestone);
  } catch (error) {
    console.error('Error adding milestone:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// UPDATE milestone
export const updateMilestone = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { milestoneId } = req.params;
    const { name, completed, completedAt, order } = req.body;
    const milestone = await Milestone.findByPk(milestoneId);
    if (!milestone) return res.status(404).json({ message: 'Milestone not found' });
    await milestone.update({ name, completed, completedAt: completed && !completedAt ? new Date() : completedAt, order });
    return res.status(200).json(milestone);
  } catch (error) {
    console.error('Error updating milestone:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// DELETE milestone
export const deleteMilestone = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { milestoneId } = req.params;
    await Milestone.destroy({ where: { id: milestoneId } });
    return res.status(200).json({ message: 'Milestone deleted' });
  } catch (error) {
    console.error('Error deleting milestone:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// GET all milestones (flat list with student context) — used by admin milestones page
export const getAllMilestones = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const milestones = await Milestone.findAll({
      include: [{
        model: User,
        // no alias — Milestone.belongsTo(User) has no 'as' defined
        attributes: ['id', 'name', 'email'],
      }],
      order: [['createdAt', 'DESC']],
    });

    // Flatten into shape the frontend expects: { ...milestone, studentName, studentId }
    const flat = milestones.map((m: any) => {
      const obj = typeof m.toJSON === 'function' ? m.toJSON() : m;
      const userObj = obj.User || obj.user || {};
      return {
        ...obj,
        studentName: userObj.name || 'Unknown',
        studentId: userObj.id || obj.userId,
      };
    });

    return res.status(200).json(flat);
  } catch (error) {
    console.error('Error fetching milestones:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// ===== SALES RECORD MANAGEMENT =====

// GET all sales records (with student info)
export const getAllSalesRecords = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const records = await SalesRecord.findAll({
      include: [
        {
          model: User,
          attributes: ['id', 'name', 'email'],
        },
      ],
      order: [['date', 'DESC'], ['createdAt', 'DESC']],
    });

    const mapped = records.map((r: any) => {
      const plain = r.toJSON();
      return {
        ...plain,
        studentId: plain.userId,
        studentName: plain.User?.name || 'Student',
        studentEmail: plain.User?.email || '',
      };
    });

    return res.status(200).json(mapped);
  } catch (error) {
    console.error('Error fetching sales records:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// ADD sales record
export const addSalesRecord = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { studentId } = req.params;
    const { amount, productName, date, imageUrl } = req.body;
    const record = await SalesRecord.create({
      userId: studentId,
      amount,
      productName,
      date: date || new Date(),
      imageUrl: imageUrl || null,
      status: 'approved',
    });
    return res.status(201).json(record);
  } catch (error) {
    console.error('Error adding sales record:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// APPROVE sales record and award +100 XP to student
export const approveSalesRecord = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { recordId } = req.params;
    const record = await SalesRecord.findByPk(recordId);
    if (!record) return res.status(404).json({ message: 'Sales record not found' });

    if (record.status === 'approved') {
      return res.status(200).json({ success: true, message: 'Sales record is already approved', record });
    }

    await record.update({ status: 'approved' });

    const student = await User.findByPk(record.userId);
    if (student) {
      student.points = (student.points || 0) + 100;
      student.xpPoints = (student.xpPoints || 0) + 100;
      await student.save();
    }

    return res.status(200).json({
      success: true,
      message: 'Sale approved and +100 XP awarded to student!',
      record,
    });
  } catch (error) {
    console.error('Error approving sales record:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// REJECT sales record
export const rejectSalesRecord = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { recordId } = req.params;
    const record = await SalesRecord.findByPk(recordId);
    if (!record) return res.status(404).json({ message: 'Sales record not found' });

    await record.update({ status: 'rejected' });
    return res.status(200).json({
      success: true,
      message: 'Sales record rejected',
      record,
    });
  } catch (error) {
    console.error('Error rejecting sales record:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// DELETE sales record
export const deleteSalesRecord = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { recordId } = req.params;
    await SalesRecord.destroy({ where: { id: recordId } });
    return res.status(200).json({ message: 'Sales record deleted' });
  } catch (error) {
    console.error('Error deleting sales record:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// ===== BADGE MANAGEMENT =====

// GET all badges
const DEFAULT_BADGES = [
  { name: 'First Resin Pour', icon: '🎨', color: 'orange', description: 'Completed their first resin workshop project', pointsRequired: 100 },
  { name: 'First Client Sale', icon: '💰', color: 'emerald', description: 'Sold their first art piece to a paying client', pointsRequired: 500 },
  { name: 'Geode Master', icon: '💎', color: 'purple', description: 'Mastered 3D geode crystal inlays & agate shapes', pointsRequired: 2000 },
  { name: 'Clock Artisan', icon: '⏰', color: 'amber', description: 'Handcrafted luxury roman mechanical wall clock', pointsRequired: 1500 },
  { name: 'Streak Champion', icon: '🔥', color: 'rose', description: 'Maintained a 30-day active daily missions streak', pointsRequired: 1000 },
  { name: 'Ocean Waves Specialist', icon: '🌊', color: 'cyan', description: 'Perfected white foam cell formation & sea gradients', pointsRequired: 1200 },
  { name: 'Bridal Preservationist', icon: '💐', color: 'pink', description: 'Cast clear deep-pour wedding floral keepsake', pointsRequired: 3000 },
  { name: 'Hall of Fame Creator', icon: '👑', color: 'yellow', description: 'Reached ₹50,000+ in total art career sales', pointsRequired: 10000 },
];

export const getAllBadges = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    let badges = await Badge.findAll({
      order: [['pointsRequired', 'ASC'], ['name', 'ASC']]
    });
    if (!badges || badges.length === 0) {
      await Badge.bulkCreate(DEFAULT_BADGES);
      badges = await Badge.findAll({
        order: [['pointsRequired', 'ASC'], ['name', 'ASC']]
      });
    }
    return res.status(200).json(badges);
  } catch (error) {
    console.error('Error fetching badges:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// CREATE a new badge
export const createBadge = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { name, icon, color, description, pointsRequired } = req.body;
    if (!name) return res.status(400).json({ message: 'Badge name is required' });

    const badge = await Badge.create({
      name: name.trim(),
      icon: icon || '🎨',
      color: color || 'orange',
      description: description || '',
      pointsRequired: parseInt(pointsRequired) || 0,
    });

    return res.status(201).json(badge);
  } catch (error) {
    console.error('Error creating badge:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// UPDATE an existing badge
export const updateBadge = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { badgeId } = req.params;
    const { name, icon, color, description, pointsRequired } = req.body;

    const badge = await Badge.findByPk(badgeId);
    if (!badge) return res.status(404).json({ message: 'Badge not found' });

    await badge.update({
      name: name !== undefined ? name.trim() : badge.name,
      icon: icon !== undefined ? icon : badge.icon,
      color: color !== undefined ? color : badge.color,
      description: description !== undefined ? description : badge.description,
      pointsRequired: pointsRequired !== undefined ? parseInt(pointsRequired) : badge.pointsRequired,
    });

    return res.status(200).json(badge);
  } catch (error) {
    console.error('Error updating badge:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// DELETE a badge
export const deleteBadge = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { badgeId } = req.params;
    const badge = await Badge.findByPk(badgeId);
    if (!badge) return res.status(404).json({ message: 'Badge not found' });

    await UserBadge.destroy({ where: { badgeId } });
    await badge.destroy();

    return res.status(200).json({ message: 'Badge deleted successfully' });
  } catch (error) {
    console.error('Error deleting badge:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Award badge to student
export const awardBadge = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { studentId } = req.params;
    const { badgeId } = req.body;

    if (studentId === 'all') {
      const students = await User.findAll({ where: { role: 'student' } });
      for (const st of students) {
        await UserBadge.findOrCreate({ where: { userId: st.id, badgeId } });
      }
      return res.status(200).json({ message: 'Badge awarded to all students successfully' });
    }

    const existing = await UserBadge.findOne({ where: { userId: studentId, badgeId } });
    if (existing) return res.status(409).json({ message: 'Badge already awarded to this student' });
    await UserBadge.create({ userId: studentId, badgeId });
    return res.status(201).json({ message: 'Badge awarded successfully' });
  } catch (error) {
    console.error('Error awarding badge:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// Remove badge from student
export const removeBadgeFromStudent = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { studentId, badgeId } = req.params;
    await UserBadge.destroy({ where: { userId: studentId, badgeId } });
    return res.status(200).json({ message: 'Badge removed from student' });
  } catch (error) {
    console.error('Error removing badge:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};


// ===== SKILL MANAGEMENT =====

// UPDATE student skills
export const updateStudentSkills = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { studentId } = req.params;
    const { resinBasics, mixing, colourTheory, finishing, creativity, professionalQuality } = req.body;
    
    let skill = await Skill.findOne({ where: { userId: studentId } });
    if (skill) {
      await skill.update({ resinBasics, mixing, colourTheory, finishing, creativity, professionalQuality });
    } else {
      skill = await Skill.create({ userId: studentId, resinBasics, mixing, colourTheory, finishing, creativity, professionalQuality });
    }
    return res.status(200).json(skill);
  } catch (error) {
    console.error('Error updating skills:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// ===== COURSE ENROLLMENT =====

// Enroll/Update student course
export const enrollStudentInCourse = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { studentId } = req.params;
    const { courseId, progress, status, expiresAt: customExpiresAt } = req.body;

    const targetCourse = await Course.findByPk(courseId);
    const enrolledAt = new Date();
    let calculatedExpiresAt: Date | null = null;

    if (customExpiresAt) {
      calculatedExpiresAt = new Date(customExpiresAt);
    } else if (targetCourse?.validityMonths && Number(targetCourse.validityMonths) > 0) {
      const exp = new Date(enrolledAt);
      exp.setMonth(exp.getMonth() + Number(targetCourse.validityMonths));
      calculatedExpiresAt = exp;
    }
    
    const [record, created] = await UserCourse.findOrCreate({
      where: { userId: studentId, courseId },
      defaults: {
        progress: progress || 0,
        status: status || 'enrolled',
        enrolledAt,
        expiresAt: calculatedExpiresAt,
        validityMonths: targetCourse?.validityMonths || null,
      }
    });
    
    if (!created) {
      await record.update({
        progress: progress !== undefined ? progress : record.progress,
        status: status || 'enrolled',
        enrolledAt,
        expiresAt: calculatedExpiresAt !== undefined ? calculatedExpiresAt : record.expiresAt,
        validityMonths: targetCourse?.validityMonths || record.validityMonths,
      });
    }
    return res.status(200).json(record);
  } catch (error) {
    console.error('Error enrolling student:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// ===== NOTIFICATION MANAGEMENT =====

// SEND notification to a student
export const sendNotification = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { studentId } = req.params;
    const { title, message } = req.body;

    if (!title || !message) {
      return res.status(400).json({ message: 'Title and message are required' });
    }

    const student = await User.findByPk(studentId);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const notification = await Notification.create({
      userId: studentId,
      title,
      message,
      isRead: false
    });

    return res.status(201).json(notification);
  } catch (error) {
    console.error('Error sending notification:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// GET all notifications (admin view) — paginated
// Query params: ?page=1&limit=30
export const getAllNotifications = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { page, limit, offset } = parsePagination(req.query, 30);

    const { count, rows: notifications } = await Notification.findAndCountAll({
      include: [{ model: User, as: 'user', attributes: ['id', 'name', 'email'] }],
      order: [['createdAt', 'DESC']],
      limit,
      offset,
    });

    return res.status(200).json({
      data: notifications,
      total: count,
      page,
      totalPages: Math.ceil(count / limit),
      limit,
    });
  } catch (error) {
    console.error('Error fetching notifications:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// ===== COMMUNITY WIN MANAGEMENT =====

// CREATE community win
export const createCommunityWin = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { studentName, achievement, title, likes, timeAgo, image, imageUrl, salesAmount, technique } = req.body;

    const name = studentName || 'Patel Vrajangna (Admin)';
    const mainTitle = achievement || title;

    if (!mainTitle) {
      return res.status(400).json({ message: 'Achievement title is required' });
    }

    let fullAchievement = mainTitle;
    if (salesAmount) fullAchievement += ` (₹${Number(salesAmount).toLocaleString('en-IN')} sale!)`;
    if (technique) fullAchievement += ` • Technique: ${technique}`;

    const win = await CommunityWin.create({
      studentName: name,
      achievement: fullAchievement,
      likes: likes || 0,
      image: image || imageUrl || null,
      timeAgo: timeAgo || 'Just now'
    });
    return res.status(201).json(win);
  } catch (error) {
    console.error('Error creating community win:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// GET all community wins — paginated
// Query params: ?page=1&limit=20
export const getAllCommunityWins = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { page, limit, offset } = parsePagination(req.query, 20);

    const { count, rows: wins } = await CommunityWin.findAndCountAll({
      order: [['createdAt', 'DESC']],
      limit,
      offset,
    });

    return res.status(200).json({
      data: wins,
      total: count,
      page,
      totalPages: Math.ceil(count / limit),
      limit,
    });
  } catch (error) {
    console.error('Error fetching community wins:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// DELETE community win
export const deleteCommunityWin = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { winId } = req.params;
    await CommunityWin.destroy({ where: { id: winId } });
    return res.status(200).json({ message: 'Community win deleted' });
  } catch (error) {
    console.error('Error deleting community win:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// ===== LEVEL & TIER SETTINGS MANAGEMENT =====

const DEFAULT_LEVELS = [
  { code: 'L0', name: 'Fast Track', price: '₹499', minPoints: 0, maxPoints: 499, icon: '⚡', badgeColor: 'emerald', order: 0, description: 'Resin fundamentals, safety protocols, and foundational finishing techniques.' },
  { code: 'L1', name: 'Silver Member', price: '₹4,999', minPoints: 500, maxPoints: 4999, icon: '🥈', badgeColor: 'slate', order: 1, description: 'Coasters, fridge magnets, marbling, lotus pond, and beach theme creations.' },
  { code: 'L2', name: 'Gold Member', price: '₹19,999', minPoints: 5000, maxPoints: 9999, icon: '🏆', badgeColor: 'amber', order: 2, description: 'Geode art, vein effect, Tree of Life clocks, and 3D wave masterclasses.' },
  { code: 'L3', name: 'Diamond Club', price: '₹59,999', minPoints: 10000, maxPoints: 49999, icon: '💎', badgeColor: 'cyan', order: 3, description: 'River wood tables, bridal varmala preservation, 3D photo art, concrete candles, and business scaling.' },
  { code: 'L3+', name: 'Masters Club', price: 'Exclusive', minPoints: 50000, maxPoints: null, icon: '👑', badgeColor: 'purple', order: 4, description: 'City workshops, franchise license, bespoke mentorship, and signature brand.' },
];

// GET all configured level tiers (with auto-seeding if empty)
export const getAllLevelTiers = async (req: Request, res: Response): Promise<any> => {
  try {
    let levels = await LevelTier.findAll({
      order: [['order', 'ASC'], ['minPoints', 'ASC']]
    });

    if (!levels || levels.length === 0) {
      // Auto-seed default levels
      await LevelTier.bulkCreate(DEFAULT_LEVELS);
      levels = await LevelTier.findAll({
        order: [['order', 'ASC'], ['minPoints', 'ASC']]
      });
    }

    return res.status(200).json(levels);
  } catch (error) {
    console.error('Error fetching level tiers:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// CREATE a new level tier
export const createLevelTier = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const {
      code,
      name,
      price,
      minPoints,
      maxPoints,
      icon,
      badgeColor,
      order,
      description,
      category,
      validityDays,
      isPublished,
      thumbnail,
      image,
      discountType,
      discountValue,
      offerStartDate,
      offerEndDate,
      offerActive,
      offerTitle,
      installmentsEnabled,
      totalInstallments,
      installmentPlans,
    } = req.body;

    if (!code || !name) {
      return res.status(400).json({ message: 'Code and name are required' });
    }

    const tier = await LevelTier.create({
      code,
      name,
      price: price || '₹499',
      minPoints: Number(minPoints) || 0,
      maxPoints: maxPoints !== undefined && maxPoints !== null && maxPoints !== '' ? Number(maxPoints) : null,
      icon: icon || '⚡',
      badgeColor: badgeColor || 'emerald',
      order: Number(order) || 0,
      description: description || '',
      category: category || 'General',
      validityDays: validityDays !== undefined && validityDays !== null ? Number(validityDays) : 0,
      isPublished: isPublished !== undefined ? Boolean(isPublished) : true,
      thumbnail: thumbnail || image || null,
      discountType: discountType || null,
      discountValue: discountValue !== undefined && discountValue !== null ? parseFloat(discountValue) : 0,
      offerStartDate: offerStartDate ? new Date(offerStartDate) : null,
      offerEndDate: offerEndDate ? new Date(offerEndDate) : null,
      offerActive: Boolean(offerActive),
      offerTitle: offerTitle || 'Special Level Offer',
      installmentsEnabled: installmentsEnabled !== undefined ? Boolean(installmentsEnabled) : false,
      totalInstallments: totalInstallments !== undefined ? Math.max(2, Math.min(24, parseInt(String(totalInstallments), 10) || 3)) : 3,
      installmentPlans: Array.isArray(installmentPlans) ? installmentPlans : (installmentPlans || []),
    });

    clearLevelTierCache();
    return res.status(201).json(tier);
  } catch (error) {
    console.error('Error creating level tier:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// UPDATE a level tier
export const updateLevelTier = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { levelId } = req.params;
    const {
      code,
      name,
      price,
      minPoints,
      maxPoints,
      icon,
      badgeColor,
      order,
      description,
      category,
      validityDays,
      isPublished,
      thumbnail,
      image,
      discountType,
      discountValue,
      offerStartDate,
      offerEndDate,
      offerActive,
      offerTitle,
      installmentsEnabled,
      totalInstallments,
      installmentPlans,
    } = req.body;

    const tier = await LevelTier.findByPk(levelId);
    if (!tier) return res.status(404).json({ message: 'Level tier not found' });

    await tier.update({
      code: code !== undefined ? code : tier.code,
      name: name !== undefined ? name : tier.name,
      price: price !== undefined ? price : tier.price,
      minPoints: minPoints !== undefined ? Number(minPoints) : tier.minPoints,
      maxPoints: maxPoints !== undefined ? (maxPoints !== null && maxPoints !== '' ? Number(maxPoints) : null) : tier.maxPoints,
      icon: icon !== undefined ? icon : tier.icon,
      badgeColor: badgeColor !== undefined ? badgeColor : tier.badgeColor,
      order: order !== undefined ? Number(order) : tier.order,
      description: description !== undefined ? description : tier.description,
      category: category !== undefined ? category : tier.category,
      validityDays: validityDays !== undefined ? Number(validityDays) : tier.validityDays,
      isPublished: isPublished !== undefined ? Boolean(isPublished) : tier.isPublished,
      thumbnail: thumbnail !== undefined ? thumbnail : (image !== undefined ? image : tier.thumbnail),
      discountType: discountType !== undefined ? discountType : tier.discountType,
      discountValue: discountValue !== undefined ? parseFloat(discountValue) : tier.discountValue,
      offerStartDate: offerStartDate !== undefined ? (offerStartDate ? new Date(offerStartDate) : null) : tier.offerStartDate,
      offerEndDate: offerEndDate !== undefined ? (offerEndDate ? new Date(offerEndDate) : null) : tier.offerEndDate,
      offerActive: offerActive !== undefined ? Boolean(offerActive) : tier.offerActive,
      offerTitle: offerTitle !== undefined ? offerTitle : tier.offerTitle,
      installmentsEnabled: installmentsEnabled !== undefined ? Boolean(installmentsEnabled) : tier.installmentsEnabled,
      totalInstallments: totalInstallments !== undefined ? Math.max(2, Math.min(24, parseInt(String(totalInstallments), 10) || 3)) : (tier.totalInstallments || 3),
      installmentPlans: installmentPlans !== undefined ? (Array.isArray(installmentPlans) ? installmentPlans : []) : tier.installmentPlans,
    });

    clearLevelTierCache();
    return res.status(200).json(tier);
  } catch (error) {
    console.error('Error updating level tier:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// DELETE a level tier
export const deleteLevelTier = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { levelId } = req.params;
    const tier = await LevelTier.findByPk(levelId);
    if (!tier) return res.status(404).json({ message: 'Level tier not found' });

    await tier.destroy();
    clearLevelTierCache();
    return res.status(200).json({ message: 'Level tier deleted successfully' });
  } catch (error) {
    console.error('Error deleting level tier:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// GET Level-wise Revenue Analytics
export const getRevenueByTier = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const tiers: any[] = await LevelTier.findAll({ order: [['order', 'ASC']] });
    const students: any[] = await User.findAll({
      where: { role: 'student' },
      attributes: ['id', 'membershipLevel'],
    });
    const sales: any[] = await SalesRecord.findAll({
      attributes: ['id', 'amount', 'userId'],
    });

    const tierBreakdown = tiers.map((tier: any) => {
      const tierCode = (tier.code || '').toUpperCase();
      const enrolledCount = students.filter(
        (s: any) => (s.membershipLevel || 'L0').toUpperCase() === tierCode
      ).length;

      const numPrice = parseInt((tier.price || '0').replace(/[^0-9]/g, '')) || 0;
      const estimatedRevenue = enrolledCount * numPrice;

      return {
        id: tier.id,
        code: tier.code,
        name: tier.name,
        price: tier.price || '₹0',
        numericPrice: numPrice,
        enrolledCount,
        estimatedRevenue,
        icon: tier.icon || '⚡',
        badgeColor: tier.badgeColor || 'emerald',
        category: tier.category || 'General',
        isPublished: tier.isPublished !== false,
      };
    });

    const totalRevenue = tierBreakdown.reduce((sum: number, t: any) => sum + t.estimatedRevenue, 0);

    return res.status(200).json({
      totalRevenue,
      totalStudents: students.length,
      totalSalesRecords: sales.length,
      tiers: tierBreakdown,
    });
  } catch (error: any) {
    console.error('Error fetching revenue by tier:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};

// ===== TARGETED BROADCAST NOTIFICATIONS =====

// SEND targeted broadcast notification (all, L0, L1, L2, L3, webinar)
export const broadcastNotification = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const {
      title,
      message,
      targetAudience,
      type,
      link,
      sendWhatsApp,
      whatsAppTemplateName,
      whatsAppTemplateLanguage,
      whatsAppCustomParams,
      whatsAppIncludeTitle,
    } = req.body;

    if (!title || !message) {
      return res.status(400).json({ message: 'Title and message are required' });
    }

    const userAttributes = sendWhatsApp ? ['id', 'name', 'phone'] : ['id'];

    let targetUsers: any[] = [];
    if (targetAudience === 'all' || !targetAudience) {
      targetUsers = await User.findAll({
        where: { role: 'student' },
        attributes: userAttributes,
      });
    } else if (String(targetAudience).toLowerCase() === 'standalone') {
      // Find all standalone courses (courses with no levelCode or NONE or blank)
      const standaloneCourses = await Course.findAll({
        where: {
          [Op.or]: [
            { levelCode: null },
            { levelCode: 'NONE' },
            { levelCode: '' },
          ],
        },
        attributes: ['id'],
      });
      const standaloneCourseIds = standaloneCourses.map((c: any) => c.id);

      // Find students enrolled in standalone courses or with standalone/course in membership
      const userCourses = await UserCourse.findAll({
        where: {
          courseId: { [Op.in]: standaloneCourseIds },
        },
        attributes: ['userId'],
        raw: true,
      });
      const enrolledUserIds = Array.from(new Set(userCourses.map((uc: any) => uc.userId).filter(Boolean)));

      const orConditions: any[] = [
        { membershipLevel: { [Op.iLike]: '%standalone%' } },
        { membershipLevel: { [Op.iLike]: '%masterclass%' } },
        { membershipLevel: { [Op.iLike]: '%course%' } },
      ];
      if (enrolledUserIds.length > 0) {
        orConditions.push({ id: { [Op.in]: enrolledUserIds } });
      }

      targetUsers = await User.findAll({
        where: {
          role: 'student',
          [Op.or]: orConditions,
        },
        attributes: userAttributes,
      });
    } else if (String(targetAudience).toLowerCase().startsWith('course_')) {
      const courseId = targetAudience.replace(/^course_/i, '');
      const userCourses = await UserCourse.findAll({
        where: { courseId },
        attributes: ['userId'],
        raw: true,
      });
      const enrolledUserIds = Array.from(new Set(userCourses.map((uc: any) => uc.userId).filter(Boolean)));
      targetUsers = await User.findAll({
        where: {
          role: 'student',
          id: { [Op.in]: enrolledUserIds },
        },
        attributes: userAttributes,
      });
    } else if (targetAudience === 'general') {
      // Students who have GENERAL, null, empty, or no specific level
      targetUsers = await User.findAll({
        where: {
          role: 'student',
          [Op.or]: [
            { membershipLevel: 'GENERAL' },
            { membershipLevel: null },
            { membershipLevel: '' },
            { membershipLevel: { [Op.iLike]: '%general%' } },
          ],
        },
        attributes: userAttributes,
      });
    } else if (targetAudience === 'webinar') {
      // Find students who registered for a webinar or have webinar-tagged level
      const registrations: any[] = await WebinarRegistration.findAll({
        attributes: ['email'],
        raw: true,
      });
      const regEmails = Array.from(
        new Set(
          registrations
            .map((r: any) => (r.email || '').toLowerCase().trim())
            .filter(Boolean)
        )
      );

      const orConditions: any[] = [
        { membershipLevel: { [Op.iLike]: '%webinar%' } },
      ];
      if (regEmails.length > 0) {
        orConditions.push({ email: { [Op.in]: regEmails } });
      }

      targetUsers = await User.findAll({
        where: {
          role: 'student',
          [Op.or]: orConditions,
        },
        attributes: userAttributes,
      });
    } else {
      // Dynamic level check: targetAudience is any configured level code (e.g. L0, L1, L2, L3, L3+, L4, L6, etc.)
      targetUsers = await User.findAll({
        where: {
          role: 'student',
          [Op.or]: [
            { membershipLevel: targetAudience },
            { membershipLevel: { [Op.iLike]: `%${targetAudience}%` } },
          ],
        },
        attributes: userAttributes,
      });
    }

    if (targetUsers.length === 0) {
      return res.status(200).json({
        message: `No active students found in target group: ${targetAudience}`,
        count: 0,
      });
    }

    const notificationsToCreate = targetUsers.map((u) => ({
      userId: u.id,
      title,
      message,
      type: type || 'info',
      link: link || '',
      targetAudience: targetAudience || 'all',
      isRead: false,
    }));

    await Notification.bulkCreate(notificationsToCreate);

    let whatsAppQueued = 0;
    let whatsAppSkippedNoPhone = 0;

    if (sendWhatsApp) {
      const tplName = String(whatsAppTemplateName || 'hello_world').trim();
      const tplLang = String(whatsAppTemplateLanguage || 'en_US').trim();
      const extraParams: string[] = Array.isArray(whatsAppCustomParams)
        ? whatsAppCustomParams.map((v: any) => String(v || '').trim()).filter(Boolean)
        : String(whatsAppCustomParams || '')
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean);

      for (const u of targetUsers) {
        if (!u.phone) {
          whatsAppSkippedNoPhone++;
          continue;
        }
        const bodyParams: string[] = [];
        if (tplName !== 'hello_world') {
          if (whatsAppIncludeTitle !== false) {
            bodyParams.push(u.name || 'Student');
            if (whatsAppIncludeTitle) bodyParams.push(String(title).trim());
          }
          bodyParams.push(...extraParams);
        }
        const components =
          tplName !== 'hello_world' && bodyParams.length > 0
            ? [{ type: 'body', parameters: bodyParams.map((textVal) => ({ type: 'text', text: textVal })) }]
            : [];

        sendWhatsAppNotification({
          userId: u.id,
          phoneNumber: u.phone,
          templateName: tplName,
          templateLanguage: tplLang,
          parameters: components.length > 0 ? { components } : {},
          senderType: 'ADMIN',
        }).catch(() => {});
        whatsAppQueued++;
      }
    }

    return res.status(200).json({
      message: sendWhatsApp
        ? `Broadcast sent to ${notificationsToCreate.length} students (${whatsAppQueued} queued on WhatsApp${whatsAppSkippedNoPhone > 0 ? `, ${whatsAppSkippedNoPhone} skipped without phone` : ''})!`
        : `Notification broadcasted successfully to ${notificationsToCreate.length} students (${targetAudience})!`,
      count: notificationsToCreate.length,
      whatsAppQueued,
      whatsAppSkippedNoPhone,
    });
  } catch (error: any) {
    console.error('Error broadcasting notification:', error);
    return res.status(500).json({ message: 'Internal server error', error: error?.message });
  }
};

// GET recent notifications history
export const getNotificationBroadcasts = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const notifications = await Notification.findAll({
      order: [['createdAt', 'DESC']],
      limit: 50,
      include: [
        { model: User, as: 'user', attributes: ['id', 'name', 'email', 'membershipLevel'] },
      ],
    });
    return res.status(200).json(notifications);
  } catch (error: any) {
    console.error('Error fetching notification broadcasts:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
};



