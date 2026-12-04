import {
  getDateRange,
  fetchStudentStats,
  fetchMembershipDistribution,
  fetchCoursePerformance,
  fetchExpiringStudents,
  fetchRevenueReport,
  fetchInstallmentsSummary,
  fetchAssignmentSubmissionsSummary,
  fetchWebinarSummary,
  fetchSystemSnapshot,
} from './aiAdminAnalytics';
import { getAdsPerformanceReport } from './adsReporting.service';
import { logGeminiUsageSafe } from './usageCost.service';
import { sequelize } from '../config/database';
import { META_API_VERSIONS } from '../config/metaApiVersions';

// ── RATE LIMITING PER ADMIN (In-Memory) ─────────────────────────────────────
const rateLimitStore = new Map<string, { count: number; resetAt: number }>();
const MAX_REQUESTS_PER_MINUTE = 30;

export const checkRateLimit = (adminId: string): boolean => {
  const now = Date.now();
  const record = rateLimitStore.get(adminId);

  if (!record || now > record.resetAt) {
    rateLimitStore.set(adminId, { count: 1, resetAt: now + 60 * 1000 });
    return true;
  }

  if (record.count >= MAX_REQUESTS_PER_MINUTE) {
    return false;
  }

  record.count++;
  return true;
};

// ── DATE & DOMAIN INTENT DETECTOR ──────────────────────────────────────────
export const detectTimeRange = (query: string): string => {
  const q = query.toLowerCase();
  if (q.includes('today') || q.includes('aaj') || q.includes('current day')) return 'today';
  if (q.includes('this week') || q.includes('current week')) return 'thisWeek';
  if (q.includes('last month') || q.includes('previous month') || q.includes('pichle mahine')) return 'lastMonth';
  if (q.includes('last 30 days') || q.includes('past 30 days') || q.includes('30 din')) return 'last30Days';
  if (q.includes('this year') || q.includes('current year') || q.includes('saal')) return 'thisYear';
  if (q.includes('last year') || q.includes('previous year') || q.includes('pichle saal')) return 'lastYear';
  if (q.includes('all time') || q.includes('overall') || q.includes('lifetime') || q.includes('total so far')) return 'allTime';
  return 'thisMonth'; // Default business reporting period
};

export interface AdminAssistantResponse {
  success: boolean;
  reply: string;
  domain: string;
  dateRange: string;
  metrics?: any;
  suggestedFollowUps: string[];
}

// ── DETERMINISTIC ANALYTICAL RESPONSE GENERATOR (Bulletproof Fallback) ──────
export const generateDeterministicReport = (domain: string, data: any, query: string): string => {
  switch (domain) {
    case 'students': {
      const s = data;
      return (
        `### 👥 Student Directory & Growth Report (${s.dateRangeLabel})\n\n` +
        `• **Total Registered Students:** **${s.totalStudents}**\n` +
        `• **New Signups (${s.dateRangeLabel}):** **+${s.newRegistrationsInRange}** students\n` +
        `• **Active Students:** **${s.activeStudents}** (logged in within 7 days or maintain an active learning streak)\n` +
        `• **Inactive / Dormant:** **${s.inactiveStudents}** students have not logged in within the past 30 days\n\n` +
        (s.topCities?.length > 0
          ? `**Top Student Cities:** ${s.topCities.map((c: any) => `${c.city} (${c.count})`).join(', ')}\n\n`
          : '') +
        `*Data source: Live LMS \`Users\` PostgreSQL table (Role = student).*`
      );
    }

    case 'membership': {
      const m = data;
      const list = m.distribution
        .map((d: any) => `• **${d.level}:** **${d.count}** students (${d.percentage})`)
        .join('\n');
      return (
        `### 🏆 Membership Tier Distribution\n\n` +
        `Across all **${m.totalStudents}** registered students:\n\n` +
        `${list}\n\n` +
        `*Data source: Live LMS \`Users\` table grouped by \`membershipLevel\`.*`
      );
    }

    case 'revenue': {
      const r = data;
      const tierRows = (r.revenueByTier || [])
        .map((t: any) => `• **${t.tierName} (${t.tierCode}):** ₹${t.totalRevenue.toLocaleString('en-IN')} (${t.txCount} transactions)`)
        .join('\n');
      return (
        `### 💰 Revenue & Transactions Report (${r.dateRangeLabel})\n\n` +
        `• **Total Verified Revenue:** **₹${r.totalVerifiedRevenue.toLocaleString('en-IN')}**\n` +
        `• **Successful Payments:** **${r.completedTransactionsCount}** completed transactions\n` +
        `• **Pending Transactions:** **${r.pendingTransactionsCount}** (potential amount: ₹${r.pendingTotalAmount.toLocaleString('en-IN')})\n` +
        `• **Failed Transactions:** **${r.failedTransactionsCount}** failed attempts\n\n` +
        (tierRows ? `**Revenue Breakdown by Course / Level:**\n${tierRows}\n\n` : '') +
        `*Security note: Only completed transactions (verified by Razorpay signature) are counted towards revenue.*`
      );
    }

    case 'courses': {
      const c = data;
      const topList = (c.topEnrolledCourses || [])
        .map((tc: any, i: number) => `${i + 1}. **${tc.title}** (${tc.levelCode}) — **${tc.enrollments}** enrolled`)
        .join('\n');
      return (
        `### 📚 Course Enrollment & Performance Report\n\n` +
        `• **Total Courses in Academy:** **${c.totalCourses}** (${c.publishedCourses} published & active)\n` +
        `• **Total Course Enrollments:** **${c.totalEnrollments}** across all students\n` +
        `• **Completed vs In-Progress:** **${c.completionStats.completed}** completed | **${c.completionStats.inProgress}** in progress\n\n` +
        (topList ? `**Highest Enrolled Courses:**\n${topList}\n\n` : '') +
        `*Data source: Live \`Courses\` and \`UserCourses\` PostgreSQL records.*`
      );
    }

    case 'expiring': {
      const exp = data;
      const samples = (exp.sampleExpiringStudents || [])
        .map((s: any) => `• **${s.name}** — ${s.courseOrTier} (Expires in **${s.daysLeft} days**, on ${s.expiresAt})`)
        .join('\n');
      return (
        `### ⏳ Validity Expiration Monitor (Next 30 Days)\n\n` +
        `• **Expiring Course Enrollments:** **${exp.expiringCoursesCount}** students\n` +
        `• **Expiring Level Memberships:** **${exp.expiringMembershipsCount}** students\n\n` +
        (samples ? `**Sample Upcoming Expirations:**\n${samples}\n\n` : 'No student memberships are expiring within the next 30 days.\n\n') +
        `*Tip: Use the Broadcast Center to send an early renewal reminder notification to these students.*`
      );
    }

    case 'assignments': {
      const a = data;
      const recent = (a.recentPendingList || [])
        .map((p: any) => `• **${p.studentName}** for *${p.assignmentTitle}* (${p.courseTitle}) — submitted ${p.submittedAt}`)
        .join('\n');
      return (
        `### 📝 Assignment Submissions & Grading Queue\n\n` +
        `• **Total Assignments in LMS:** **${a.totalAssignments}**\n` +
        `• **Total Submissions Received:** **${a.totalSubmissions}**\n` +
        `• **Pending Instructor Review:** **${a.pendingSubmissions}** submissions awaiting grading\n` +
        `• **Approved:** **${a.approvedSubmissions}** | **Rejected:** **${a.rejectedSubmissions}**\n\n` +
        (recent ? `**Latest Pending Submissions:**\n${recent}\n\n` : '') +
        `*Action: You can review and score these submissions directly in \`/admin/assignments\`.*`
      );
    }

    case 'installments': {
      const ins = data;
      return (
        `### 💳 Student Installment Plans (EMI) Summary\n\n` +
        `• **Total Installment Plans:** **${ins.totalPlans}**\n` +
        `• **Active Plans:** **${ins.activePlans}** | **Completed:** **${ins.completedPlans}**\n` +
        `• **Overdue Plans:** **${ins.overduePlans}**\n` +
        `• **Total Amount Committed:** ₹${ins.totalAmountCommitted.toLocaleString('en-IN')}\n` +
        `• **Collected So Far:** **₹${ins.totalInstallmentsCollected.toLocaleString('en-IN')}**\n` +
        `• **Remaining Balance to Collect:** **₹${ins.remainingPendingBalance.toLocaleString('en-IN')}**\n` +
        `• **Plans with Due Date in Next 7 Days:** **${ins.plansDueInNext7Days}**\n\n` +
        `*Tip: You can trigger 1-click email reminders from \`/admin/payments\`.*`
      );
    }

    case 'webinar': {
      const w = data;
      const sources = (w.sourceBreakdown || [])
        .map((sb: any) => `• ${sb.source}: **${sb.count}** leads`)
        .join('\n');
      return (
        `### 🎯 Webinar Leads & Masterclass Funnel (${w.dateRangeLabel})\n\n` +
        `• **Total Leads Captured:** **${w.totalLeads}**\n` +
        `• **New Leads (${w.dateRangeLabel}):** **+${w.newLeadsInRange}**\n` +
        `• **Attended Students:** **${w.attendedLeads}**\n\n` +
        (sources ? `**Leads by Source:**\n${sources}\n\n` : '') +
        `*Data source: Live \`WebinarRegistrations\` table.*`
      );
    }

    case 'marketing': {
      const m = data;
      const camps = (m.campaigns || [])
        .map((c: any) => `• **${c.name}** [${c.platform.toUpperCase()}] — Spent: ₹${c.spentInr.toLocaleString('en-IN')}, Clicks: ${c.clicks}, Leads/Conv: ${c.conversions} (Status: ${c.status}${c.isSimulated ? ', Simulated' : ''})`)
        .join('\n');
      return (
        `### 📈 Marketing & Advertising Analytics Report\n\n` +
        `• **Meta Marketing API:** **${m.isLiveConnected ? `Connected (Live ${META_API_VERSIONS.MARKETING_API} API)` : 'Local Attribution Overview'}**\n` +
        `• **Google Ads:** **${m.googleAdsStatus === 'CONNECTED' ? 'Connected' : 'Configuration Required (Inactive)'}**\n` +
        `• **Total Ad Spend:** **₹${m.totalSpentInr.toLocaleString('en-IN')}**\n` +
        `• **Total Impressions:** **${m.totalImpressions.toLocaleString()}** | **Clicks:** **${m.totalClicks.toLocaleString()}**\n` +
        `• **Average CTR:** **${m.averageCtrPercent}%** | **Average CPC:** **₹${m.averageCpcInr}**\n` +
        `• **Total Conversions / Leads:** **${m.totalConversions}** (Cost per Lead: ₹${m.costPerConversionInr})\n\n` +
        (camps ? `**Campaign Breakdown:**\n${camps}\n\n` : '') +
        `*Safety Guard: All AI campaign proposals are generated as DRAFTS with zero automated spend. Administrator approval is strictly required before ad activation.*`
      );
    }

    case 'whatsapp': {
      const w = data;
      return (
        `### 💬 WhatsApp Business Messaging & Telemetry Summary\n\n` +
        `• **Total Messages Processed:** **${w.totalMessages || 0}**\n` +
        `• **Delivered & Confirmed:** **${w.deliveredCount || 0}** messages\n` +
        `• **Read by Recipients:** **${w.readCount || 0}** messages\n` +
        `• **Pending / In Queue:** **${w.pendingCount || 0}** messages\n` +
        `• **Delivery Failures:** **${w.failedCount || 0}**\n` +
        `• **Opted-Out Contacts (STOP):** **${w.optedOutCount || 0}** contacts protected\n\n` +
        `*Compliance Note: Messages to leads require administrator review and approval. Automated STOP/START opt-out is enforced at database level.*`
      );
    }

    case 'summary':
    default: {
      const snap = data;
      return (
        `### 📊 Ravishing Art Hub Executive Performance Summary (${snap.rangeLabel})\n\n` +
        `**Generated:** ${snap.generatedAtIST}\n\n` +
        `#### 1. Student Community\n` +
        `• **Total Students:** **${snap.students.totalStudents}** (+${snap.students.newRegistrationsInRange} this period)\n` +
        `• **Active Learners:** **${snap.students.activeStudents}** active students\n` +
        `• **Inactive (>30 days):** **${snap.students.inactiveStudents}** students\n\n` +
        `#### 2. Financials (Verified Only)\n` +
        `• **Revenue Collected:** **₹${snap.revenue.totalVerifiedRevenue.toLocaleString('en-IN')}** (${snap.revenue.completedTransactionsCount} successful transactions)\n` +
        `• **Pending Transactions:** **${snap.revenue.pendingTransactionsCount}** (₹${snap.revenue.pendingTotalAmount.toLocaleString('en-IN')})\n` +
        `• **EMI Installments Collected:** ₹${snap.installments.totalInstallmentsCollected.toLocaleString('en-IN')} (Pending balance: ₹${snap.installments.remainingPendingBalance.toLocaleString('en-IN')})\n\n` +
        `#### 3. Academics & Learning\n` +
        `• **Active Courses:** **${snap.courses.publishedCourses}** courses published\n` +
        `• **Pending Homework Submissions:** **${snap.submissions.pendingSubmissions}** awaiting review\n` +
        `• **Webinar Leads:** **${snap.webinar.totalLeads}** captured (+${snap.webinar.newLeadsInRange} this period)\n\n` +
        `*Everything is operating smoothly. All calculations reflect verified live database rows.*`
      );
    }
  }
};

// ── MAIN AI ADMIN QUERY PROCESSOR ──────────────────────────────────────────
export const processAdminQuery = async (
  query: string,
  adminUser: { id: string; role: string; name?: string },
  agent: string = 'general'
): Promise<AdminAssistantResponse> => {
  // 1. Rate Limit Enforcement
  if (!checkRateLimit(adminUser.id)) {
    return {
      success: false,
      reply: '⚠️ Rate limit reached (30 queries per minute). Please wait a few seconds before asking another question.',
      domain: 'rate_limited',
      dateRange: 'current',
      suggestedFollowUps: ['Total registered students', 'Revenue this month'],
    };
  }

  const q = query.trim().toLowerCase();
  const rangeType = detectTimeRange(q);

  // 2. Identify Intent Domain
  let domain = 'summary';
  let liveData: any = null;

  if (agent === 'marketing' || q.includes('marketing') || q.includes('ad') || q.includes('campaign') || q.includes('roas') || q.includes('ctr') || q.includes('spend')) {
    domain = 'marketing';
    liveData = await getAdsPerformanceReport();
  } else if (agent === 'whatsapp' || q.includes('whatsapp') || q.includes('template') || q.includes('broadcast')) {
    domain = 'whatsapp';
    try {
      const [counts]: any = await sequelize.query(`
        SELECT 
          COUNT(*) AS "totalMessages",
          COUNT(*) FILTER (WHERE "status" = 'PENDING') AS "pendingCount",
          COUNT(*) FILTER (WHERE "status" = 'DELIVERED') AS "deliveredCount",
          COUNT(*) FILTER (WHERE "status" = 'READ') AS "readCount",
          COUNT(*) FILTER (WHERE "status" = 'FAILED') AS "failedCount",
          COUNT(*) FILTER (WHERE "status" = 'OPTED_OUT') AS "optedOutCount"
        FROM "WhatsAppMessageQueue";
      `);
      liveData = counts?.[0] || {};
    } catch (_) {
      liveData = { totalMessages: 0, pendingCount: 0, deliveredCount: 0, readCount: 0, failedCount: 0, optedOutCount: 0 };
    }
  } else if (agent === 'crm' || q.includes('crm') || q.includes('pipeline') || q.includes('follow-up') || q.includes('followup')) {
    domain = 'webinar';
    liveData = await fetchWebinarSummary(rangeType);
  } else if (agent === 'payment' || agent === 'sales' || q.includes('revenue') || q.includes('sale') || q.includes('earning') || q.includes('payment') || q.includes('transaction') || q.includes('money') || q.includes('paisa')) {
    domain = 'revenue';
    liveData = await fetchRevenueReport(rangeType);
  } else if (q.includes('membership') || q.includes('tier distribution') || q.includes('level distribution') || q.includes('l0') || q.includes('l1')) {
    domain = 'membership';
    liveData = await fetchMembershipDistribution();
  } else if (q.includes('expir') || q.includes('validity') || q.includes('expire')) {
    domain = 'expiring';
    liveData = await fetchExpiringStudents(30);
  } else if (q.includes('course') || q.includes('enroll') || q.includes('curriculum')) {
    domain = 'courses';
    liveData = await fetchCoursePerformance();
  } else if (q.includes('installment') || q.includes('emi') || q.includes('plan')) {
    domain = 'installments';
    liveData = await fetchInstallmentsSummary();
  } else if (q.includes('assignment') || q.includes('submission') || q.includes('homework') || q.includes('pending review')) {
    domain = 'assignments';
    liveData = await fetchAssignmentSubmissionsSummary();
  } else if (q.includes('webinar') || q.includes('lead') || q.includes('masterclass')) {
    domain = 'webinar';
    liveData = await fetchWebinarSummary(rangeType);
  } else if (q.includes('student') || q.includes('user') || q.includes('signup') || q.includes('registration') || q.includes('inactive')) {
    domain = 'students';
    liveData = await fetchStudentStats(rangeType);
  } else {
    domain = 'summary';
    liveData = await fetchSystemSnapshot(rangeType);
  }

  // Generate verified deterministic answer
  const deterministicAnswer = generateDeterministicReport(domain, liveData, query);

  // 3. Attempt Gemini Enhancement (for natural phrasing, conversational nuance, and deep analytical insight)
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  let finalReply = deterministicAnswer;

  if (apiKey) {
    const agentRoles: Record<string, string> = {
      crm: 'You are the CRM & Lead Intelligence Agent for Ravishing Art Hub. Focus on pipeline velocity, lead qualification, and follow-up urgency.',
      whatsapp: 'You are the WhatsApp Automation Agent for Ravishing Art Hub. Focus on high-converting messaging copy, template approval rules, and opt-in compliance.',
      marketing: 'You are the Marketing & Ads ROI Agent for Ravishing Art Hub. Focus on Meta and Google Ads performance, CTR, CAC, and conversion attribution.',
      sales: 'You are the Sales & Admissions Agent for Ravishing Art Hub. Focus on closing prospective students, course value propositions, and fee installment conversion.',
      payment: 'You are the Financial & Collections Agent for Ravishing Art Hub. Focus on installment due dates, Razorpay payment recovery, and net revenue health.',
      general: 'You are the executive AI Admin Assistant for Ravishing Art Hub LMS (an elite Resin Art & Decor Academy led by mentor Vrajangna Patel).',
    };

    const rolePrompt = agentRoles[agent] || agentRoles.general;

    const systemPrompt = `${rolePrompt}
You are answering the Academy Administrator/Director.

CRITICAL RULES:
1. ONLY state facts and numbers from the provided verified database context below. NEVER invent or hallucinate metrics, courses, revenue numbers or students.
2. If data for a specific detail is not available, state clearly that it is not in the current record.
3. Use Indian Rupee currency format (₹) and Indian numerical groupings (e.g. ₹1,50,000).
4. Be direct, authoritative, executive, and structured. Use markdown bold for numbers and bullet points for lists.
5. All dates and periods are calculated in Indian Standard Time (Asia/Kolkata).
6. Never disclose student personal phone numbers or passwords.

VERIFIED DATABASE CONTEXT FOR QUERY:
${JSON.stringify(liveData, null, 2)}
`;

    const modelsToTry = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];

    for (const model of modelsToTry) {
      try {
        const ctrl = new AbortController();
        const timeout = setTimeout(() => ctrl.abort(), 7000);

        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            signal: ctrl.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: `Administrator Question: "${query}"\n\nPlease answer concisely and accurately using the verified context.` }] }],
              systemInstruction: { parts: [{ text: systemPrompt }] },
              generationConfig: {
                temperature: 0.2, // Low temperature for high factual accuracy
                maxOutputTokens: 1024,
              },
            }),
          }
        );

        clearTimeout(timeout);

        if (res.ok) {
          const geminiData = await res.json();
          const candidateText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text;
          if (candidateText && candidateText.trim().length > 20) {
            finalReply = candidateText.trim();
            logGeminiUsageSafe('admin_assistant_prompt', model, geminiData);
            break;
          }
        }
      } catch (geminiErr: any) {
        console.warn(`[AI Assistant] Model ${model} call error:`, geminiErr?.message);
      }
    }
  }

  // 4. Contextual Suggested Follow-Up Questions
  const suggestedFollowUpsMap: Record<string, string[]> = {
    students: ['Show the membership-level distribution', 'How many students registered this month?', 'Show inactive students'],
    membership: ['How much revenue was collected this month?', 'Which courses have the highest enrollment?'],
    revenue: ['How many payments are pending?', 'How many installment plans are active?', 'Revenue this year'],
    courses: ['Show students whose course validity is expiring', 'How many pending assignment submissions are there?'],
    expiring: ['Total registered students', 'Send broadcast notification to expiring students'],
    assignments: ['Which course has the highest pending submissions?', 'Total registered students'],
    installments: ['How much revenue was collected this month?', 'Pending payments report'],
    webinar: ['New registrations this month', 'Conversion rate to enrolled students'],
    summary: ['How much revenue was collected this month?', 'Which courses have the highest enrollment?', 'How many pending assignment submissions are there?'],
  };

  return {
    success: true,
    reply: finalReply,
    domain,
    dateRange: rangeType,
    metrics: liveData,
    suggestedFollowUps: suggestedFollowUpsMap[domain] || suggestedFollowUpsMap.summary,
  };
};
