export interface WeekDayStatus {
  dayName: string; // 'M', 'T', 'W', 'T', 'F', 'S', 'S'
  dateStr: string; // 'YYYY-MM-DD'
  status: 'completed' | 'missed' | 'today_pending' | 'future';
  isToday: boolean;
}

export const processStudentStreakAndWeekStatus = async (student: any): Promise<{ streak: number; weekStatus: WeekDayStatus[] }> => {
  if (!student) return { streak: 0, weekStatus: [] };

  const now = new Date();
  const todayStr = now.toISOString().split('T')[0];

  // Calculate Yesterday YYYY-MM-DD
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayStr = yesterday.toISOString().split('T')[0];

  // Current active history array (only days where daily habits were completed)
  let activeHistory: string[] = Array.isArray(student.activeDaysHistory) ? student.activeDaysHistory : [];
  const completedToday = student.lastRoutineDate === todayStr;

  if (completedToday) {
    if (!activeHistory.includes(todayStr)) {
      activeHistory = [...activeHistory, todayStr];
    }
  } else {
    // Do not mark today as active/completed until the student completes their daily habits
    activeHistory = activeHistory.filter((d) => d !== todayStr);
  }

  // Find most recent active date prior to today
  const pastActiveDates = activeHistory
    .filter((d) => d !== todayStr)
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime());

  let currentStreak = student.streak || 0;

  if (!student.lastRoutineDate) {
    // Student has not completed any daily habit yet
    currentStreak = 0;
  } else if (completedToday) {
    if (currentStreak === 0) currentStreak = 1;
  } else {
    const lastActiveDate = pastActiveDates[0];
    if (!lastActiveDate || lastActiveDate < yesterdayStr) {
      // Missed yesterday (or no prior habit completion): streak resets to 0 until today's habits are done
      currentStreak = 0;
    }
    // If lastActiveDate === yesterdayStr, keep currentStreak intact while today is pending
  }

  // Update DB if streak or activeHistory changed
  if (student.streak !== currentStreak || JSON.stringify(student.activeDaysHistory) !== JSON.stringify(activeHistory)) {
    student.streak = currentStreak;
    student.activeDaysHistory = activeHistory;
    student.lastLoginAt = now;
    await student.save().catch(() => {});
  }

  // Generate Current Week Status (Monday to Sunday)
  const dayOfWeek = now.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(now);
  monday.setDate(now.getDate() + mondayOffset);

  const activeSet = new Set(activeHistory);
  const dayLabels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

  const weekStatus: WeekDayStatus[] = dayLabels.map((dayName, index) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + index);
    const dateStr = d.toISOString().split('T')[0];

    const isToday = dateStr === todayStr;
    const isPast = d < new Date(now.getFullYear(), now.getMonth(), now.getDate());

    let status: 'completed' | 'missed' | 'today_pending' | 'future' = 'future';

    if (activeSet.has(dateStr)) {
      status = 'completed';
    } else if (isPast) {
      status = 'missed'; // ❌ MISSED DAY!
    } else if (isToday) {
      status = student.lastRoutineDate === todayStr ? 'completed' : 'today_pending';
    }

    return {
      dayName,
      dateStr,
      status,
      isToday,
    };
  });

  return { streak: currentStreak, weekStatus };
};
