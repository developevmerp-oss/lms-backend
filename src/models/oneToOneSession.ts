import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

/**
 * A private 1:1 class between one student and the admin.
 *
 * requested   student asked for a time, waiting for the admin
 * rescheduled admin proposed another time, waiting for the student to accept / decline
 * accepted    time agreed, the admin can now press "Create class" (makes the Zoom meeting)
 * scheduled   Zoom meeting created, the student sees the Join button
 * completed   session done
 * student_missed  the student did not join within the late limit (refund per the saved rule, default none)
 * admin_missed    the admin did not start the class within the late limit (refund per the saved rule, default full)
 * needs_review    the system could not decide on its own (nobody came, or the admin must approve an admin miss,
 *                 or the student reported a problem): the admin decides with the evidence
 * rejected    admin said no (with a reason)         declined  student refused the proposed time (with a reason)
 * cancelled   cancelled by the student, or by the admin after it was scheduled
 */
export type OneToOneStatus =
  | 'requested'
  | 'rescheduled'
  | 'accepted'
  | 'awaiting_payment'
  | 'scheduled'
  | 'completed'
  | 'student_missed'
  | 'admin_missed'
  | 'needs_review'
  | 'rejected'
  | 'declined'
  | 'cancelled'
  | 'expired';

export interface OneToOneHistoryEntry {
  at: string;
  by: 'student' | 'admin' | 'system';
  action: string;
  note?: string;
  time?: string | null;
}

export interface OneToOneSessionAttributes {
  id: string;
  studentId: string;
  topic: string;
  details?: string | null;
  durationMinutes: number;
  requestedAt: Date;
  proposedAt?: Date | null;
  scheduledAt?: Date | null;
  status: OneToOneStatus;
  adminNote?: string | null;
  studentNote?: string | null;
  history: OneToOneHistoryEntry[];
  zoomMeetingId?: string | null;
  zoomJoinUrl?: string | null;
  zoomStartUrl?: string | null;
  zoomPasscode?: string | null;
  // slot booking + price (all money in paise)
  source?: 'request' | 'slot';
  slotId?: string | null;
  isFree?: boolean;
  listPricePaise?: number | null;
  discountPercent?: number;
  amountPaise?: number;
  paymentStatus?: string; // none | pending | paid | refunded | partially_refunded
  termsVersion?: number | null;
  termsAcceptedAt?: Date | null;
  termsAcceptedIp?: string | null;
  rulesSnapshot?: any;
  rescheduleCount?: number;
  payUntil?: Date | null;
  paymentOrderId?: string | null;
  paymentId?: string | null;
  paidAt?: Date | null;
  refundDuePaise?: number;
  refundRequestedPaise?: number;
  refundStatus?: string; // none | pending | processed | failed
  proposalExpiresAt?: Date | null;
  // missed-class evidence and review
  studentJoinedAt?: Date | null;
  hostStartedAt?: Date | null;
  evaluatedAt?: Date | null;
  resolution?: string | null; // attended | student_missed | admin_missed | manual
  reviewReason?: string | null; // nobody_came | admin_absent | student_report
  studentReport?: string | null;
  reportedAt?: Date | null;
  // reminders already sent (so each is sent once)
  firstReminderAt?: Date | null;
  lastReminderAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface OneToOneSessionCreationAttributes
  extends Optional<
    OneToOneSessionAttributes,
    | 'id'
    | 'details'
    | 'durationMinutes'
    | 'proposedAt'
    | 'scheduledAt'
    | 'status'
    | 'adminNote'
    | 'studentNote'
    | 'history'
    | 'zoomMeetingId'
    | 'zoomJoinUrl'
    | 'zoomStartUrl'
    | 'zoomPasscode'
    | 'source'
    | 'slotId'
    | 'isFree'
    | 'listPricePaise'
    | 'discountPercent'
    | 'amountPaise'
    | 'paymentStatus'
    | 'termsVersion'
    | 'termsAcceptedAt'
    | 'termsAcceptedIp'
    | 'rulesSnapshot'
    | 'rescheduleCount'
    | 'payUntil'
    | 'paymentOrderId'
    | 'paymentId'
    | 'paidAt'
    | 'refundDuePaise'
    | 'refundRequestedPaise'
    | 'refundStatus'
    | 'proposalExpiresAt'
    | 'studentJoinedAt'
    | 'hostStartedAt'
    | 'evaluatedAt'
    | 'resolution'
    | 'reviewReason'
    | 'studentReport'
    | 'reportedAt'
    | 'firstReminderAt'
    | 'lastReminderAt'
  > {}

export class OneToOneSession
  extends Model<OneToOneSessionAttributes, OneToOneSessionCreationAttributes>
  implements OneToOneSessionAttributes
{
  public id!: string;
  public studentId!: string;
  public topic!: string;
  public details?: string | null;
  public durationMinutes!: number;
  public requestedAt!: Date;
  public proposedAt?: Date | null;
  public scheduledAt?: Date | null;
  public status!: OneToOneStatus;
  public adminNote?: string | null;
  public studentNote?: string | null;
  public history!: OneToOneHistoryEntry[];
  public zoomMeetingId?: string | null;
  public zoomJoinUrl?: string | null;
  public zoomStartUrl?: string | null;
  public zoomPasscode?: string | null;
  public source?: 'request' | 'slot';
  public slotId?: string | null;
  public isFree?: boolean;
  public listPricePaise?: number | null;
  public discountPercent?: number;
  public amountPaise?: number;
  public paymentStatus?: string;
  public termsVersion?: number | null;
  public termsAcceptedAt?: Date | null;
  public termsAcceptedIp?: string | null;
  public rulesSnapshot?: any;
  public rescheduleCount?: number;
  public payUntil?: Date | null;
  public paymentOrderId?: string | null;
  public paymentId?: string | null;
  public paidAt?: Date | null;
  public refundDuePaise?: number;
  public refundRequestedPaise?: number;
  public refundStatus?: string;
  public proposalExpiresAt?: Date | null;
  public studentJoinedAt?: Date | null;
  public hostStartedAt?: Date | null;
  public evaluatedAt?: Date | null;
  public resolution?: string | null;
  public reviewReason?: string | null;
  public studentReport?: string | null;
  public reportedAt?: Date | null;
  public firstReminderAt?: Date | null;
  public lastReminderAt?: Date | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

OneToOneSession.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    studentId: { type: DataTypes.UUID, allowNull: false },
    topic: { type: DataTypes.STRING(200), allowNull: false },
    details: { type: DataTypes.TEXT, allowNull: true },
    durationMinutes: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 30 },
    requestedAt: { type: DataTypes.DATE, allowNull: false },
    proposedAt: { type: DataTypes.DATE, allowNull: true },
    scheduledAt: { type: DataTypes.DATE, allowNull: true },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'requested' },
    adminNote: { type: DataTypes.TEXT, allowNull: true },
    studentNote: { type: DataTypes.TEXT, allowNull: true },
    history: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    zoomMeetingId: { type: DataTypes.STRING, allowNull: true },
    zoomJoinUrl: { type: DataTypes.TEXT, allowNull: true },
    zoomStartUrl: { type: DataTypes.TEXT, allowNull: true },
    zoomPasscode: { type: DataTypes.STRING, allowNull: true },
    source: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'request' },
    slotId: { type: DataTypes.UUID, allowNull: true },
    isFree: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    listPricePaise: { type: DataTypes.INTEGER, allowNull: true },
    discountPercent: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    amountPaise: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    paymentStatus: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'none' },
    termsVersion: { type: DataTypes.INTEGER, allowNull: true },
    termsAcceptedAt: { type: DataTypes.DATE, allowNull: true },
    termsAcceptedIp: { type: DataTypes.STRING(64), allowNull: true },
    rulesSnapshot: { type: DataTypes.JSONB, allowNull: true },
    rescheduleCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    payUntil: { type: DataTypes.DATE, allowNull: true },
    paymentOrderId: { type: DataTypes.STRING, allowNull: true },
    paymentId: { type: DataTypes.STRING, allowNull: true },
    paidAt: { type: DataTypes.DATE, allowNull: true },
    refundDuePaise: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    refundRequestedPaise: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    refundStatus: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'none' },
    proposalExpiresAt: { type: DataTypes.DATE, allowNull: true },
    studentJoinedAt: { type: DataTypes.DATE, allowNull: true },
    hostStartedAt: { type: DataTypes.DATE, allowNull: true },
    evaluatedAt: { type: DataTypes.DATE, allowNull: true },
    resolution: { type: DataTypes.STRING(20), allowNull: true },
    reviewReason: { type: DataTypes.STRING(20), allowNull: true },
    studentReport: { type: DataTypes.TEXT, allowNull: true },
    reportedAt: { type: DataTypes.DATE, allowNull: true },
    firstReminderAt: { type: DataTypes.DATE, allowNull: true },
    lastReminderAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    sequelize,
    tableName: 'OneToOneSessions',
    timestamps: true,
    indexes: [{ fields: ['studentId'] }, { fields: ['status'] }],
  }
);

export default OneToOneSession;
