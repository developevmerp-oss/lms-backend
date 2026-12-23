import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

/**
 * One refund attempt for a paid 1:1 session. The session keeps the totals; this table keeps the trail
 * (who asked, how much, what Razorpay answered), so every rupee can be explained.
 *
 *  creating   about to be sent to Razorpay
 *  pending    Razorpay accepted it, the money is on its way back to the student
 *  processed  Razorpay confirmed it (also set by the refund.processed webhook)
 *  failed     Razorpay refused it or could not be reached (retryAt says when we try again, if we will)
 */
export type OneToOneRefundStatus = 'creating' | 'pending' | 'processed' | 'failed';

export interface OneToOneRefundAttributes {
  id: string;
  sessionId: string;
  paymentId?: string | null;
  razorpayRefundId?: string | null;
  amountPaise: number;
  reason: string;
  initiatedBy: 'system' | 'admin' | 'student' | 'dashboard';
  status: OneToOneRefundStatus;
  failureReason?: string | null;
  attempts: number;
  retryAt?: Date | null;
  processedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}
export interface OneToOneRefundCreationAttributes
  extends Optional<OneToOneRefundAttributes, 'id' | 'paymentId' | 'razorpayRefundId' | 'status' | 'failureReason' | 'attempts' | 'retryAt' | 'processedAt'> {}

export class OneToOneRefund
  extends Model<OneToOneRefundAttributes, OneToOneRefundCreationAttributes>
  implements OneToOneRefundAttributes
{
  public id!: string;
  public sessionId!: string;
  public paymentId?: string | null;
  public razorpayRefundId?: string | null;
  public amountPaise!: number;
  public reason!: string;
  public initiatedBy!: 'system' | 'admin' | 'student' | 'dashboard';
  public status!: OneToOneRefundStatus;
  public failureReason?: string | null;
  public attempts!: number;
  public retryAt?: Date | null;
  public processedAt?: Date | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

OneToOneRefund.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    sessionId: { type: DataTypes.UUID, allowNull: false },
    paymentId: { type: DataTypes.STRING, allowNull: true },
    razorpayRefundId: { type: DataTypes.STRING, allowNull: true },
    amountPaise: { type: DataTypes.INTEGER, allowNull: false },
    reason: { type: DataTypes.STRING(300), allowNull: false },
    initiatedBy: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'system' },
    status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'creating' },
    failureReason: { type: DataTypes.TEXT, allowNull: true },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    retryAt: { type: DataTypes.DATE, allowNull: true },
    processedAt: { type: DataTypes.DATE, allowNull: true },
  },
  { sequelize, tableName: 'OneToOneRefunds', timestamps: true, indexes: [{ fields: ['sessionId'] }, { fields: ['razorpayRefundId'] }] }
);

export default OneToOneRefund;
