import { Op, fn, col, literal } from 'sequelize';
import db from '../models';

const {
  User,
  Course,
  UserCourse,
  PaymentTransaction,
  StudentInstallmentPlan,
  Assignment,
  Submission,
  WebinarRegistration,
  LiveClass,
  ClassAttendance,
  LevelTier,
  Certificate,
} = db;

// ── TIMEZONE UTILITIES (Asia/Kolkata UTC+5:30) ──────────────────────────────
export interface DateRangeFilter {
  start: Date;
  end: Date;
  label: string;
}

export const getDateRange = (rangeType: string = 'thisMonth'): DateRangeFilter => {
  const now = new Date();
  
  // Calculate current date/time in Indian Standard Time (UTC + 5 hours 30 mins)
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(now.getTime() + istOffsetMs);
  
  const istYear = istNow.getUTCFullYear();
  const istMonth = istNow.getUTCMonth(); // 0-indexed
  const istDate = istNow.getUTCDate();
  const istDay = istNow.getUTCDay(); // 0 is Sunday

  switch (rangeType.toLowerCase()) {
    case 'today': {
      const start = new Date(Date.UTC(istYear, istMonth, istDate, 0, 0, 0) - istOffsetMs);
      const end = now;
      return { start, end, label: 'Today (IST)' };
    }
    case 'thisweek': {
      // Week starts on Monday in India business calendars
      const dayOffset = (istDay + 6) % 7; // Days since Monday
      const mondayDate = istDate - dayOffset;
      const start = new Date(Date.UTC(istYear, istMonth, mondayDate, 0, 0, 0) - istOffsetMs);
      const end = now;
      return { start, end, label: 'This Week (from Monday IST)' };
    }
    case 'lastmonth': {
      const start = new Date(Date.UTC(istYear, istMonth - 1, 1, 0, 0, 0) - istOffsetMs);
      const end = new Date(Date.UTC(istYear, istMonth, 0, 23, 59, 59, 999) - istOffsetMs);
      const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      const prevMonthName = monthNames[(istMonth + 11) % 12];
      return { start, end, label: `Last Month (${prevMonthName} ${istMonth === 0 ? istYear - 1 : istYear})` };
    }
    case 'last30days': {
      const start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      const end = now;
      return { start, end, label: 'Last 30 Days' };
    }
    case 'thisyear': {
      const start = new Date(Date.UTC(istYear, 0, 1, 0, 0, 0) - istOffsetMs);
      const end = now;
      return { start, end, label: `This Year (${istYear})` };
    }
    case 'lastyear': {
      const start = new Date(Date.UTC(istYear - 1, 0, 1, 0, 0, 0) - istOffsetMs);
      const end = new Date(Date.UTC(istYear - 1, 11, 31, 23, 59, 59, 999) - istOffsetMs);
      return { start, end, label: `Last Year (${istYear - 1})` };
    }
    case 'alltime': {
      const start = new Date(2020, 0, 1);
      const end = now;
      return { start, end, label: 'All Time' };
    }
    case 'thismonth':
    default: {
      const start = new Date(Date.UTC(istYear, istMonth, 1, 0, 0, 0) - istOffsetMs);
      const end = now;
      const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      return { start, end, label: `This Month (${monthNames[istMonth]} ${istYear})` };
    }
  }
};

// ── PREDEFINED SECURE READ-ONLY ANALYTICS QUERIES ───────────────────────────

export interface StudentStatsResult {
  totalStudents: number;
  newRegistrationsInRange: number;
  activeStudents: number;
  inactiveStudents: number;
  dateRangeLabel: string;
  topCities: { city: string; count: number }[];
}

export const fetchStudentStats = async (rangeType = 'thisMonth'): Promise<StudentStatsResult> => {
  const { start, end, label } = getDateRange(rangeType);
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const [totalStudents, newRegistrationsInRange, activeStudents, inactiveStudents, rawCities] = await Promise.all([
    User.count({ where: { role: 'student' } }),
    User.count({
      where: {
        role: 'student',
        createdAt: { [Op.between]: [start, end] },
      },
    }),
    User.count({
      where: {
        role: 'student',
        [Op.or]: [
          { lastLoginAt: { [Op.gte]: sevenDaysAgo } },
          { streak: { [Op.gt]: 0 } },
        ],
      },
    }),
    User.count({
      where: {
        role: 'student',
        [Op.or]: [
          { lastLoginAt: null },
          { lastLoginAt: { [Op.lt]: thirtyDaysAgo } },
        ],
      },
    }),
    User.findAll({
      where: {
        role: 'student',
        city: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] },
      },
      attributes: ['city', [fn('COUNT', col('id')), 'count']],
      group: ['city'],
      order: [[literal('"count"'), 'DESC']],
      limit: 5,
      raw: true,
    }),
  ]);

  return {
    totalStudents,
    newRegistrationsInRange,
    activeStudents,
    inactiveStudents,
    dateRangeLabel: label,
    topCities: (rawCities as any[]).map((c) => ({ city: c.city, count: Number(c.count) })),
  };
};

export interface MembershipDistributionResult {
  totalStudents: number;
  distribution: { level: string; count: number; percentage: string }[];
}

export const fetchMembershipDistribution = async (): Promise<MembershipDistributionResult> => {
  const totalStudents = await User.count({ where: { role: 'student' } });
  const rawDist: any[] = await User.findAll({
    where: { role: 'student' },
    attributes: ['membershipLevel', [fn('COUNT', col('id')), 'count']],
    group: ['membershipLevel'],
    order: [[literal('count'), 'DESC']],
    raw: true,
  });

  const distribution = rawDist.map((item) => {
    const count = Number(item.count || 0);
    const level = item.membershipLevel || 'GENERAL';
    const percentage = totalStudents > 0 ? ((count / totalStudents) * 100).toFixed(1) + '%' : '0%';
    return { level, count, percentage };
  });

  return { totalStudents, distribution };
};

export interface CoursePerformanceResult {
  totalCourses: number;
  publishedCourses: number;
  totalEnrollments: number;
  topEnrolledCourses: { id: string; title: string; levelCode: string; enrollments: number }[];
  completionStats: { completed: number; inProgress: number };
}

export const fetchCoursePerformance = async (): Promise<CoursePerformanceResult> => {
  const [totalCourses, publishedCourses, totalEnrollments, completedEnrollments, inProgressEnrollments, rawTopCourses] = await Promise.all([
    Course.count(),
    Course.count({ where: { isPublished: true } }),
    UserCourse.count({ where: { status: { [Op.in]: ['enrolled', 'completed'] } } }),
    UserCourse.count({ where: { status: 'completed' } }),
    UserCourse.count({ where: { status: 'enrolled' } }),
    UserCourse.findAll({
      where: { status: { [Op.in]: ['enrolled', 'completed'] } },
      attributes: ['courseId', [fn('COUNT', col('id')), 'enrollments']],
      group: ['courseId'],
      order: [[literal('"enrollments"'), 'DESC']],
      limit: 8,
      raw: true,
    }),
  ]);

  // Enrich course details
  const courseIds = (rawTopCourses as any[]).map((r) => r.courseId);
  const courses = await Course.findAll({
    where: { id: { [Op.in]: courseIds } },
    attributes: ['id', 'title', 'levelCode'],
    raw: true,
  });

  const courseMap = new Map((courses as any[]).map((c) => [c.id, c]));

  const topEnrolledCourses = (rawTopCourses as any[]).map((r) => {
    const c = courseMap.get(r.courseId);
    return {
      id: r.courseId,
      title: c?.title || 'Unknown Course',
      levelCode: c?.levelCode || 'GENERAL',
      enrollments: Number(r.enrollments || 0),
    };
  });

  return {
    totalCourses,
    publishedCourses,
    totalEnrollments,
    topEnrolledCourses,
    completionStats: {
      completed: completedEnrollments,
      inProgress: inProgressEnrollments,
    },
  };
};

export interface ExpiringStudentsResult {
  expiringCoursesCount: number;
  expiringMembershipsCount: number;
  sampleExpiringStudents: { name: string; courseOrTier: string; expiresAt: string; daysLeft: number }[];
}

export const fetchExpiringStudents = async (days = 30): Promise<ExpiringStudentsResult> => {
  const now = new Date();
  const futureDate = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

  const [expiringCourses, expiringMemberships] = await Promise.all([
    UserCourse.findAll({
      where: {
        status: 'enrolled',
        expiresAt: { [Op.between]: [now, futureDate] },
      },
      include: [
        { model: User, as: 'user', attributes: ['name'] },
        { model: Course, as: 'course', attributes: ['title'] },
      ],
      limit: 15,
      order: [['expiresAt', 'ASC']],
    }),
    User.findAll({
      where: {
        role: 'student',
        membershipExpiresAt: { [Op.between]: [now, futureDate] },
      },
      attributes: ['name', 'membershipLevel', 'membershipExpiresAt'],
      limit: 15,
      order: [['membershipExpiresAt', 'ASC']],
    }),
  ]);

  const sampleExpiringStudents: { name: string; courseOrTier: string; expiresAt: string; daysLeft: number }[] = [];

  for (const uc of expiringCourses as any[]) {
    const expDate = new Date(uc.expiresAt);
    const daysLeft = Math.max(0, Math.ceil((expDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
    sampleExpiringStudents.push({
      name: uc.user?.name || 'Student',
      courseOrTier: uc.course?.title || 'Enrolled Course',
      expiresAt: expDate.toISOString().split('T')[0],
      daysLeft,
    });
  }

  for (const u of expiringMemberships as any[]) {
    const expDate = new Date(u.membershipExpiresAt);
    const daysLeft = Math.max(0, Math.ceil((expDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
    sampleExpiringStudents.push({
      name: u.name || 'Student',
      courseOrTier: `${u.membershipLevel || 'Tier'} Membership`,
      expiresAt: expDate.toISOString().split('T')[0],
      daysLeft,
    });
  }

  return {
    expiringCoursesCount: expiringCourses.length,
    expiringMembershipsCount: expiringMemberships.length,
    sampleExpiringStudents: sampleExpiringStudents.slice(0, 10),
  };
};

export interface RevenueReportResult {
  dateRangeLabel: string;
  totalVerifiedRevenue: number;
  completedTransactionsCount: number;
  pendingTransactionsCount: number;
  pendingTotalAmount: number;
  failedTransactionsCount: number;
  revenueByTier: { tierCode: string; tierName: string; totalRevenue: number; txCount: number }[];
}

export const fetchRevenueReport = async (rangeType = 'thisMonth'): Promise<RevenueReportResult> => {
  const { start, end, label } = getDateRange(rangeType);

  // CRITICAL RULE: ONLY count status = 'completed' for verified revenue!
  const completedTxs: any[] = await PaymentTransaction.findAll({
    where: {
      status: 'completed',
      paidAt: { [Op.between]: [start, end] },
    },
    attributes: [
      'tierCode',
      'tierName',
      [fn('SUM', col('amount')), 'totalRevenue'],
      [fn('COUNT', col('id')), 'txCount'],
    ],
    group: ['tierCode', 'tierName'],
    order: [[literal('"totalRevenue"'), 'DESC']],
    raw: true,
  });

  const [pendingStats, failedCount] = await Promise.all([
    PaymentTransaction.findAll({
      where: {
        status: 'pending',
        createdAt: { [Op.between]: [start, end] },
      },
      attributes: [
        [fn('COUNT', col('id')), 'count'],
        [fn('SUM', col('amount')), 'totalAmount'],
      ],
      raw: true,
    }),
    PaymentTransaction.count({
      where: {
        status: 'failed',
        createdAt: { [Op.between]: [start, end] },
      },
    }),
  ]);

  let totalVerifiedRevenue = 0;
  let completedTransactionsCount = 0;

  const revenueByTier = completedTxs.map((t) => {
    const rev = parseFloat(t.totalRevenue) || 0;
    const cnt = parseInt(t.txCount, 10) || 0;
    totalVerifiedRevenue += rev;
    completedTransactionsCount += cnt;
    return {
      tierCode: t.tierCode || 'OTHER',
      tierName: t.tierName || t.tierCode || 'Course / Tier',
      totalRevenue: rev,
      txCount: cnt,
    };
  });

  const pendingCount = parseInt((pendingStats as any[])[0]?.count, 10) || 0;
  const pendingAmount = parseFloat((pendingStats as any[])[0]?.totalAmount) || 0;

  return {
    dateRangeLabel: label,
    totalVerifiedRevenue,
    completedTransactionsCount,
    pendingTransactionsCount: pendingCount,
    pendingTotalAmount: pendingAmount,
    failedTransactionsCount: failedCount,
    revenueByTier,
  };
};

export interface InstallmentsSummaryResult {
  totalPlans: number;
  activePlans: number;
  completedPlans: number;
  overduePlans: number;
  totalAmountCommitted: number;
  totalInstallmentsCollected: number;
  remainingPendingBalance: number;
  plansDueInNext7Days: number;
}

export const fetchInstallmentsSummary = async (): Promise<InstallmentsSummaryResult> => {
  const now = new Date();
  const nextWeek = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  const [allPlans, overdueCount, dueSoonCount] = await Promise.all([
    StudentInstallmentPlan.findAll({
      attributes: ['status', 'totalAmount', 'installmentAmount', 'paidInstallments', 'totalInstallments'],
      raw: true,
    }),
    StudentInstallmentPlan.count({
      where: {
        status: { [Op.or]: ['overdue', 'active'] },
        nextDueDate: { [Op.lt]: now },
      },
    }),
    StudentInstallmentPlan.count({
      where: {
        status: 'active',
        nextDueDate: { [Op.between]: [now, nextWeek] },
      },
    }),
  ]);

  let totalPlans = (allPlans as any[]).length;
  let activePlans = 0;
  let completedPlans = 0;
  let totalAmountCommitted = 0;
  let totalInstallmentsCollected = 0;

  for (const p of allPlans as any[]) {
    if (p.status === 'active') activePlans++;
    if (p.status === 'completed') completedPlans++;
    const tot = parseFloat(p.totalAmount) || 0;
    const inst = parseFloat(p.installmentAmount) || 0;
    const paid = parseInt(p.paidInstallments, 10) || 0;
    totalAmountCommitted += tot;
    totalInstallmentsCollected += inst * paid;
  }

  return {
    totalPlans,
    activePlans,
    completedPlans,
    overduePlans: overdueCount,
    totalAmountCommitted,
    totalInstallmentsCollected,
    remainingPendingBalance: Math.max(0, totalAmountCommitted - totalInstallmentsCollected),
    plansDueInNext7Days: dueSoonCount,
  };
};

export interface AssignmentSubmissionsSummaryResult {
  totalAssignments: number;
  totalSubmissions: number;
  pendingSubmissions: number;
  approvedSubmissions: number;
  rejectedSubmissions: number;
  recentPendingList: { assignmentTitle: string; courseTitle: string; studentName: string; submittedAt: string }[];
}

export const fetchAssignmentSubmissionsSummary = async (): Promise<AssignmentSubmissionsSummaryResult> => {
  const [totalAssignments, totalSubmissions, pendingSubmissions, approvedSubmissions, rejectedSubmissions, samplePending] = await Promise.all([
    Assignment.count(),
    Submission.count(),
    Submission.count({ where: { status: 'pending' } }),
    Submission.count({ where: { status: 'approved' } }),
    Submission.count({ where: { status: 'rejected' } }),
    Submission.findAll({
      where: { status: 'pending' },
      include: [
        { model: Assignment, as: 'assignment', attributes: ['title'], include: [{ model: Course, as: 'course', attributes: ['title'] }] },
        { model: User, as: 'student', attributes: ['name'] },
      ],
      limit: 6,
      order: [['createdAt', 'DESC']],
    }),
  ]);

  const recentPendingList = (samplePending as any[]).map((s) => ({
    assignmentTitle: s.assignment?.title || 'Assignment Task',
    courseTitle: s.assignment?.course?.title || 'Course',
    studentName: s.student?.name || 'Student',
    submittedAt: s.createdAt ? new Date(s.createdAt).toISOString().split('T')[0] : 'Recent',
  }));

  return {
    totalAssignments,
    totalSubmissions,
    pendingSubmissions,
    approvedSubmissions,
    rejectedSubmissions,
    recentPendingList,
  };
};

export interface WebinarSummaryResult {
  totalLeads: number;
  attendedLeads: number;
  newLeadsInRange: number;
  dateRangeLabel: string;
  sourceBreakdown: { source: string; count: number }[];
}

export const fetchWebinarSummary = async (rangeType = 'thisMonth'): Promise<WebinarSummaryResult> => {
  const { start, end, label } = getDateRange(rangeType);

  const [totalLeads, attendedLeads, newLeadsInRange, rawSources] = await Promise.all([
    WebinarRegistration.count(),
    WebinarRegistration.count({ where: { attended: true } }),
    WebinarRegistration.count({
      where: { createdAt: { [Op.between]: [start, end] } },
    }),
    WebinarRegistration.findAll({
      attributes: ['source', [fn('COUNT', col('id')), 'count']],
      group: ['source'],
      order: [[literal('"count"'), 'DESC']],
      limit: 5,
      raw: true,
    }),
  ]);

  return {
    totalLeads,
    attendedLeads,
    newLeadsInRange,
    dateRangeLabel: label,
    sourceBreakdown: (rawSources as any[]).map((s) => ({ source: s.source || 'organic', count: Number(s.count) })),
  };
};

// ── FULL SYSTEM SNAPSHOT (Calculated for Baseline AI Prompt) ───────────────

export const fetchSystemSnapshot = async (rangeType = 'thisMonth') => {
  const [students, revenue, courses, submissions, installments, webinar] = await Promise.all([
    fetchStudentStats(rangeType),
    fetchRevenueReport(rangeType),
    fetchCoursePerformance(),
    fetchAssignmentSubmissionsSummary(),
    fetchInstallmentsSummary(),
    fetchWebinarSummary(rangeType),
  ]);

  return {
    generatedAtIST: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
    rangeLabel: students.dateRangeLabel,
    students,
    revenue,
    courses,
    submissions,
    installments,
    webinar,
  };
};
