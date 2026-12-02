import db from '../models';
import { Op } from 'sequelize';
import { logGeminiUsageSafe } from './usageCost.service';

// ── RATE LIMITING PER STUDENT (In-Memory) ───────────────────────────────────
const studentRateLimitStore = new Map<string, { count: number; resetAt: number }>();
const MAX_REQUESTS_PER_MINUTE = 25;

export const checkStudentRateLimit = (studentId: string): boolean => {
  const now = Date.now();
  const record = studentRateLimitStore.get(studentId);

  if (!record || now > record.resetAt) {
    studentRateLimitStore.set(studentId, { count: 1, resetAt: now + 60 * 1000 });
    return true;
  }

  if (record.count >= MAX_REQUESTS_PER_MINUTE) {
    return false;
  }

  record.count++;
  return true;
};

// ── FETCH AUTHORIZED STUDENT CONTEXT ────────────────────────────────────────
export interface AuthorizedStudentContext {
  student: {
    id: string;
    name: string;
    membershipLevel: string;
    xpPoints: number;
    streak: number;
    rank?: string;
  };
  enrolledCourses: Array<{
    id: string;
    title: string;
    description: string;
    levelCode: string | null;
    progress: number;
    status: string;
    chapters: Array<{ id: string; title: string }>;
    assignments: Array<{ id: string; title: string; points: number; dueDate: Date }>;
  }>;
  submissions: Array<{
    id: string;
    assignmentId: string;
    status: string;
    pointsAwarded: number;
  }>;
  skills: {
    resinBasics: number;
    mixing: number;
    colourTheory: number;
    finishing: number;
    creativity: number;
    professionalQuality: number;
  } | null;
  pendingAssignmentsCount: number;
}

export const fetchStudentAuthorizedContext = async (studentId: string): Promise<AuthorizedStudentContext> => {
  // 1. Fetch user
  const user = await db.User.findByPk(studentId, {
    attributes: ['id', 'name', 'email', 'membershipLevel', 'xpPoints', 'streak', 'rank'],
  });

  const studentData = {
    id: studentId,
    name: user?.name || 'Artist',
    membershipLevel: user?.membershipLevel || 'GENERAL',
    xpPoints: user?.xpPoints || 0,
    streak: user?.streak || 0,
    rank: user?.rank || 'Student Artist',
  };

  // 2. Fetch enrolled UserCourses
  const userCourses = await db.UserCourse.findAll({
    where: {
      userId: studentId,
      status: { [Op.in]: ['enrolled', 'completed'] },
    },
  });

  const enrolledCourseIds = userCourses.map((uc: any) => uc.courseId);

  let enrolledCourses: any[] = [];
  if (enrolledCourseIds.length > 0) {
    const rawCourses = await db.Course.findAll({
      where: {
        id: { [Op.in]: enrolledCourseIds },
      },
      include: [
        {
          model: db.Chapter,
          as: 'chapters',
          attributes: ['id', 'title'],
        },
        {
          model: db.Assignment,
          as: 'assignments',
          attributes: ['id', 'title', 'points', 'dueDate'],
        },
      ],
      order: [['order', 'ASC']],
    });

    enrolledCourses = rawCourses.map((c: any) => {
      const uc = userCourses.find((u: any) => u.courseId === c.id);
      return {
        id: c.id,
        title: c.title,
        description: c.description || '',
        levelCode: c.levelCode || null,
        progress: uc?.progress || 0,
        status: uc?.status || 'enrolled',
        chapters: (c.chapters || []).map((ch: any) => ({ id: ch.id, title: ch.title })),
        assignments: (c.assignments || []).map((asg: any) => ({
          id: asg.id,
          title: asg.title,
          points: asg.points,
          dueDate: asg.dueDate,
        })),
      };
    });
  }

  // 3. Fetch Student Submissions
  const submissions = await db.Submission.findAll({
    where: { studentId },
    attributes: ['id', 'assignmentId', 'status', 'pointsAwarded'],
  });

  // Calculate pending assignments
  const submittedAssignmentIds = new Set(submissions.map((s: any) => s.assignmentId));
  let pendingCount = 0;
  for (const c of enrolledCourses) {
    for (const asg of c.assignments) {
      if (!submittedAssignmentIds.has(asg.id)) {
        pendingCount++;
      }
    }
  }

  // 4. Fetch Skills
  const skillsRecord = await db.Skill.findOne({ where: { userId: studentId } });
  const skills = skillsRecord
    ? {
        resinBasics: skillsRecord.resinBasics || 0,
        mixing: skillsRecord.mixing || 0,
        colourTheory: skillsRecord.colourTheory || 0,
        finishing: skillsRecord.finishing || 0,
        creativity: skillsRecord.creativity || 0,
        professionalQuality: skillsRecord.professionalQuality || 0,
      }
    : null;

  return {
    student: studentData,
    enrolledCourses,
    submissions: submissions.map((s: any) => ({
      id: s.id,
      assignmentId: s.assignmentId,
      status: s.status,
      pointsAwarded: s.pointsAwarded,
    })),
    skills,
    pendingAssignmentsCount: pendingCount,
  };
};

// ── EXPERT RESIN TROUBLESHOOTING ENGINE ─────────────────────────────────────
export interface ResinKnowledgeMatch {
  topic: string;
  problem: string;
  cause: string;
  solution: string[];
  hinglishSummary: string;
  suggestedQuestions: string[];
}

export const RESIN_TROUBLESHOOTING_DATABASE: ResinKnowledgeMatch[] = [
  {
    topic: 'sticky_curing',
    problem: 'Sticky, tacky, or soft resin after 24-48 hours',
    cause: 'Incorrect ratio (measuring by weight instead of volume or vice versa), incomplete 3-5 min mixing, unmixed resin scraped from cup sides/bottom, temperature below 22°C, or high humidity (>60%).',
    solution: [
      '**Check your mixing ratio**: Verify whether your epoxy is 2:1 or 3:1 BY WEIGHT or BY VOLUME. Never mix them up!',
      '**Double Cup Method**: Stir for 3 full minutes scraping sides and bottom, pour into a fresh clean cup, and stir for another 1-2 minutes with a fresh stick.',
      '**Room Temperature**: Resin requires 24°C–28°C (75°F–82°F) to cure properly. If your studio is cold, use a space heater or heating mat.',
      '**How to fix currently sticky pieces**: If mildly tacky after 48h, you can sand the surface lightly with 400-grit sandpaper, wipe with isopropyl alcohol, and pour a fresh thin topcoat of properly mixed 2:1 clear resin.',
    ],
    hinglishSummary: 'Agar resin sticky reh gaya hai toh usually ratio galat hua hai ya mixing cup ke sides se unmixed resin chala gaya. Solution: 24-28°C temperature rakhein, 3-5 minute achhe se mix karein, aur agar surface halka tacky hai toh light sand karke fresh clear topcoat daal sakte hain.',
    suggestedQuestions: [
      'What is the difference between 2:1 and 3:1 mixing ratio?',
      'How do I remove bubbles without overheating the resin?',
      'How to do the double cup mixing method?',
    ],
  },
  {
    topic: 'bubbles',
    problem: 'Bubbles or micro-bubbles trapped inside cured resin',
    cause: 'Vigorous stirring whipping air into resin, cold resin with high viscosity, or porous surfaces (like untreated wood/paper) outgassing.',
    solution: [
      '**Warm Water Bath**: Keep Resin (Part A) bottles in warm water (30°C–35°C) for 10 minutes before mixing to dramatically lower viscosity.',
      '**Slow Stirring**: Stir in one consistent direction slowly. Never whip or beat resin like cake batter.',
      '**Heat Gun / Blowtorch**: After pouring, wait 2-3 minutes for micro-bubbles to rise to the top. Pass an embossing heat gun 6–8 inches above the surface in sweeping motions.',
      '**99% Isopropyl Alcohol**: Lightly mist the surface with 99% isopropyl alcohol from a fine spray bottle to pop micro-bubbles instantly without heat marks.',
      '**Seal Porous Surfaces**: Always seal raw MDF wood, canvas, or dried flowers with a thin primer coat of resin or Mod Podge before full casting.',
    ],
    hinglishSummary: 'Bubbles ko hatane ke liye mixing se pehle Resin bottle ko gungune paani (warm water bath) me 10 min rakhein taaki wo patla ho jaye. Pouring ke baad 2 minute wait karein aur heat gun 6-8 inch door se sweep karein ya 99% Isopropyl alcohol ka halka spray karein.',
    suggestedQuestions: [
      'How do I create white ocean wave cells?',
      'Why is my resin turning yellow or cloudy?',
      'How to prep MDF wood board before pouring resin?',
    ],
  },
  {
    topic: 'ocean_waves',
    problem: 'How to create 3D ocean ripples, lacing, and white sea-foam cells',
    cause: 'Technique requires specific pigment density (opaque white paste), temperature, and air manipulation.',
    solution: [
      '**Use Dense White Pigment Paste**: Never use liquid water-based white acrylic. Use high-density artist resin pigment paste (like CastArt or ResinRock white paste).',
      '**Layering Gradient**: Pour dark blue/navy at the deep end, turquoise/teal in the middle, and clear resin with sand at the shore.',
      '**The White Line**: Pour a thin, solid line of white resin right at the border of the blue and clear water.',
      '**Heat Gun Technique**: Tilt your heat gun at a 45-degree angle on low speed. Gently push the white resin back over the transparent blue resin in a rolling motion. As it cools, surface tension pulls it into authentic seafoam cells!',
    ],
    hinglishSummary: 'Ocean wave lacing ke liye opaque White Pigment Paste use karein (water-based paint nahi). Blue aur clear boundary pe white line daalein, fir heat gun ko 45° angle pe low heat me aage push karein. Surface tension se natural seafoam cells banenge!',
    suggestedQuestions: [
      'What heat gun temperature is best for ocean cells?',
      'How to create multi-layer 3D ocean depth?',
      'Why are my ocean cells disappearing or blurring?',
    ],
  },
  {
    topic: 'flower_preservation',
    problem: 'Bridal varmala or flower preservation (browning, rotting, or bubbling)',
    cause: 'Moisture in fresh flowers reacts with epoxy resin causing rotting, brown discoloration, and gas bubbles.',
    solution: [
      '**100% Moisture Free**: Flowers MUST be completely dehydrated before touching resin. Never cast fresh or semi-dried flowers.',
      '**Silica Gel Sand Method**: Bury the varmala / flowers in fine silica gel crystals in an airtight container for 5–7 days. This preserves the 3D shape and original vibrant floral pigments.',
      '**Pre-Seal Coat**: Dip the dried flowers in a quick seal coat of resin or UV resin spray before placing them in the deep cast mold to prevent air pockets.',
      '**Use Deep Cast Resin**: For blocks thicker than 1.5 inches, use 3:1 Slow Cure Deep Pour resin so it does not overheat (exotherm).',
    ],
    hinglishSummary: 'Wedding varmala ya flowers ko direct resin me nahi daal sakte kyunki moisture se wo kaale pad jayenge. Pehle 5-7 din silica gel beads me dry karein, phir thin sealing karein aur 3:1 deep pour resin me cast karein.',
    suggestedQuestions: [
      'How long do flowers need to dry in silica gel?',
      'Which resin is best for thick wedding keepsakes?',
      'How do I prevent bubbles inside rose petals?',
    ],
  },
  {
    topic: 'surface_defects',
    problem: 'Fish eyes, craters, or uneven dimples on the cured surface',
    cause: 'Surface tension rejection caused by dust, silicone oil droplets, grease, or pouring too thin of a coat.',
    solution: [
      '**Clean with Isopropyl**: Wipe the base or cured piece with 99% isopropyl alcohol and a lint-free microfiber cloth before pouring.',
      '**Avoid Silicone Contamination**: If you used silicone oil for cell effects, wipe the surface thoroughly before applying a clear topcoat.',
      '**Pour Enough Resin**: If a topcoat is too thin, surface tension pulls it into pools leaving bald spots (fish eyes). Ensure at least 1/16 inch coverage.',
      '**Dust Cover Box**: Immediately cover your wet resin piece with a clean inverted cardboard box or plastic bin during the first 12 hours of curing.',
    ],
    hinglishSummary: 'Fish eyes aur craters dust, grease ya silicone residue ki wajah se aate hain. Surface ko 99% isopropyl se saaf karein, proper quantity me pour karein aur pour karne ke turant baad dust cover box se cover karein.',
    suggestedQuestions: [
      'How to fix fish eyes on an existing cured piece?',
      'What is the ideal studio temperature for resin art?',
      'How to polish resin edges to a glass finish?',
    ],
  },
  {
    topic: 'river_tables',
    problem: 'Wood river tables (leakage, bubbles from wood, or resin warping)',
    cause: 'High wood moisture content (>12%), unsealed raw edges outgassing, poor dam sealing, or pouring too thick in one pass.',
    solution: [
      '**Wood Moisture Check**: Wood must be kiln-dried with moisture content below 10-12%.',
      '**Seal the Live Edges**: Paint the live edges of the wood with 2 coats of fast-curing epoxy before placing in the form. This seals all wood pores and stops bubble generation.',
      '**Leak-Proof Dam**: Build form using melamine or HDPE boards, sealed thoroughly with silicone caulking and Sheathing / Tuck tape.',
      '**Deep Pour Resin**: Use 3:1 low-viscosity, slow-curing deep cast epoxy (3-5 day cure time) to prevent thermal runaway and cracking.',
    ],
    hinglishSummary: 'River table ke liye wood dry hona zaroori hai (<10-12% moisture). Live edge ko pehle 2 coats se seal karein taaki wood se bubbles na niklein, aur forms ke liye tuck tape + silicone sealant use karein.',
    suggestedQuestions: [
      'What release tape is best for resin table forms?',
      'How do I flatten and sand a resin river table?',
      'How to calculate resin volume for an irregular river cavity?',
    ],
  },
];

// ── MATCH RESIN TOPIC INTENT ────────────────────────────────────────────────
export const matchResinKnowledge = (query: string): ResinKnowledgeMatch | null => {
  const q = query.toLowerCase();
  if (q.includes('stick') || q.includes('tacky') || q.includes('soft') || q.includes('rubbery') || q.includes('not curing') || q.includes('chipchip')) {
    return RESIN_TROUBLESHOOTING_DATABASE[0];
  }
  if (q.includes('bubble') || q.includes('air') || q.includes('bulbule') || q.includes('foam')) {
    if (q.includes('ocean') || q.includes('wave') || q.includes('sea')) {
      return RESIN_TROUBLESHOOTING_DATABASE[2];
    }
    return RESIN_TROUBLESHOOTING_DATABASE[1];
  }
  if (q.includes('ocean') || q.includes('wave') || q.includes('sea') || q.includes('lacing') || q.includes('beach') || q.includes('lahar')) {
    return RESIN_TROUBLESHOOTING_DATABASE[2];
  }
  if (q.includes('flower') || q.includes('varmala') || q.includes('phool') || q.includes('bouquet') || q.includes('preserv')) {
    return RESIN_TROUBLESHOOTING_DATABASE[3];
  }
  if (q.includes('fish eye') || q.includes('crater') || q.includes('hole') || q.includes('dimple') || q.includes('uneven') || q.includes('rough')) {
    return RESIN_TROUBLESHOOTING_DATABASE[4];
  }
  if (q.includes('table') || q.includes('wood') || q.includes('river') || q.includes('dam') || q.includes('lakdi')) {
    return RESIN_TROUBLESHOOTING_DATABASE[5];
  }
  return null;
};

// ── DETERMINISTIC TUTOR RESPONSE BUILDER ────────────────────────────────────
export const buildDeterministicTutorResponse = (
  query: string,
  context: AuthorizedStudentContext
): { reply: string; topic: string; suggestedFollowUps: string[] } => {
  const q = query.toLowerCase().trim();

  // 1. Check for student progress / assignments query
  if (q.includes('assignment') || q.includes('homework') || q.includes('pending') || q.includes('submission')) {
    const courseTitles = context.enrolledCourses.map((c) => c.title).join(', ');
    const pendingText =
      context.pendingAssignmentsCount > 0
        ? `You currently have **${context.pendingAssignmentsCount} pending assignment(s)** waiting for your creative touch! Submitting them will earn XP and help you level up on the leaderboard.`
        : `✨ Fantastic job! You have **0 pending assignments** in your enrolled courses. Keep up the high standard of craftsmanship!`;

    const reply =
      `Hello ${context.student.name}! Here is your current coursework status:\n\n` +
      `• **Membership Level:** **${context.student.membershipLevel}** (${context.student.rank || 'Student Artist'})\n` +
      `• **XP Points:** **${context.student.xpPoints} XP** | **Streak:** **${context.student.streak} Days** 🔥\n` +
      `• **Enrolled Courses:** ${context.enrolledCourses.length > 0 ? courseTitles : 'You are currently not enrolled in any active courses.'}\n\n` +
      `${pendingText}\n\n` +
      `*Tip from Vrajangna Patel: Consistent daily hands-on practice beats sporadic marathon sessions. Try dedicating 30 minutes today to your next project step!*`;

    return {
      reply,
      topic: 'assignments',
      suggestedFollowUps: [
        'How do I improve my resin finishing score?',
        'Why is my resin still sticky after 24 hours?',
        'How to remove bubbles without overheating?',
      ],
    };
  }

  // 2. Check for student skills inquiry
  if (q.includes('skill') || q.includes('radar') || q.includes('score') || q.includes('level up')) {
    const s = context.skills;
    const skillsBreakdown = s
      ? `• **Resin Basics:** ${s.resinBasics}%\n` +
        `• **Mixing Precision:** ${s.mixing}%\n` +
        `• **Colour Theory:** ${s.colourTheory}%\n` +
        `• **Finishing & Polish:** ${s.finishing}%\n` +
        `• **Creativity & Styling:** ${s.creativity}%\n` +
        `• **Professional Quality:** ${s.professionalQuality}%`
      : 'Complete your first portfolio upload and assignment review to generate your 6-point Skill Radar!';

    return {
      reply:
        `Here is your Skill Mastery breakdown, ${context.student.name}:\n\n` +
        `${skillsBreakdown}\n\n` +
        `To boost your scores, focus on accurate mixing ratios, clean edges, and bubble-free high-gloss finishes in your next assignment!`,
      topic: 'skills',
      suggestedFollowUps: [
        'Tips for mirror-shine resin finishing',
        'How do I create flawless ocean waves?',
        'What are my pending assignments?',
      ],
    };
  }

  // 3. Match resin troubleshooting database
  const match = matchResinKnowledge(query);
  if (match) {
    const steps = match.solution.map((s) => `• ${s}`).join('\n\n');
    const reply =
      `### 🎨 Troubleshooting: ${match.problem}\n\n` +
      `**Probable Cause:**\n${match.cause}\n\n` +
      `**Mentor's Step-by-Step Solution:**\n\n` +
      `${steps}\n\n` +
      `💡 **Quick Hinglish Tip:** *${match.hinglishSummary}*\n\n` +
      `*Remember: Resin art is 70% precision chemistry and 30% creative styling. Don't rush the cure!*`;

    return {
      reply,
      topic: match.topic,
      suggestedFollowUps: match.suggestedQuestions,
    };
  }

  // 4. General resin mentor reply
  return {
    reply:
      `Hello ${context.student.name}! I am your AI Learning Mentor at Ravishing Art Hub.\n\n` +
      `I can guide you step-by-step through:\n` +
      `• **Resin Chemistry & Ratios** (2:1 vs 3:1 by weight/volume)\n` +
      `• **Troubleshooting** (sticky cure, micro-bubbles, fish eyes, cloudiness)\n` +
      `• **Techniques** (ocean wave lacing, geode crystals, marble veins, flower preservation)\n` +
      `• **Your Assignments & Course Progress** across your enrolled courses\n\n` +
      `What resin technique or problem are you working on right now?`,
    topic: 'general_guidance',
    suggestedFollowUps: [
      'Why is my resin still sticky after 24 hours?',
      'How do I remove micro-bubbles without damaging molds?',
      'What are my pending assignments?',
      'How to create authentic white ocean wave cells?',
    ],
  };
};

// ── MAIN STUDENT LEARNING ASSISTANT SERVICE ─────────────────────────────────
export interface StudentAssistantResponse {
  success: boolean;
  reply: string;
  topic: string;
  suggestedFollowUps: string[];
  studentContext: {
    name: string;
    membershipLevel: string;
    enrolledCoursesCount: number;
    pendingAssignmentsCount: number;
  };
}

export const processStudentQuery = async (
  query: string,
  studentId: string,
  targetCourseId?: string
): Promise<StudentAssistantResponse> => {
  // 1. Rate Limiting Check
  if (!checkStudentRateLimit(studentId)) {
    return {
      success: false,
      reply: '⚠️ You are asking questions a bit too fast. Please take a moment to absorb the steps and try again in 30 seconds!',
      topic: 'rate_limited',
      suggestedFollowUps: [
        'Why is my resin still sticky after 24 hours?',
        'How do I create white ocean wave cells?',
      ],
      studentContext: {
        name: 'Student',
        membershipLevel: 'GENERAL',
        enrolledCoursesCount: 0,
        pendingAssignmentsCount: 0,
      },
    };
  }

  // 2. Fetch authenticated student context (enrolled courses only)
  const context = await fetchStudentAuthorizedContext(studentId);

  // If student specified a targetCourseId, verify authorization
  let targetCourse = null;
  if (targetCourseId) {
    targetCourse = context.enrolledCourses.find((c) => c.id === targetCourseId);
    if (!targetCourse) {
      return {
        success: false,
        reply: `🔒 You are not currently enrolled in this course or level. You can explore unlocking this tier from your student dashboard, or ask mentor Vrajangna Patel during our weekly live class!`,
        topic: 'unauthorized_course',
        suggestedFollowUps: [
          'What courses am I enrolled in?',
          'Why is my resin still sticky after 24 hours?',
        ],
        studentContext: {
          name: context.student.name,
          membershipLevel: context.student.membershipLevel,
          enrolledCoursesCount: context.enrolledCourses.length,
          pendingAssignmentsCount: context.pendingAssignmentsCount,
        },
      };
    }
  }

  // 3. Generate verified deterministic baseline
  const deterministicResult = buildDeterministicTutorResponse(query, context);
  let finalReply = deterministicResult.reply;

  // 4. Try Gemini Enhancement
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (apiKey) {
    const enrolledCoursesSummary = context.enrolledCourses.map((c) => ({
      title: c.title,
      level: c.levelCode,
      progress: `${c.progress}%`,
      chaptersCount: c.chapters.length,
      assignmentsCount: c.assignments.length,
    }));

    const systemPrompt = `You are Vraj, the beloved AI Art Mentor at Ravishing Art Hub (created by award-winning resin artist and master coach Vrajangna Patel).
You are mentoring an authenticated student named "${context.student.name}".

STUDENT CONTEXT (STRICT AUTHORIZATION):
- Student Name: ${context.student.name}
- Membership Tier: ${context.student.membershipLevel}
- XP Points: ${context.student.xpPoints} XP | Streak: ${context.student.streak} days
- Enrolled Courses (THE ONLY COURSES THIS STUDENT IS AUTHORIZED TO ACCESS):
${JSON.stringify(enrolledCoursesSummary, null, 2)}
- Pending Assignments Count: ${context.pendingAssignmentsCount}
- Skill Scores: ${JSON.stringify(context.skills || 'No skills recorded yet')}

CRITICAL MENTOR RULES:
1. Warm, encouraging, master-level resin mentor tone. Speak like an experienced, caring teacher.
2. English & Conversational Hinglish: Naturally blend English with common friendly Hindi/Hinglish expressions where helpful ("Haan bilkul", "Ye bahut common issue hai", "Dhyan se note karein", "Don't worry!").
3. ACCURATE RESIN ART SCIENCE:
   - Epoxy Ratios: 2:1 and 3:1. Emphasize checking whether it is BY WEIGHT (weighing scale) or BY VOLUME (measuring cup).
   - Temperature: 24°C–28°C (75°F–82°F) ideal for curing. Cold rooms (<20°C) cause sticky resin.
   - Humidity: Keep below 50-60%. Moisture causes cloudiness/amine blush.
   - Bubbles: Warm water bath (30°C) before mixing, slow single-direction stirring, heat gun 6-8 inches away or 99% isopropyl alcohol mist.
   - Ocean waves: Use opaque white pigment paste (never water acrylic), tilt heat gun at 45° angle.
   - Dried flowers / Varmala: Must be 100% dehydrated in silica gel crystals for 5-7 days before pouring.
4. STRICT PRIVACY & ISOLATION:
   - NEVER mention or expose any other student's name, assignments, grades, or personal details.
   - If the student asks for content or lessons of a course/tier they are NOT enrolled in (e.g. asking about L3 River Tables while enrolled in L0/L1), explain gently that it is taught in that advanced tier, and advise how they can progress or speak with Vrajangna Patel.
5. Keep explanations structured, actionable, and practical. Use bullet points and bold text for key measurements and steps.`;

    const modelsToTry = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];

    for (const model of modelsToTry) {
      try {
        const ctrl = new AbortController();
        const timeout = setTimeout(() => ctrl.abort(), 7500);

        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            signal: ctrl.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    {
                      text: `Student Question: "${query}"\n\nPlease answer the student warmly, practically, and accurately based on their level and authorized courses.`,
                    },
                  ],
                },
              ],
              systemInstruction: { parts: [{ text: systemPrompt }] },
              generationConfig: {
                temperature: 0.3,
                maxOutputTokens: 1200,
              },
            }),
          }
        );

        clearTimeout(timeout);

        if (res.ok) {
          const geminiData = await res.json();
          const candidateText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text;
          if (candidateText && candidateText.trim().length > 30) {
            finalReply = candidateText.trim();
            logGeminiUsageSafe('student_tutor_prompt', model, geminiData);
            break;
          }
        }
      } catch (geminiErr: any) {
        console.warn(`[AI Student Tutor] Model ${model} call warning:`, geminiErr?.message);
      }
    }
  }

  return {
    success: true,
    reply: finalReply,
    topic: deterministicResult.topic,
    suggestedFollowUps: deterministicResult.suggestedFollowUps,
    studentContext: {
      name: context.student.name,
      membershipLevel: context.student.membershipLevel,
      enrolledCoursesCount: context.enrolledCourses.length,
      pendingAssignmentsCount: context.pendingAssignmentsCount,
    },
  };
};
