import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface WhatsAppMessageQueueAttributes {
  id: string;
  userId?: string | null;
  leadId?: string | null;
  phoneNumber: string;
  templateName: string;
  templateLanguage: string;
  parameters: any;
  status: string;
  wamid?: string | null;
  legalHold: boolean;
  retryCount: number;
  maxRetries: number;
  lastError?: string | null;
  lastDispatchAttemptId?: string | null;
  lastDispatchedAt?: Date | null;
  lastWebhookReceivedAt?: Date | null;
  deliveredAt?: Date | null;
  readAt?: Date | null;
  failedAt?: Date | null;
  lastAdminUserId?: string | null;
  lastAdminReason?: string | null;
  lastAdminActionAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface WhatsAppMessageQueueCreationAttributes
  extends Optional<
    WhatsAppMessageQueueAttributes,
    | 'id'
    | 'userId'
    | 'leadId'
    | 'templateLanguage'
    | 'parameters'
    | 'status'
    | 'wamid'
    | 'legalHold'
    | 'retryCount'
    | 'maxRetries'
    | 'lastError'
    | 'lastDispatchAttemptId'
    | 'lastDispatchedAt'
    | 'lastWebhookReceivedAt'
    | 'deliveredAt'
    | 'readAt'
    | 'failedAt'
    | 'lastAdminUserId'
    | 'lastAdminReason'
    | 'lastAdminActionAt'
    | 'createdAt'
    | 'updatedAt'
  > {}

export class WhatsAppMessageQueue
  extends Model<WhatsAppMessageQueueAttributes, WhatsAppMessageQueueCreationAttributes>
  implements WhatsAppMessageQueueAttributes {
  public id!: string;
  public userId!: string | null;
  public leadId!: string | null;
  public phoneNumber!: string;
  public templateName!: string;
  public templateLanguage!: string;
  public parameters!: any;
  public status!: string;
  public wamid!: string | null;
  public legalHold!: boolean;
  public retryCount!: number;
  public maxRetries!: number;
  public lastError!: string | null;
  public lastDispatchAttemptId!: string | null;
  public lastDispatchedAt!: Date | null;
  public lastWebhookReceivedAt!: Date | null;
  public deliveredAt!: Date | null;
  public readAt!: Date | null;
  public failedAt!: Date | null;
  public lastAdminUserId!: string | null;
  public lastAdminReason!: string | null;
  public lastAdminActionAt!: Date | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

WhatsAppMessageQueue.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
    },
    leadId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'CrmLeads', key: 'id' },
    },
    phoneNumber: {
      type: DataTypes.STRING(20),
      allowNull: false,
    },
    templateName: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },
    templateLanguage: {
      type: DataTypes.STRING(10),
      allowNull: false,
      defaultValue: 'en',
    },
    parameters: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    status: {
      type: DataTypes.STRING(50),
      allowNull: false,
      defaultValue: 'PENDING',
    },
    wamid: {
      type: DataTypes.STRING(128),
      allowNull: true,
      unique: true,
    },
    legalHold: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    retryCount: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    maxRetries: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 3,
    },
    lastError: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    lastDispatchAttemptId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    lastDispatchedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    lastWebhookReceivedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    deliveredAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    readAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    failedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    lastAdminUserId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
    },
    lastAdminReason: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    lastAdminActionAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'WhatsAppMessageQueue',
    timestamps: true,
  }
);

export default WhatsAppMessageQueue;
